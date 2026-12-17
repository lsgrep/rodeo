import { postgresApp, postgresSurfaces, postgresBreakdowns } from './postgresEvidence.js';
import { googleMeasurements, type Measurements } from './reportMeasurements.js';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ReportMetric, ReportSource, ReportPeriod, ReportSnapshot } from '@rodeo/protocol';
import { z } from 'zod';
import { homedir } from 'node:os';

import {
  discoverReports,
  withLocalServer,
  gaProperty,
  gaReport,
  searchReport,
  accountCount,
  type ReportProject,
} from './localReports.js';

const exec = promisify(execFile);
const settings = z.object({
  browserHost: z.union([z.string().trim().toLowerCase(), z.literal(false)]).optional(),
  chatEvent: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/)
    .optional(),
  postgres: z.boolean().optional(),
  postgresApp: postgresApp.optional(),
  postgresSurfaces: postgresSurfaces.optional(),
  postgresBreakdowns: postgresBreakdowns.optional(),
  pgService: z
    .string()
    .regex(/^[\w.-]+$/)
    .optional(),
  ga4Property: z.string().regex(/^\d+$/).optional(),
  searchSite: z
    .string()
    .regex(/^(https?:\/\/|sc-domain:).+/)
    .optional(),
});
type Settings = { primaryRepo?: string; repos?: string[] } & z.infer<typeof settings> &
  Partial<Omit<ReturnType<typeof discoverReports>, 'browserHost'>>;
const names = {
  supabase: 'Supabase',
  ga4: 'GA4',
  searchConsole: 'Search Console',
  chatSessions: 'Chat sessions',
};

function overrides(projectId: string): z.infer<typeof settings> {
  try {
    const config = JSON.parse(
      readFileSync(join(process.env.RODEO_DATA_DIR || join(homedir(), '.rodeo'), 'reporting.json'), 'utf8')
    );
    if (!config || typeof config !== 'object' || Array.isArray(config))
      return { postgres: false, browserHost: false };
    return Object.hasOwn(config, projectId) ? settings.parse(config[projectId]) : {};
  } catch (error) {
    // A broken override must not silently switch the investigation to the repository database.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {} : { postgres: false, browserHost: false };
  }
}

export function reportSettings(projectId: string, project?: ReportProject): Settings {
  return {
    primaryRepo: project?.primaryRepo,
    repos: project?.repos,
    ...(project && discoverReports(project)),
    ...overrides(projectId),
  };
}

// This description is safe to share with the planner. No environment values or server commands.
export function reportConnections(config: Settings) {
  const ga = config.gaMcp ? 'google-analytics MCP' : config.ga4Property ? 'Google API' : undefined;
  return {
    supabase: config.pgService
      ? 'PostgreSQL users and signups'
      : config.supabaseRef
        ? 'Linked Supabase account total only'
        : undefined,
    ga4: ga,
    searchConsole:
      config.searchMcp && (config.host || config.searchSite)
        ? 'search-console MCP'
        : config.searchSite
          ? 'Google API'
          : undefined,
    chatSessions: ga && config.chatEvent ? ga + ' sessions with ' + config.chatEvent : undefined,
  };
}
export function setupNeeded(config: Settings, sources: ReportSource[]) {
  const connections = reportConnections(config);
  const keys = {
    supabase: 'pgService',
    ga4: 'ga4Property',
    searchConsole: 'searchSite',
    chatSessions: connections.ga4 ? 'chatEvent' : 'ga4Property, chatEvent',
  };
  return sources.filter((s) => !connections[s]).map((s) => names[s] + ' (' + keys[s] + ')');
}

export function reportDates(now: Date, period: ReportPeriod) {
  const endExclusive = new Date(
    Date.UTC(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - (period === 'previousWeek' ? (now.getDay() + 6) % 7 : 0)
    )
  );
  const day = (offset: number) =>
    new Date(endExclusive.getTime() + offset * 86400000).toISOString().slice(0, 10);
  return { startDate: day(-7), endDate: day(-1) };
}
export const previousWeek = (now: Date) => reportDates(now, 'previousWeek');
type Period = ReturnType<typeof reportDates>;
const count = z.number().int().nonnegative();
const decimal = z.string().regex(/^\d+$/).transform(Number).pipe(count);
async function supabase(service: string, dates: Period) {
  // Aggregate only. Connection details stay in the local PostgreSQL service file.
  const sql = `SELECT (SELECT count(*) FROM auth.users),day::date,count(u.created_at)
    FROM generate_series(DATE '${dates.startDate}',DATE '${dates.endDate}',INTERVAL '1 day') day
    LEFT JOIN auth.users u ON u.created_at >= day AND u.created_at < day + INTERVAL '1 day'
    GROUP BY day ORDER BY day`;
  const { stdout } = await exec('psql', ['-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    timeout: 15000,
    maxBuffer: 8192,
    env: {
      ...process.env,
      PGSERVICE: service,
      PGCONNECT_TIMEOUT: '8',
      PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000 -c timezone=UTC',
    },
  });
  const days = z
    .array(z.tuple([decimal, z.string().regex(/^\d{4}-\d{2}-\d{2}$/), decimal]))
    .length(7)
    .parse(
      stdout
        .trim()
        .split('\n')
        .map((line) => line.split('|'))
    );
  return {
    totals: { accounts: days[0][0], signups: days.reduce((sum, row) => sum + row[2], 0) },
    daily: Object.fromEntries(days.map(([, day, signups]) => [day, { signups }])),
  };
}
async function googleToken() {
  const { stdout } = await exec('gcloud', ['auth', 'application-default', 'print-access-token', '--quiet'], {
    timeout: 10000,
    maxBuffer: 16384,
  });
  return stdout.trim();
}
async function googleReport(
  source: 'ga4' | 'searchConsole',
  id: string,
  dates: Period,
  token: string,
  chatEvent?: string
) {
  const ga = source === 'ga4';
  const url = ga
    ? `https://analyticsdata.googleapis.com/v1beta/properties/${id}:runReport`
    : `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(id)}/searchAnalytics/query`;
  return googleMeasurements(chatEvent ? 'chatSessions' : source, dates, async (daily) => {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(
        ga
          ? {
              dateRanges: [dates],
              dimensions: daily ? [{ name: 'date' }] : [],
              metrics: chatEvent ? [{ name: 'sessions' }] : [{ name: 'totalUsers' }, { name: 'sessions' }],
              ...(chatEvent
                ? {
                    dimensionFilter: {
                      filter: {
                        fieldName: 'eventName',
                        stringFilter: { matchType: 'EXACT', value: chatEvent },
                      },
                    },
                  }
                : {}),
            }
          : { ...dates, dimensions: daily ? ['date'] : [], dataState: 'all' }
      ),
    });
    if (!res.ok) throw new Error('Report unavailable');
    return res.json();
  });
}

const labels: Record<ReportMetric, string> = {
  accounts: 'users now',
  signups: 'signups',
  visitors: 'GA4 users',
  sessions: 'GA4 sessions',
  chatSessions: 'sessions with chat',
  clicks: 'search clicks',
  impressions: 'impressions',
};
const readers = { supabase, googleToken, googleReport };
export async function productReport(
  sources: ReportSource[],
  config: Settings & { period?: ReportPeriod },
  now = new Date(),
  read = readers
) {
  const dates = reportDates(now, config.period ?? 'previousWeek');
  let token: Promise<string> | undefined;
  let incomplete = false;
  const connections = reportConnections(config);
  const gaSources = sources.filter((s) => (s === 'ga4' || s === 'chatSessions') && connections[s]);
  // Share the GA session and property lookup. Each metric can still fail independently.
  const ga =
    config.gaMcp && gaSources.length
      ? withLocalServer('google-analytics', async (call) => {
          const id = await gaProperty(config, call);
          return Promise.allSettled(
            gaSources.map((s) =>
              gaReport(call, id, dates, s === 'chatSessions' ? config.chatEvent : undefined)
            )
          );
        })
      : undefined;
  const values = await Promise.all(
    sources.map(async (source): Promise<Measurements | string> => {
      if (!connections[source]) {
        incomplete = true;
        return names[source] + (source === 'chatSessions' ? ' need setup' : ' needs setup');
      }
      try {
        if (source === 'supabase')
          return config.pgService
            ? await read.supabase(config.pgService, dates)
            : await accountCount(config.supabaseRef!);
        if (source === 'searchConsole' && config.searchMcp)
          return await withLocalServer('search-console', (call) => searchReport(config, dates, call));
        if (source !== 'searchConsole' && ga) {
          const result = (await ga)[gaSources.indexOf(source)];
          if (result.status === 'rejected') throw result.reason;
          return result.value;
        }
        token ??= read.googleToken();
        return source === 'searchConsole'
          ? await read.googleReport(source, config.searchSite!, dates, await token)
          : await read.googleReport(
              'ga4',
              config.ga4Property!,
              dates,
              await token,
              source === 'chatSessions' ? config.chatEvent : undefined
            );
      } catch {
        incomplete = true;
        return names[source] + ' unavailable';
      }
    })
  );
  const snapshot: ReportSnapshot = { ...dates, totals: {}, daily: {}, notices: [] };
  const display = values.map((reading, index) => {
    if (typeof reading === 'string') {
      snapshot.notices.push(reading);
      return reading;
    }
    if (reading.dailyUnavailable) {
      incomplete = true;
      snapshot.notices.push(names[sources[index]] + ' daily breakdown unavailable');
    }
    if (reading.totals.accounts !== undefined && reading.totals.signups === undefined)
      snapshot.notices.push('Weekly signups require a read-only PostgreSQL service (pgService).');
    Object.assign(snapshot.totals, reading.totals);
    for (const [date, metrics] of Object.entries(reading.daily ?? {}))
      Object.assign((snapshot.daily[date] ??= {}), metrics);
    return Object.entries(reading.totals)
      .map(([key, value]) => value + ' ' + labels[key as ReportMetric])
      .join(' · ');
  });
  return {
    snapshot,
    summary: [dates.startDate + ' – ' + dates.endDate, ...display].join(' · '),
    status: incomplete ? ('warn' as const) : ('ok' as const),
  };
}
