import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import type {
  WorkRecord,
  EvidenceSource,
  ReportMetric,
  SavedCheckEntry,
  SavedCheckSeries,
} from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';
import { safeFile, safeLine, safeSourceContents } from './upgradeContext.js';
import { gaProperty, withLocalServer, type ReportProject } from './localReports.js';
import { reportSettings } from './productReport.js';

const meanings: Record<ReportMetric, string> = {
  accounts: 'Supabase account total at collection, not weekly signups or necessarily verified users',
  signups: 'new accounts created in the report period',
  sessions: 'GA4 sessions, not people',
  visitors: 'GA4 total users over the period, not DAU',
  chatSessions: 'GA4 sessions with the configured chat event, not messages',
  clicks: 'Search Console clicks',
  impressions: 'Search Console impressions',
};
export function reportEvidence(entry: SavedCheckEntry, daily = false) {
  const report = entry.report;
  if (!report) return '';
  const counts = Object.entries(report.totals).flatMap(([k, v]) =>
    Object.hasOwn(meanings, k) && Number.isFinite(v)
      ? [k + ' ' + v + ' · ' + meanings[k as ReportMetric]]
      : []
  );
  const days = daily
    ? Object.entries(report.daily ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-14)
        .map(
          ([date, values]) =>
            date +
            ' ' +
            Object.entries(values)
              .filter(([k, v]) => Object.hasOwn(meanings, k) && Number.isFinite(v))
              .map(([k, v]) => k + ' ' + v)
              .join(', ')
        )
    : [];
  return [
    'Period ' + report.startDate + ' – ' + report.endDate + ' · collected ' + entry.createdAt,
    ...counts,
    ...(report.notices ?? []).filter(safeLine),
    ...days,
  ]
    .join('\n')
    .slice(0, 3000);
}

export function snapshotSource(check: SavedCheckSeries, entry: SavedCheckEntry, id: string): EvidenceSource {
  if (
    !entry.report ||
    entry.seriesId !== check.id ||
    !Object.values(entry.report.totals).some(Number.isFinite)
  )
    fail('The report has no measurements. Check its connections and try again.', 422);
  return {
    id,
    label: check.title,
    kind: 'report',
    text: reportEvidence(entry, true),
    seriesId: check.id,
    entryId: entry.id,
  };
}
export function savedSources(checks: SavedCheckSeries[], projectId: string) {
  return checks
    .filter((c) => c.projectId === projectId && c.reportSources?.length && !c.command && !c.routineId)
    .slice(0, 12)
    .flatMap((c, i) => {
      const e = c.entries[0];
      if (!e?.report || e.seriesId !== c.id || !Object.values(e.report.totals).some(Number.isFinite))
        return [];
      return [snapshotSource(c, e, 'S' + (i + 1))];
    });
}

// Only carry a reading forward while its associated finding is active.
// Keep the owner's interpretation and verifier's judgment out of the raw measurement.
export function attachedReadings(item: WorkRecord): EvidenceSource[] {
  const active = new Set(item.findings.filter((f) => !f.retiredAt).map((f) => f.id));
  return (item.passes ?? [])
    .flatMap((p) => {
      const id = p.recorded?.findingId;
      if (!id || !active.has(id) || !p.observation || !p.verification) return [];
      return [{ ...p.observation, id: 'R-' + id, seriesId: undefined }];
    })
    .slice(-8);
}

const exec = promisify(execFile);
export const literal = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[\p{L}\p{N}_./ -]+$/u);
export const fileExcerpt = /^([\p{L}\p{N}_./ ()\[\]-]{1,150})#L([1-9]\d{0,5})$/u;
// Only the host can bind a repository selector to a path. Stable selectors
// prevent an old plan from targeting a different repository after reordering.
type ProjectRepos = { primaryRepo: string; repos?: string[] };
const selector = (root: string) =>
  'repo-' + createHash('sha256').update(root).digest('hex').slice(0, 12) + ':';
export function investigationRepos(
  project: ProjectRepos,
  repos: { root: string; candidates: string[]; available: boolean }[] = []
) {
  return [...new Set([project.primaryRepo, ...(project.repos ?? [])])].map((root) => {
    const info = repos.find((r) => r.root === root);
    return {
      name: safeLine(basename(root)) ? basename(root) : 'Repository',
      prefix: root === project.primaryRepo ? '' : selector(root),
      available: info?.available,
      candidates: info?.candidates.filter((f) => safeFile(f) && !/[\r\n]/.test(f) && safeLine(f)).slice(0, 8),
    };
  });
}
export function inspectionRequest(argument: string) {
  const prefix = /^repo-[a-f0-9]{12}:/.exec(argument)?.[0] ?? '';
  const query = argument.slice(prefix.length);
  if (argument.length <= 160 && (literal.safeParse(query).success || fileExcerpt.test(query)))
    return { prefix, query };
}
export async function inspectProject(project: ProjectRepos, argument: string): Promise<EvidenceSource> {
  const request = inspectionRequest(argument);
  if (!request) fail('Choose a tracked search or source excerpt.', 422);
  const { prefix, query } = request;
  if (!prefix) return inspectTracked(project.primaryRepo, query);
  const root = project.repos?.find((path) => selector(path) === prefix);
  if (!root) fail('Choose a repository registered to this project.', 422);
  const reading = await inspectTracked(root, query);
  const name = investigationRepos(project).find((r) => r.prefix === prefix)?.name;
  return {
    ...reading,
    label: name + ' · ' + reading.label,
    text: 'Repository · ' + name + ' · ' + prefix + '\n' + reading.text,
  };
}

export async function inspectTracked(root: string, argument: string): Promise<EvidenceSource> {
  const excerptRequest = fileExcerpt.exec(argument);
  if (!excerptRequest && !literal.safeParse(argument).success) fail('Use one literal search term.', 422);
  const { stdout } = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z'], {
    cwd: root,
    timeout: 5000,
    maxBuffer: 6000000,
  });
  const term = argument.toLowerCase();
  const files = stdout
    .split('\0')
    // Check each path component so long nested paths are not mistaken for base64.
    .filter(
      (file) =>
        safeFile(file) &&
        !/[\r\n]/.test(file) &&
        file
          .split('/')
          .every(
            (part) =>
              safeLine(part) || (/^\d+_[a-z_]+\.sql$/.test(part) && safeLine(part.replaceAll('_', ' ')))
          )
    )
    .sort((a, b) => Number(b.toLowerCase().includes(term)) - Number(a.toLowerCase().includes(term)));
  if (excerptRequest) {
    const [, file, line] = excerptRequest;
    const body = files.includes(file) ? await safeSourceContents(root, file) : undefined;
    if (!body) fail('Choose an eligible file from a tracked search.', 422);
    const lines = body.split(/\r?\n/);
    const start = Math.max(0, Number(line) - 13);
    if (Number(line) > lines.length) fail('The requested line is outside this file.', 422);
    const selected = lines
      .slice(start, start + 36)
      .flatMap((text, i) =>
        text.trim() && safeLine(text) ? [file + '#L' + (start + i + 1) + ' ' + text.slice(0, 240)] : []
      );
    return {
      id: 'R1',
      label: 'Source excerpt · ' + argument,
      kind: selected.length ? 'repository' : 'context',
      text: [
        'Working tree · ' + new Date().toISOString() + ' · filtered excerpt, some lines may be omitted.',
        ...selected,
      ].join('\n'),
    };
  }
  const matches: string[] = [];
  const paths: string[] = [];
  let read = 0;
  for (const file of files.slice(0, 500)) {
    if (matches.length >= 12) break;
    const body = await safeSourceContents(root, file);
    if (!body) continue;
    read++;
    // A migration number often appears only in its filename. Surface the actual
    // declarations, while keeping filename-only matches out of verified evidence.
    const filename = file.split('/').at(-1)!.toLowerCase();
    const named = filename.includes(term) || file.toLowerCase() === term;
    if (named && paths.length < 6) paths.push(file);
    for (const [index, line] of body.split(/\r?\n/).entries()) {
      const declaration =
        named && filename.endsWith('.sql')
          ? /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-z_][a-z_0-9]*\.)?[a-z_][a-z_0-9]*(?=\s|\(|$)/i.exec(
              line
            )?.[0]
          : undefined;
      const excerpt = line.toLowerCase().includes(term) ? line : declaration;
      if (excerpt && safeLine(line))
        matches.push(file + '#L' + (index + 1) + ' ' + excerpt.trim().slice(0, 240));
      if (matches.length >= 12) break;
    }
  }
  if (!read) fail('No readable tracked source files in the project repository.', 422);
  return {
    id: 'R1',
    label: 'Tracked source · ' + argument,
    kind: matches.length ? 'repository' : 'context',
    text: [
      'Working tree · ' +
        new Date().toISOString() +
        ' · searched ' +
        read +
        ' of ' +
        files.length +
        ' eligible files · up to 12 matching lines or table declarations. A missing match does not establish absence.',
      ...(paths.length ? ['Matching filenames · ' + paths.join(', ')] : []),
      ...matches,
    ].join('\n'),
  };
}

// A single literal path prefix or event name. No user identifiers, arbitrary dimensions,
// property IDs, commands or model-supplied MCP tool names cross this boundary.
export const gaFilter = z.string().regex(/^(?:\/[a-zA-Z0-9_./-]{1,98}|[a-zA-Z][a-zA-Z0-9_]{0,39})$/);
export async function dailyAudience(
  projectId: string,
  project: ReportProject,
  filter: string,
  discover = false
): Promise<EvidenceSource> {
  if (!gaFilter.safeParse(filter).success) fail('Choose one GA4 event name or page path.', 422);
  const config = reportSettings(projectId, project);
  if (!config.gaMcp) fail('Connect the local Google Analytics MCP server first.', 409);
  const path = filter.startsWith('/');
  if (discover && !path) fail('Choose a GA4 page path prefix.', 422);
  return withLocalServer('google-analytics', async (call) => {
    const property_id = await gaProperty(config, call);
    const query = {
      property_id,
      date_ranges: [{ start_date: '14daysAgo', end_date: 'yesterday' }],
      metrics: discover ? ['totalUsers'] : ['totalUsers', 'activeUsers'],
      dimensions: [discover ? 'eventName' : 'date'],
      ...(discover ? { limit: 50 } : {}),
      dimension_filter: {
        filter: {
          field_name: path ? 'pagePath' : 'eventName',
          string_filter: { match_type: path ? 'BEGINS_WITH' : 'EXACT', value: filter },
        },
      },
    };
    const raw = await call('run_report', query);
    if (discover) return eventInventory(raw, filter);
    const source = audienceResult(raw, filter);
    if (path) {
      // A path can match GA events from users who have no recorded page_view.
      // Keep the broader series even when the narrower report is unavailable.
      try {
        const views = await call('run_report', {
          ...query,
          dimension_filter: {
            and_group: {
              expressions: [
                query.dimension_filter,
                {
                  filter: {
                    field_name: 'eventName',
                    string_filter: { match_type: 'EXACT', value: 'page_view' },
                  },
                },
              ],
            },
          },
        });
        source.text +=
          '\nSame path prefix, restricted to page_view events only:\n' + audienceResult(views, filter).text;
      } catch {
        source.text += '\nNo usable page_view breakdown. Path counts alone cannot establish page views.';
      }
    }
    return source;
  });
}

// GA4 evaluates "yesterday" in the property calendar, which can differ from both
// the server and the viewer. Subtract calendar days, even across a DST change.
export function audienceWindow(raw: unknown, now = new Date()) {
  const report = Array.isArray(raw) ? raw[0] : raw;
  const zone = report?.metadata?.time_zone ?? report?.metadata?.timeZone;
  let period = 'last 14 completed property days (exact dates unknown)';
  if (typeof zone === 'string') {
    try {
      const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short' });
      const today = Date.parse(calendar.format(now) + 'T00:00:00Z');
      const ago = (n: number) => new Date(today - n * 86400000).toISOString().slice(0, 10);
      period = ago(14) + ' through ' + ago(1) + ' (' + calendar.resolvedOptions().timeZone + ')';
    } catch {
      // Keep the relative range if the server cannot interpret this time zone.
    }
  }
  return period + ' · collected ' + now.toISOString();
}
export function eventInventory(raw: unknown, filter: string): EvidenceSource {
  const report = z
    .object({ rows: z.array(z.record(z.unknown())).min(1).max(50) })
    .safeParse(Array.isArray(raw) ? raw[0] : raw);
  if (!report.success)
    fail('GA4 returned no usable event list for this path. Coverage remains unknown.', 422);
  const events = new Map<string, string>();
  for (const row of report.data.rows) {
    const name = z
      .tuple([z.object({ value: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/) })])
      .safeParse(row.dimension_values ?? row.dimensionValues);
    const count = z
      .tuple([z.object({ value: z.string().regex(/^\d{1,15}$/) })])
      .safeParse(row.metric_values ?? row.metricValues);
    if (name.success && count.success) events.set(name.data[0].value, count.data[0].value);
  }
  if (!events.size) fail('No usable event names for this path. Coverage remains unknown.', 422);
  return {
    id: 'R1',
    kind: 'report',
    label: 'GA4 events · page path starts with ' + filter,
    text: [
      'Users per event · ' + audienceWindow(raw),
      'Up to 50 events. Period totals can overlap. Missing events do not establish absence or zero users.',
      ...[...events].sort().map(([name, n]) => name + ' · ' + n),
    ].join('\n'),
  };
}
export function audienceResult(raw: unknown, filter: string): EvidenceSource {
  const report = z
    .object({
      rows: z.array(z.record(z.unknown())).max(14),
      row_count: z.number().optional(),
      rowCount: z.number().optional(),
    })
    .parse(Array.isArray(raw) ? raw[0] : raw);
  if (
    !report.rows.length ||
    (report.row_count ?? report.rowCount ?? report.rows.length) !== report.rows.length
  )
    fail('GA4 returned no usable daily series. Check the event or path. Missing rows are not zero.', 422);
  const days = new Map<string, string>();
  for (const row of report.rows) {
    const date = z
      .tuple([z.object({ value: z.string().regex(/^\d{8}$/) })])
      .parse(row.dimension_values ?? row.dimensionValues)[0].value;
    const [total, active] = z
      .array(z.object({ value: z.string().regex(/^\d{1,15}$/) }))
      .min(1)
      .max(2)
      .parse(row.metric_values ?? row.metricValues);
    const day = date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6);
    if (!z.string().date().safeParse(day).success || (active && Number(active.value) > Number(total.value)))
      fail('GA4 returned invalid dates or counts.', 422);
    if (days.has(day)) fail('GA4 returned duplicate daily values.', 422);
    days.set(day, total.value + ' total' + (active ? ', ' + active.value + ' active' : ''));
  }
  return {
    id: 'R1',
    kind: 'report',
    label: 'GA4 · ' + (filter.startsWith('/') ? 'page path starts with ' : 'event equals ') + filter,
    text: [
      'Daily distinct users (GA4 totalUsers, activeUsers when available) · ' + audienceWindow(raw),
      'Missing days are unknown. Thresholding is possible. Visits and loads do not prove gameplay or registration.',
      ...[...days].sort().map(([d, n]) => d + ' · ' + n),
    ].join('\n'),
  };
}
