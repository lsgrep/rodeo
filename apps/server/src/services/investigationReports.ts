import { browserEvidence, publicHost } from './browserEvidence.js';
import { hasPostgres, postgresEvidence } from './postgresEvidence.js';
import { z } from 'zod';
import type { EvidenceSource, InvestigationTools } from '@rodeo/protocol';
import {
  accountCount,
  gaProperty,
  reportTools,
  searchSite,
  withLocalServer,
  type Call,
} from './localReports.js';
import type { reportSettings } from './productReport.js';
import { safeLine } from './upgradeContext.js';

type Settings = ReturnType<typeof reportSettings>;
export async function investigationTools(config: Settings): Promise<InvestigationTools> {
  const [ga, sc, postgres] = await Promise.all([
    config.gaMcp ? reportTools('google-analytics').catch(() => undefined) : undefined,
    config.searchMcp && (config.searchSite || config.host)
      ? reportTools('search-console').catch(() => undefined)
      : undefined,
    hasPostgres(config).catch(() => false),
  ]);
  const analytics = !!(ga?.has('run_report') && (config.ga4Property || ga.has('get_account_summaries')));
  return {
    analytics,
    attribution: analytics,
    search: !!(sc?.has('search_analytics') && (config.searchSite || sc.has('list_sites'))),
    accounts: !!config.supabaseRef,
    ...(postgres && { postgres: true }),
    ...(config.browserHost && publicHost(config.browserHost) && { browser: true }),
    index: !!(sc?.has('inspect_url') && config.host && (config.searchSite || sc.has('list_sites'))),
  };
}

// The model selects a time window and literal target only. No URLs, regexes,
// property IDs, SQL or arbitrary MCP calls are accepted.
export const reportPath = z.string().regex(/^\/[a-zA-Z0-9_-][a-zA-Z0-9_/-]{0,96}$/);
const event = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);
const windowFields = [z.string().date(), z.string().date()] as const;
const search = z.tuple([...windowFields, reportPath]);
const attribution = z.tuple([...windowFields, event, reportPath]);
export function reportRequest(action: 'search' | 'attribution' | 'events', argument: string) {
  const parsed = (action === 'attribution' ? attribution : search).safeParse(argument.split(' '));
  if (!parsed.success) return;
  const [start_date, end_date, target, screen] = parsed.data;
  const span = Date.parse(end_date) - Date.parse(start_date);
  if (span < 0 || span >= 28 * 86400000 || Date.parse(end_date) > Date.now()) return;
  return { start_date, end_date, target, screen };
}
type Request = NonNullable<ReturnType<typeof reportRequest>>;
const count = z.number().int().nonnegative().safe();
const result = z.object({
  clicks: count,
  impressions: count,
  position: z.number().nonnegative().finite().optional(),
});
function totals(row: z.infer<typeof result>) {
  const { clicks, impressions, position } = row;
  return (
    clicks +
    (clicks === 1 ? ' click, ' : ' clicks, ') +
    impressions +
    (impressions === 1 ? ' impression, ' : ' impressions, ') +
    (impressions
      ? ((100 * clicks) / impressions).toFixed(4) +
        '% CTR, average position ' +
        (position?.toFixed(2) ?? 'unknown')
      : 'CTR and position undefined')
  );
}
function rows(raw: unknown) {
  return Array.isArray(raw) ? raw : z.object({ rows: z.array(z.unknown()) }).parse(raw).rows;
}
export async function searchEvidence(config: Settings, req: Request, call: Call): Promise<EvidenceSource> {
  const site_url = await searchSite(config, call);
  const { start_date, end_date, target } = req;
  const prefix = target.replace(/\/+$/, '');
  const filters = [
    {
      dimension: 'page',
      operator: 'includingRegex',
      expression: '^https?://[^/]+' + prefix + '(/|[?#]|$)',
    },
  ];
  const read = async (dimensions: string[], scoped = true) =>
    rows(
      await call('search_analytics', {
        site_url,
        start_date,
        end_date,
        dimensions,
        data_state: 'all',
        row_limit: dimensions[0] === 'date' ? 28 : 20,
        ...(scoped ? { filters } : {}),
      })
    );
  const [all, subset, queries, dates] = await Promise.all([
    read([], false),
    read([]),
    read(['query']),
    read(['date']).catch(() => []),
  ]);
  const series = new Map<string, string>();
  for (const row of dates.slice(0, 28)) {
    const parsed = result
      .extend({ date: z.string().optional(), keys: z.array(z.string()).optional() })
      .safeParse(row);
    if (!parsed.success) continue;
    const day = parsed.data.date ?? parsed.data.keys?.[0];
    if (day && z.string().date().safeParse(day).success && day >= start_date && day <= end_date)
      series.set(day, day + ' · ' + totals(parsed.data));
  }
  const property = result.parse(z.array(z.unknown()).length(1).parse(all)[0]);
  const group = result.parse(z.array(z.unknown()).length(1).parse(subset)[0]);
  const names = queries.slice(0, 20).flatMap((row) => {
    const parsed = result
      .extend({ query: z.string().optional(), keys: z.array(z.string()).optional() })
      .safeParse(row);
    if (!parsed.success) return [];
    const name = parsed.data.query ?? parsed.data.keys?.[0];
    if (!name || !/^[\p{L}\p{M}\p{N} '-]{1,80}$/u.test(name) || /\d{6}/.test(name) || !safeLine(name))
      return [];
    return [name + ' · ' + totals(parsed.data)];
  });
  return {
    id: 'R1',
    kind: 'report',
    label: 'Search Console · ' + prefix + ' · ' + start_date + ' – ' + end_date,
    text: [
      'Web search · ' + start_date + ' through ' + end_date + ' · collected ' + new Date().toISOString(),
      'Whole property · ' + totals(property),
      prefix + ' and descendants · ' + totals(group),
      'Reported days for this path. Recent data can be provisional. Omitted days are unknown.',
      ...(series.size ? [...series.values()].sort() : ['Daily breakdown unavailable.']),
      'Top reported queries (up to 20, some may be hidden or filtered). Query rows are not totals.',
      ...(names.length ? names : ['No displayable query rows.']),
    ].join('\n'),
  };
}

const value = z.object({
  value: z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number),
});
function segments(raw: unknown) {
  const report = z
    .object({
      rows: z.array(z.record(z.unknown())).max(4),
      row_count: count.optional(),
      rowCount: count.optional(),
    })
    .parse(Array.isArray(raw) ? raw[0] : raw);
  if ((report.row_count ?? report.rowCount ?? report.rows.length) !== report.rows.length)
    throw Error('Incomplete report');
  const seen = new Set<string>();
  return report.rows.map((row) => {
    const [id] = z
      .tuple([z.object({ value: z.enum(['yes', 'no', '(not set)', '']) })])
      .parse(row.dimension_values ?? row.dimensionValues);
    if (seen.has(id.value)) throw Error('Duplicate segment');
    seen.add(id.value);
    const [sessions, users, events] = z
      .tuple([value, value, value])
      .parse(row.metric_values ?? row.metricValues);
    return {
      identity: id.value || '(blank)',
      sessions: sessions.value,
      users: users.value,
      events: events.value,
    };
  });
}
export async function attributionEvidence(
  config: Settings,
  req: Request,
  call: Call
): Promise<EvidenceSource> {
  const property_id = await gaProperty(config, call);
  const { start_date, end_date, target, screen } = req;
  if (!screen) throw Error('Missing page');
  const filter = (field_name: string, value: string, match_type = 'EXACT') => ({
    filter: { field_name, string_filter: { match_type, value } },
  });
  const read = async (...expressions: ReturnType<typeof filter>[]) =>
    segments(
      await call('run_report', {
        property_id,
        date_ranges: [{ start_date, end_date }],
        dimensions: ['signedInWithUserId'],
        metrics: ['sessions', 'totalUsers', 'eventCount'],
        ...(expressions.length
          ? { dimension_filter: expressions.length === 1 ? expressions[0] : { and_group: { expressions } } }
          : {}),
      })
    );
  const byEvent = filter('eventName', target);
  const [site, views, events, missing] = await Promise.all([
    read(),
    read(
      filter('eventName', 'page_view'),
      filter('pagePath', '^/(?:[a-zA-Z-]+/)?' + screen.slice(1).replace(/\/+$/, '') + '/?$', 'FULL_REGEXP')
    ),
    read(byEvent),
    read(byEvent, filter('hostName', '(not set)')),
  ]);
  if (!site.length) throw Error('No GA4 coverage');
  const describe = (label: string, data: ReturnType<typeof segments>) =>
    label +
    ' · ' +
    (data
      .map(
        (r) =>
          'User-ID ' +
          r.identity +
          ': ' +
          r.sessions +
          ' sessions, ' +
          r.users +
          ' totalUsers, ' +
          r.events +
          ' events'
      )
      .join(' / ') || 'no rows reported');
  const missingEvents = missing.reduce((n, r) => n + r.events, 0);
  const eventCount = events.reduce((n, r) => n + r.events, 0);
  const caution =
    missingEvents > eventCount
      ? 'Missing-hostname counts exceed the event total. Check reporting coverage before comparing segments.'
      : missingEvents && missing.every((r) => !r.sessions)
        ? missingEvents +
          ' of ' +
          eventCount +
          ' events have no reported hostname and zero attributed sessions. Session counts cannot establish the drop-off.'
        : events.some((r) => r.events && !r.sessions)
          ? 'Events exist in a segment with zero attributed sessions. Verify session attribution.'
          : undefined;
  return {
    id: 'R1',
    kind: 'report',
    label: 'GA4 attribution · ' + target + ' · ' + screen + ' · ' + start_date + ' – ' + end_date,
    caution,
    text: [
      'GA4 property dates ' +
        start_date +
        ' through ' +
        end_date +
        ' · collected ' +
        new Date().toISOString(),
      describe('Property', site),
      describe('page_view on ' + screen + ' including locale prefixes', views),
      describe(target, events),
      describe(target + ' with hostname unset', missing),
      caution,
      'Independent aggregates only. No session join, step order or first-turn data. Unset identity does not prove anonymity. Missing rows are unknown.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export async function projectReportRead(
  config: Settings,
  action: 'postgres' | 'search' | 'attribution' | 'accounts' | 'index' | 'events' | 'browser',
  argument: string,
  signal?: AbortSignal
): Promise<EvidenceSource> {
  if (action === 'browser') return browserEvidence(config.browserHost || undefined, argument, signal);
  if (action === 'postgres') return postgresEvidence(config, argument);
  if (action === 'accounts') {
    if (!config.supabaseRef || argument) throw Error('Account total unavailable');
    const { totals } = await accountCount(config.supabaseRef);
    return {
      id: 'R1',
      kind: 'report',
      label: 'Supabase Auth · current accounts',
      text:
        'Supabase Auth admin users · collected ' +
        new Date().toISOString() +
        '\n' +
        totals.accounts +
        ' accounts from x-total-count without a creation-date filter. Current total only. Weekly signups and verified people are unknown.',
    };
  }
  if (action === 'index') {
    if (!config.searchMcp || !config.host || !reportPath.safeParse(argument).success)
      throw Error('Invalid inspection target');
    return withLocalServer('search-console', (call) => indexEvidence(config, argument, call));
  }
  const req = reportRequest(action, argument);
  if (!req) throw Error('Invalid report period or target');
  if (action === 'search' && config.searchMcp && (config.host || config.searchSite))
    return withLocalServer('search-console', (call) => searchEvidence(config, req, call));
  if (action === 'events' && config.gaMcp)
    return withLocalServer('google-analytics', (call) => eventChannels(config, req, call));
  if (action === 'attribution' && config.gaMcp)
    return withLocalServer('google-analytics', (call) => attributionEvidence(config, req, call));
  throw Error('Report unavailable');
}

export const reportActions = { discover: investigationTools, read: projectReportRead };

// Restrict URL inspection to a literal path on the configured project.
export async function indexEvidence(config: Settings, target: string, call: Call): Promise<EvidenceSource> {
  if (!config.host || !/^[a-z0-9.-]+$/i.test(config.host) || !reportPath.safeParse(target).success)
    throw Error('Invalid target');
  const site_url = await searchSite(config, call);
  const url = 'https://' + config.host + target;
  const raw = await call('inspect_url', { site_url, url });
  const outer = z.record(z.unknown()).parse(Array.isArray(raw) ? raw[0] : raw);
  const body = z.record(z.unknown()).parse(outer.inspectionResult ?? outer);
  const status = z
    .object({
      verdict: z.enum(['PASS', 'FAIL', 'NEUTRAL', 'PARTIAL', 'VERDICT_UNSPECIFIED']),
      coverageState: z.string().max(160).optional(),
      lastCrawlTime: z.string().datetime().optional(),
      googleCanonical: z.string().optional(),
    })
    .parse(body.indexStatusResult ?? body);
  return {
    id: 'R1',
    kind: 'report',
    label: 'Search Console · URL inspection · ' + target,
    text: [
      'Current index status · collected ' + new Date().toISOString(),
      status.verdict,
      status.coverageState && safeLine(status.coverageState) && status.coverageState,
      status.lastCrawlTime && 'Last crawl ' + status.lastCrawlTime,
      status.googleCanonical &&
        (status.googleCanonical === url ? 'Canonical matches' : 'Google chose another canonical'),
      'Current inspection only. Historical indexing and demand remain unknown.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

// Break down one route family without exposing raw query strings, referrers or user IDs.
export async function eventChannels(config: Settings, req: Request, call: Call): Promise<EvidenceSource> {
  const { start_date, end_date, target } = req;
  const prefix = target.replace(/\/+$/, '');
  const raw = await call('run_report', {
    property_id: await gaProperty(config, call),
    date_ranges: [{ start_date, end_date }],
    dimensions: ['pagePath', 'eventName', 'sessionDefaultChannelGroup'],
    metrics: ['totalUsers', 'eventCount'],
    limit: 50,
    dimension_filter: {
      filter: {
        field_name: 'pagePath',
        string_filter: { match_type: 'FULL_REGEXP', value: '^' + prefix + '(/.*)?$' },
      },
    },
  });
  const data = z
    .object({
      rows: z.array(z.record(z.unknown())).max(50).default([]),
      row_count: count.optional(),
      rowCount: count.optional(),
    })
    .parse(Array.isArray(raw) ? raw[0] : raw);
  const dimension = z.object({ value: z.string() });
  const lines = data.rows.flatMap((row) => {
    const [path, name, channel] = z
      .tuple([dimension, dimension, dimension])
      .parse(row.dimension_values ?? row.dimensionValues)
      .map((d) => d.value);
    if (
      !reportPath.safeParse(path).success ||
      !(path === prefix || path.startsWith(prefix + '/')) ||
      !event.safeParse(name).success ||
      !/^[A-Za-z() -]{1,48}$/.test(channel) ||
      !safeLine(path + ' ' + name) ||
      /\d{6}/.test(path)
    )
      return [];
    const [users, events] = z.tuple([value, value]).parse(row.metric_values ?? row.metricValues);
    return [
      path +
        ' · ' +
        name +
        ' · ' +
        channel +
        ' · ' +
        users.value +
        (users.value === 1 ? ' user · ' : ' users · ') +
        events.value +
        (events.value === 1 ? ' event' : ' events'),
    ];
  });
  return {
    id: 'R1',
    kind: lines.length ? 'report' : 'context',
    label: 'GA4 events by channel · ' + target + ' · ' + start_date + ' – ' + end_date,
    text: [
      'GA4 property dates ' +
        start_date +
        ' through ' +
        end_date +
        ' · collected ' +
        new Date().toISOString(),
      ...lines,
      !lines.length && 'No usable event rows.',
      (data.row_count ?? data.rowCount ?? data.rows.length) > lines.length && 'Some rows are omitted.',
      'Aggregates only. Do not sum users across rows or infer order. Missing rows are unknown.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
