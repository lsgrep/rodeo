import { googleMeasurements } from './reportMeasurements.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

type Server = 'google-analytics' | 'search-console';
const stdio = z.object({
  type: z.literal('stdio').optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
});
type Servers = Partial<Record<Server, z.infer<typeof stdio>>>;
let cache: { path: string; mtime: number; servers: Servers } | undefined;

// Only user-installed servers. Never execute a repository's .mcp.json or a model-supplied command.
function servers(): Servers {
  try {
    const path = join(homedir(), '.claude.json');
    const mtime = statSync(path).mtimeMs;
    if (cache?.path === path && cache.mtime === mtime) return cache.servers;
    const config = JSON.parse(readFileSync(path, 'utf8')).mcpServers;
    const servers: Servers = {};
    for (const id of ['google-analytics', 'search-console'] as const) {
      const parsed = stdio.safeParse(config?.[id]);
      if (parsed.success) servers[id] = parsed.data;
    }
    cache = { path, mtime, servers };
    return servers;
  } catch {
    return {};
  }
}

function projectText(root: string, file: string) {
  try {
    const path = join(root, file);
    if (realpathSync(path) !== join(realpathSync(root), file)) return '';
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 256 * 1024) return '';
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
export type ReportProject = { name: string; primaryRepo: string; repos?: string[]; dataSources?: string[] };
export function discoverReports(project: ReportProject) {
  const root = project.primaryRepo;
  const searchDomains = new Set(
    (project.dataSources ?? []).flatMap((source) => {
      const host = /^Search Console\s*\((?:sc-domain:|https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})\/?\)$/i.exec(
        source
      )?.[1];
      return host ? [host.toLowerCase()] : [];
    })
  );
  const host =
    projectText(root, 'AGENTS.md')
      .match(/^\s*\**(?:live|production) URL\**:\s*https?:\/\/([\w.-]+)\b/im)?.[1]
      .toLowerCase() ?? (searchDomains.size === 1 ? [...searchDomains][0] : undefined);
  const ref = projectText(root, 'supabase/.temp/project-ref').trim();
  const linked =
    /^[a-z0-9]{20}$/.test(ref) &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://' + ref + '.supabase.co' &&
    !!process.env.SUPABASE_SERVICE_ROLE_KEY;
  const chatEvent = ['lib/analytics.ts', 'src/lib/analytics.ts', 'src/analytics.ts'].some((file) =>
    /['"]chat_message_sent['"]/.test(projectText(root, file))
  )
    ? 'chat_message_sent'
    : undefined;
  const local = servers();
  return {
    host,
    // Browser scope comes from the registered project, never from repository prose.
    browserHost: searchDomains.size === 1 ? [...searchDomains][0] : undefined,
    name: project.name.toLowerCase(),
    chatEvent,
    supabaseRef: linked ? ref : undefined,
    gaMcp: !!local['google-analytics'],
    searchMcp: !!local['search-console'],
  };
}

export async function accountCount(ref: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = 'https://' + ref + '.supabase.co';
  if (!key || !/^[a-z0-9]{20}$/.test(ref) || url !== process.env.NEXT_PUBLIC_SUPABASE_URL)
    throw Error('Missing Supabase connection');
  const res = await fetch(url + '/auth/v1/admin/users?page=1&per_page=1', {
    headers: { apikey: key, Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  });
  // Only consume the total header. No account records enter the check or the planner.
  await res.body?.cancel();
  if (!res.ok) throw Error('Supabase unavailable');
  const users = z.string().regex(/^\d+$/).parse(res.headers.get('x-total-count'));
  return { totals: { accounts: Number(users) } };
}

export type Call = (
  tool: 'get_account_summaries' | 'run_report' | 'list_sites' | 'search_analytics' | 'inspect_url',
  args?: Record<string, unknown>
) => Promise<unknown>;
async function connected<T>(id: Server, run: (client: Client) => Promise<T>) {
  const config = servers()[id];
  if (!config) throw Error('Missing local server');
  const client = new Client({ name: 'rodeo', version: '1.0' });
  const transport = new StdioClientTransport({ ...config, cwd: tmpdir(), stderr: 'ignore' });
  try {
    await client.connect(transport, { timeout: 18000 });
    return await run(client);
  } finally {
    await client.close();
  }
}

// Only the two configured reporting servers can contribute capabilities. Never
// forward MCP tool descriptions, arbitrary names or launch settings to a planner.
const catalogs = new WeakMap<object, { expires: number; tools: Promise<Set<string>> }>();
export async function reportTools(id: Server) {
  const config = servers()[id];
  if (!config) return new Set<string>();
  const previous = catalogs.get(config);
  if (previous && previous.expires > Date.now()) return previous.tools;
  const tools = connected(id, async (client) => {
    const names = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const list = await client.listTools({ cursor }, { timeout: 5000 });
      for (const t of list.tools) names.add(t.name);
      cursor = list.nextCursor;
      if (!cursor) break;
    }
    return names;
  }).catch(() => new Set<string>());
  catalogs.set(config, { expires: Date.now() + 60_000, tools });
  return tools;
}

export async function withLocalServer<T>(id: Server, run: (call: Call) => Promise<T>) {
  return connected(id, (client) =>
    run(async (name, args = {}) => {
      const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 18000 });
      if (reply.isError) throw Error('Local report unavailable');
      if (reply.structuredContent) {
        const data = z.record(z.unknown()).parse(reply.structuredContent);
        return data.result ?? data;
      }
      return z
        .array(z.object({ type: z.literal('text'), text: z.string() }))
        .parse(reply.content)
        .map((x) => JSON.parse(x.text))
        .flat();
    })
  );
}

type Identity = { ga4Property?: string; searchSite?: string; host?: string; name?: string };
function unique(ids: string[]) {
  if (new Set(ids).size !== 1) throw Error('Select a property in reporting.json');
  return ids[0];
}
export async function gaProperty(config: Identity, call: Call) {
  if (config.ga4Property) return config.ga4Property;
  const accounts = z
    .array(
      z.object({
        property_summaries: z.array(z.object({ display_name: z.string(), property: z.string() })).optional(),
      })
    )
    .parse(((await call('get_account_summaries')) as unknown[]).flat());
  const properties = accounts.flatMap((a) => a.property_summaries ?? []);
  const matches = (name?: string) => properties.filter((p) => p.display_name.toLowerCase() === name);
  const byHost = matches(config.host);
  return unique(
    (byHost.length ? byHost : matches(config.name)).map((p) =>
      z
        .string()
        .regex(/^properties\/\d+$/)
        .parse(p.property)
        .slice(11)
    )
  );
}
type Period = { startDate: string; endDate: string };
const range = (d: Period) => ({ start_date: d.startDate, end_date: d.endDate });
export async function gaReport(call: Call, id: string, dates: Period, chatEvent?: string) {
  const metrics = chatEvent ? ['sessions'] : ['totalUsers', 'sessions'];
  return googleMeasurements(chatEvent ? 'chatSessions' : 'ga4', dates, (daily) =>
    call('run_report', {
      property_id: id,
      date_ranges: [range(dates)],
      metrics,
      dimensions: daily ? ['date'] : [],
      ...(chatEvent
        ? {
            dimension_filter: {
              filter: {
                field_name: 'eventName',
                string_filter: { match_type: 'EXACT', value: chatEvent },
              },
            },
          }
        : {}),
    })
  );
}
export async function searchSite(config: Identity, call: Call) {
  let site = config.searchSite;
  if (!site) {
    const sites = z
      .array(z.object({ siteUrl: z.string() }))
      .parse(await call('list_sites'))
      .map((s) => s.siteUrl);
    site = unique(
      sites.filter((url) => url === 'sc-domain:' + config.host || url === 'https://' + config.host + '/')
    );
  }
  return site;
}
export async function searchReport(config: Identity, dates: Period, call: Call) {
  const site = await searchSite(config, call);
  return googleMeasurements('searchConsole', dates, (daily) =>
    call('search_analytics', {
      site_url: site,
      ...range(dates),
      dimensions: daily ? ['date'] : [],
      data_state: 'all',
    })
  );
}
