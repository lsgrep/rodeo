import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { z } from 'zod';
import type { EvidenceSource } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';

const exec = promisify(execFile);
// Only host-owned reporting.json can select a remote application. The planner
// supplies neither a destination, an executable, a connection string nor SQL.
export const postgresApp = z
  .object({
    host: z
      .string()
      .max(253)
      .regex(/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
    container: z
      .string()
      .max(128)
      .regex(/^[a-zA-Z0-9][\w.-]*$/),
    python: z
      .string()
      .max(200)
      .regex(/^\/(?:[\w.-]+\/)*python(?:3(?:\.\d+)?)?$/),
    dbHost: z
      .string()
      .max(253)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
  })
  .strict();
type App = z.infer<typeof postgresApp>;

async function applicationQuery(app: App, sql: string) {
  // Use stdin instead of process arguments. Never forward provider credentials
  // or relay remote diagnostics (which could contain DSNs) to the investigation.
  const script = `
import os, sys, psycopg
from psycopg.conninfo import conninfo_to_dict
try:
    url = os.environ['DATABASE_URL']
    cfg = conninfo_to_dict(url)
    if cfg.get('host') != ${JSON.stringify(app.dbHost)} or cfg.get('sslmode') != 'verify-full' or cfg.get('hostaddr'):
        sys.exit(41)
    with psycopg.connect(url, connect_timeout=5, options='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000') as db:
        db.execute("SET LOCAL search_path=pg_catalog")
        db.execute("SET LOCAL TIME ZONE 'UTC'")
        if db.execute("SHOW transaction_read_only").fetchone()[0] != 'on':
            sys.exit(42)
        rows = db.execute(${JSON.stringify(sql)}).fetchall()
        db.rollback()
    for row in rows:
        print('|'.join('t' if v is True else 'f' if v is False else str(v) for v in row))
except psycopg.errors.InsufficientPrivilege:
    sys.exit(43)
except psycopg.errors.QueryCanceled:
    sys.exit(44)
except Exception:
    sys.exit(45)
`;
  const command = exec(
    'ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ConnectTimeout=6',
      app.host,
      'docker',
      'exec',
      '-i',
      app.container,
      app.python,
      '-IB',
      '-',
    ],
    { timeout: 25000, maxBuffer: 32768 }
  );
  command.child.stdin?.on('error', () => {
    /* exec reports early termination below */
  });
  command.child.stdin?.end(script);
  return command;
}

function appFailure(code: unknown) {
  switch (code) {
    case 41:
      return 'The application database host or TLS settings do not match the reporting configuration.';
    case 42:
      return 'Could not verify a read-only transaction.';
    case 43:
      return 'The application role lacks read access.';
    case 44:
      return 'The read exceeded the query timeout.';
    case 255:
      return 'Check the application SSH connection and trusted host key.';
    case 'ENOENT':
      return 'Install SSH on the Rodeo host.';
    default:
      return 'Check the configured application container, Python environment and database connection.';
  }
}

export const postgresSurfaces = z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).max(10);
const name = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/i);
export const postgresBreakdowns = z
  .array(
    z
      .object({
        table: name,
        column: name,
        values: postgresSurfaces,
      })
      .strict()
  )
  .max(12);
type Settings = {
  primaryRepo?: string;
  repos?: string[];
  pgService?: string;
  postgres?: boolean;
  postgresApp?: App;
  postgresSurfaces?: string[];
  postgresBreakdowns?: z.infer<typeof postgresBreakdowns>;
};
const day = z.string().date();
const target = z
  .string()
  .regex(
    /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}(?::[a-z_][a-z0-9_]{0,62})?(?:@(?:[a-z_][a-z0-9_]{0,62}=)?[a-z][a-z0-9_]{0,39})?$/i
  );
const request = z.tuple([day, day, target]).rest(target);
export const postgresInstructions =
  'postgres: use inventory first to discover readable public tables with identity and date/time columns. Then use YYYY-MM-DD YYYY-MM-DD target optionally followed by a second target for daily distinct IDs, rows, IDs with a positive counter where listed, and same-day ID overlap. Copy targets verbatim including :identity and any @filter. An ID may represent an account, visitor, actor, device or an unrelated entity. Verify its meaning before comparing sources or counting people. Use 1–28 completed UTC days. Match column names from inventory. A listed table.column@surface limits the read to that exact surface. A listed table.column@field=value filters to that exact category. Use only listed forms. Separate background activity from user actions. Try these reads before asking the owner for database evidence. Check event semantics, environment and date assignment in project sources. An available connection alone does not establish production coverage.';

export function postgresRequest(argument: string) {
  if (argument === 'inventory') return 'inventory';
  const parsed = request.safeParse(argument.split(' '));
  if (!parsed.success || parsed.data.length > 4 || argument.length > 160) return;
  const [start, end, first, second] = parsed.data;
  const span = Date.parse(end) - Date.parse(start);
  if (span < 0 || span >= 28 * 86400000 || Date.parse(end) + 86400000 > Date.now() || first === second)
    return;
  return { start, end, first, second };
}

// The project is fixed by the host. Do not source shell files or inherit a different
// project's database, service, password file, options or startup script.
async function connection(config: Settings): Promise<NodeJS.ProcessEnv | undefined> {
  if (config.postgres === false || config.postgresApp) return;
  if (config.pgService)
    return {
      PGSERVICE: config.pgService,
      PGSERVICEFILE: process.env.PGSERVICEFILE,
      PGPASSFILE: process.env.PGPASSFILE,
    };
  if (!config.primaryRepo) return;
  // Preserve primary precedence. Ambiguous secondary connections require an
  // explicit project service. Never fail over after a malformed connection.
  const primary = await repoConnection(config.primaryRepo);
  if (primary !== undefined) return primary ?? undefined;
  let selected: NodeJS.ProcessEnv | undefined;
  for (const root of new Set(config.repos)) {
    if (root === config.primaryRepo) continue;
    const candidate = await repoConnection(root);
    if (candidate === null || (candidate && selected)) return;
    if (candidate) selected = candidate;
  }
  return selected;
}

async function repoConnection(root: string): Promise<NodeJS.ProcessEnv | null | undefined> {
  try {
    const cwd = await realpath(root);
    const candidates = ['.env.local', '.env'];
    const result = await exec('git', ['-c', 'core.fsmonitor=false', 'check-ignore', '--', ...candidates], {
      cwd,
      timeout: 3000,
    }).catch((error) => {
      if (error.code === 1) return undefined; // no ignored candidates
      throw error;
    });
    if (!result) return undefined;
    const { stdout } = result;
    for (const file of candidates) {
      if (!stdout.split('\n').includes(file)) continue;
      const handle = await open(
        join(cwd, file),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!handle) continue;
      let raw;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 262144 || stat.nlink !== 1) return null;
        const vars = parseEnv(await handle.readFile('utf8'));
        raw = vars.DATABASE_URL;
      } finally {
        await handle.close();
      }
      if (!raw) continue;
      const url = new URL(raw);
      const db = decodeURIComponent(url.pathname.slice(1));
      const user = decodeURIComponent(url.username);
      const password = decodeURIComponent(url.password);
      if (
        !['postgres:', 'postgresql:'].includes(url.protocol) ||
        !/^[a-zA-Z0-9.-]+$/.test(url.hostname) ||
        !/^[\w.-]+$/.test(db) ||
        !/^[\w.@-]+$/.test(user) ||
        !password ||
        /[\0\r\n]/.test(password) ||
        url.hash ||
        [...url.searchParams.keys()].some((k) => k !== 'sslmode')
      )
        return null;
      const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
      const mode = url.searchParams.get('sslmode') ?? (local ? 'prefer' : 'require');
      if (!['require', 'verify-ca', 'verify-full', ...(local ? ['prefer', 'disable'] : [])].includes(mode))
        return null;
      return {
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGDATABASE: db,
        PGUSER: user,
        PGPASSWORD: password,
        PGSSLMODE: mode,
        PGPASSFILE: '/dev/null',
        PGSSLCERT: '/nonexistent/rodeo/client.crt',
        PGGSSENCMODE: 'disable',
      };
    }
  } catch {
    return null;
  }
}

export async function hasPostgres(config: Settings) {
  if (config.postgresApp)
    return config.postgres !== false && postgresApp.safeParse(config.postgresApp).success;
  return !!(await connection(config));
}

// Only return a small vocabulary of typed fields. No sample records, arbitrary
// expressions, views, foreign tables, policies, or database identifiers leave the host.
function catalog(breakdowns: z.infer<typeof postgresBreakdowns>) {
  // Text filters come from host settings. Identity candidates come from naming
  // conventions or a single-column foreign key. Never infer what an ID represents.
  const fields = ['surface', ...breakdowns.map((b) => b.column)].map((f) => `'${f}'`).join(',');
  return `SELECT c.relname, t.attname, t.atttypid::regtype, u.atttypid::regtype,
  COALESCE((SELECT min(n.attname::text) FROM pg_attribute n WHERE n.attrelid=c.oid
    AND n.attname ~ '^([a-zA-Z_][a-zA-Z0-9_]{0,55})(_[Cc]ount|Count)$'
    AND n.attname !~* '(secret|token|password|credential|api_key)'
    AND n.atttypid IN (20,21,23) AND NOT n.attisdropped HAVING count(*)=1),'-'),c.relrowsecurity,
  COALESCE((SELECT string_agg(s.attname::text, ',' ORDER BY s.attname)
    FROM pg_attribute s WHERE s.attrelid=c.oid AND s.attname IN (${fields})
    AND s.atttypid IN (25,1043) AND NOT s.attisdropped),'-'), u.attname
  FROM pg_class c
  JOIN pg_attribute t ON t.attrelid=c.oid AND t.atttypid IN (1082,1114,1184) AND NOT t.attisdropped
  JOIN pg_attribute u ON u.attrelid=c.oid AND u.atttypid IN (20,21,23,25,1043,2950) AND NOT u.attisdropped
  WHERE u.attname ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,62}$'
    AND (u.attname ~ '(_[iI][dD]|Id|ID)$' OR u.attname IN ('uid','created_by','createdBy')
      OR EXISTS (SELECT FROM pg_constraint fk WHERE fk.conrelid=c.oid AND fk.contype='f'
        AND fk.conkey=ARRAY[u.attnum]))
    AND c.relnamespace='public'::regnamespace AND c.relkind='r' AND NOT c.relispartition
    AND has_table_privilege(c.oid,'SELECT')
    AND c.relname ~* '^[a-z_][a-z0-9_]{0,62}$' AND t.attname ~* '^[a-z_][a-z0-9_]{0,62}$'
    AND (c.relname::text || '.' || t.attname::text || '.' || u.attname::text) !~* '(secret|token|password|credential|api_?key)'
  ORDER BY (u.attname IN ('user_id','userId','userID','uid')) DESC,c.relname,t.attname,u.attname LIMIT 101`;
}
const column = z.tuple([
  name,
  name,
  z.enum(['date', 'timestamp without time zone', 'timestamp with time zone']),
  z.enum(['smallint', 'integer', 'bigint', 'uuid', 'text', 'character varying']),
  z.union([name, z.literal('-')]),
  z.enum(['t', 'f']),
  z.string().regex(/^(?:-|[a-z0-9_,]+)$/i),
  name,
]);
type Column = z.infer<typeof column> & { segment?: { column: string; value: string; label: string } };
const count = z.string().regex(/^\d+$/);
const row = z.tuple([day, count, count, count, count, count, count, count]);
const key = (c: Column) =>
  c[0] + '.' + c[1] + (c[7] === 'user_id' ? '' : ':' + c[7]) + (c.segment ? '@' + c.segment.label : '');

function daily(c: Column, start: string, end: string) {
  const [table, time, , , counter, , , identity] = c;
  // Collapse to one row per day and ID before joining. Keep missing identities
  // in row counts but exclude them from every distinct-user measurement.
  return `SELECT "${time}"::date AS d, "${identity}"::text AS uid, count(*) AS n,
      ${counter !== '-' ? 'bool_or("' + counter + '">0)' : 'false'} AS positive
    FROM ONLY public."${table}"
    WHERE "${time}" >= DATE '${start}' AND "${time}" < DATE '${end}' + 1
    ${c.segment ? `AND "${c.segment.column}" = '${c.segment.value}'` : ''}
    GROUP BY 1,2`;
}
function series(start: string, end: string, a: Column, b?: Column) {
  return `WITH a AS (${daily(a, start, end)}),
    b AS (${b ? daily(b, start, end) : 'SELECT * FROM a WHERE false'}),
    days AS (SELECT DATE '${start}'+i AS day FROM generate_series(0, DATE '${end}'-DATE '${start}') i)
    SELECT day, coalesce(sum(a.n),0),count(a.uid),count(a.uid) FILTER (WHERE a.positive),
      coalesce(sum(b.n),0),count(b.uid),count(b.uid) FILTER (WHERE b.positive),
      count(*) FILTER (WHERE a.uid IS NOT NULL AND b.uid IS NOT NULL)
    FROM days LEFT JOIN (a FULL JOIN b USING(d,uid)) ON day=d GROUP BY day ORDER BY day`;
}

export async function postgresEvidence(config: Settings, argument: string): Promise<EvidenceSource> {
  const req = postgresRequest(argument);
  if (!req) fail('Choose a PostgreSQL inventory or valid daily activity request.', 422);
  const app =
    config.postgres !== false && config.postgresApp
      ? postgresApp.safeParse(config.postgresApp).data
      : undefined;
  const env = await connection(config);
  if (!env && !app)
    fail('No eligible project PostgreSQL connection. Check the local database configuration.', 409);
  async function query(sql: string) {
    try {
      const { stdout } = app
        ? await applicationQuery(app, sql)
        : await exec(
            'psql',
            [
              '-X',
              '-w',
              '-qAt',
              '-v',
              'ON_ERROR_STOP=1',
              '-c',
              "BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle='ISO'; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='2s';",
              '-c',
              sql,
              '-c',
              'ROLLBACK',
            ],
            {
              env: {
                PATH: process.env.PATH,
                ...env,
                PGCONNECT_TIMEOUT: '5',
                PGCLIENTENCODING: 'UTF8',
                LC_ALL: 'C',
              },
              timeout: 17000,
              maxBuffer: 32768,
            }
          );
      return stdout.trim()
        ? stdout
            .trim()
            .split('\n')
            .map((line) => line.split('|'))
        : [];
    } catch (e) {
      if (app) fail('PostgreSQL read unavailable. ' + appFailure((e as NodeJS.ErrnoException).code), 422);
      const error = e as { code?: string; stderr?: string };
      const message = /timeout expired|connection timed out|network is unreachable|no route to host/i.test(
        error.stderr ?? ''
      )
        ? 'The configured database is unreachable. Check the project network or configure a private pgService in reporting.json.'
        : /connection refused/i.test(error.stderr ?? '')
          ? 'The configured database refused the connection. Check the reporting endpoint.'
          : error.code === 'ENOENT'
            ? 'Install psql on the Rodeo host.'
            : /permission denied/i.test(error.stderr ?? '')
              ? 'The reporting role lacks read access.'
              : /authentication failed|no password/i.test(error.stderr ?? '')
                ? 'Authentication failed. Check the project connection.'
                : /ssl|certificate/i.test(error.stderr ?? '')
                  ? 'Check the PostgreSQL TLS configuration.'
                  : 'Check the project connection, network and query timeout.';
      fail('PostgreSQL read unavailable. ' + message, 422);
    }
  }
  const breakdowns = postgresBreakdowns.parse(config.postgresBreakdowns ?? []);
  const parsed = z
    .array(column)
    .max(101)
    .safeParse(await query(catalog(breakdowns)));
  if (!parsed.success) fail('Unexpected PostgreSQL inventory format.', 422);
  // Only expose exact, host-configured surface labels. Never enumerate arbitrary stored values.
  const surfaces = postgresSurfaces.safeParse(config.postgresSurfaces).data ?? [];
  const cols: Column[] = parsed.data.slice(0, 100).flatMap((c) => {
    const fields = c[6].split(',');
    const filters = [
      ...(fields.includes('surface')
        ? surfaces.map((value) => ({ column: 'surface', value, label: value }))
        : []),
      ...breakdowns
        .filter((b) => b.table === c[0] && fields.includes(b.column))
        .flatMap(({ column, values }) =>
          values.map((value) => ({ column, value, label: column + '=' + value }))
        ),
    ];
    return [c, ...filters.map((filter) => Object.assign([...c] as Column, { segment: filter }))];
  });
  const source = { id: 'R1', kind: 'report' as const, label: 'PostgreSQL · ' + argument };
  const header =
    (app
      ? 'Project PostgreSQL · application connection · read only · TLS verified · collected '
      : 'Project PostgreSQL · collected ') + new Date().toISOString();
  if (req === 'inventory')
    return {
      ...source,
      text: [
        header,
        'Readable public base tables · target, time type, identity and type, optional counter and row security. Identity names alone cannot establish human activity. Visibility, retention and production coverage unverified.',
        ...cols
          .slice(0, 100)
          .map((c) =>
            [key(c), c[2], c[7] + ' ' + c[3], c[4] !== '-' && c[4], c[5] === 't' && 'RLS']
              .filter(Boolean)
              .join(' · ')
          ),
        !cols.length && 'No eligible columns visible. Other sources may exist.',
        (cols.length > 100 || parsed.data.length > 100) && 'Inventory truncated at 100 columns.',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  const { first, second, start, end } = req;
  const visible = cols.slice(0, 100);
  const a = visible.find((c) => key(c) === first),
    b = visible.find((c) => key(c) === second);
  if (!a || (second && !b)) fail('Unknown activity column. Check the current PostgreSQL inventory.', 422);
  const rows = z
    .array(row)
    .length(1 + (Date.parse(end) - Date.parse(start)) / 86400000)
    .safeParse(await query(series(start, end, a, b)));
  if (!rows.success || rows.data.some(([date], i) => Date.parse(date) !== Date.parse(start) + i * 86400000))
    fail('Incomplete PostgreSQL report. Check dates and database coverage.', 422);
  const days = rows.data;
  const fields = (c: Column) =>
    key(c) +
    ' rows/distinct ' +
    c[7] +
    (c[4] !== '-' ? '/IDs with positive ' + c[4] : '') +
    (c[5] === 't' ? ' (RLS)' : '');
  const values = (c: Column, n: string, users: string, positive: string) =>
    n === '0' ? 'no rows' : [n, users, ...(c[4] !== '-' ? [positive] : [])].join('/');
  return {
    ...source,
    text: [
      header,
      'UTC session · stored dates and zone-less timestamps used as written. Distinct non-null IDs per day. No rows is not proof of zero activity. Coverage, identity equivalence and foreground use require verification.',
      ['Day', fields(a), b && fields(b), b && 'common IDs (equal ID text)'].filter(Boolean).join(' | '),
      ...days.map(([d, n, u, p, m, v, q, both]) =>
        [d, values(a, n, u, p), b && values(b, m, v, q), b && (n === '0' || m === '0' ? 'unknown' : both)]
          .filter(Boolean)
          .join(' | ')
      ),
    ].join('\n'),
  };
}
