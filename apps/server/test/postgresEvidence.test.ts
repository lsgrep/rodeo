import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { hasPostgres, postgresRequest, postgresEvidence } from '../src/services/postgresEvidence.js';
import { investigationTools, projectReportRead } from '../src/services/investigationReports.js';
import { reportSettings } from '../src/services/productReport.js';
import { allowedRead } from '../src/services/actionEvidence.js';

function repo(t: TestContext, stop?: () => void) {
  const primaryRepo = mkdtempSync(join(tmpdir(), 'rodeo-report-'));
  t.after(() => {
    stop?.();
    rmSync(primaryRepo, { force: true, recursive: true });
  });
  execFileSync('git', ['init', '-q', primaryRepo]);
  writeFileSync(join(primaryRepo, '.gitignore'), '.env\n.env.local\n');
  return { primaryRepo };
}
test('Only project-local ignored files and valid connection settings enable activity reads', async (t) => {
  const config = repo(t);
  const file = join(config.primaryRepo, '.env');
  assert.equal(await hasPostgres(config), false);
  writeFileSync(file, 'DATABASE_URL=postgresql://agent:secret-value@localhost:5432/app');
  assert.equal(await hasPostgres(config), true);
  assert.equal(await hasPostgres({ ...config, postgres: false }), false);
  const tools = await investigationTools(config);
  assert.equal(tools.postgres, true);
  assert.ok(!JSON.stringify(tools).includes('secret-value'));
  symlinkSync(file, join(config.primaryRepo, '.env.local'));
  assert.equal(await hasPostgres(config), false);
  rmSync(join(config.primaryRepo, '.env.local'));
  const second = repo(t);
  symlinkSync(file, join(second.primaryRepo, '.env'));
  assert.equal(await hasPostgres(second), false);
  for (const value of [
    'postgresql://role:pass@host/db?options=unsafe',
    'file:///tmp/foo',
    'postgresql://role:pass@remote/db?sslmode=disable',
    'postgresql://role:pass@host/host%3Dother',
  ]) {
    writeFileSync(join(config.primaryRepo, '.env.local'), 'DATABASE_URL=' + value);
    assert.equal(await hasPostgres(config), false);
  }
  rmSync(join(config.primaryRepo, '.env.local'));
  execFileSync('git', ['add', '-f', '.env'], { cwd: config.primaryRepo });
  assert.equal(await hasPostgres(config), false);
});
test('Invalid overrides and explicit opt-outs prevent repository database fallback', async (t) => {
  const project = { ...repo(t), name: 'test' };
  const old = process.env.RODEO_DATA_DIR;
  process.env.RODEO_DATA_DIR = project.primaryRepo;
  t.after(() => {
    if (old === undefined) delete process.env.RODEO_DATA_DIR;
    else process.env.RODEO_DATA_DIR = old;
  });
  writeFileSync(
    join(project.primaryRepo, '.env'),
    'DATABASE_URL=postgresql://fixture:password@localhost/test'
  );
  const enabled = () => hasPostgres(reportSettings('test', project));
  assert.equal(await enabled(), true);
  const file = join(project.primaryRepo, 'reporting.json');
  for (const invalid of [
    '{',
    '[]',
    '{"test":{"postgres":false}}',
    '{"test":{"pgService":"invalid service"}}',
  ]) {
    writeFileSync(file, invalid);
    assert.equal(await enabled(), false);
  }
  writeFileSync(file, '{"elsewhere":{"postgres":false}}');
  assert.equal(await enabled(), true);
});
test('PostgreSQL accepts inventory or two literal activity targets at most', () => {
  const window = '2025-01-01 2025-01-28 ';
  const tools = { analytics: false, accounts: false, search: false, attribution: false };
  assert.equal(allowedRead(tools, { action: 'postgres', argument: 'inventory' }), false);
  assert.equal(
    allowedRead({ ...tools, postgres: true }, { action: 'postgres', argument: window + 'events.created_at' }),
    true
  );
  for (const arg of [
    'SELECT 1',
    'inventory;',
    '9999-01-01 9999-01-02 t.day',
    '2025-02-01 2025-01-01 t.day',
    '2025-01-01 2025-01-29 t.day',
    window + 'public.e.d',
    window + 'a.d b.d c.d',
    window + 'a.d a.d',
    window + 'events.created_at;DROP',
    window + 'a.day\n',
  ]) {
    assert.equal(postgresRequest(arg), undefined, arg);
  }
});
function installed(cmd: string) {
  try {
    execFileSync(cmd, ['--version']);
    return true;
  } catch {
    return false;
  }
}
test(
  'isolated PostgreSQL returns UTC aggregates and overlap without identifiers or messages',
  {
    skip: process.getuid?.() === 0 || !['pg_ctl', 'psql', 'initdb'].every(installed),
  },
  async (t) => {
    let requireStop = false;
    const config = repo(t, () => {
      if (requireStop) execFileSync('pg_ctl', ['-D', dir, '-m', 'immediate', '-w', 'stop'], { cwd });
    });
    const cwd = config.primaryRepo,
      dir = join(cwd, 'db');
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = String(address.port);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    execFileSync('initdb', ['-D', dir, '-U', 'fixture', '-A', 'trust', '--no-locale', '--encoding=UTF8'], {
      cwd,
    });
    execFileSync(
      'pg_ctl',
      ['-D', dir, '-l', join(cwd, 'log'), '-o', '-h 127.0.0.1 -p ' + port + ' -k ' + cwd, '-w', 'start'],
      { cwd }
    );
    requireStop = true;
    execFileSync(
      'psql',
      [
        '-X',
        '-h',
        '127.0.0.1',
        '-p',
        port,
        '-U',
        'fixture',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `
 CREATE TABLE usage_ledger(user_id text, usage_date date, completion_count int);
 CREATE TABLE actions(user_id text, occurred_at timestamptz, message text);
 CREATE TABLE readers(id bigint PRIMARY KEY);
 CREATE TABLE downloads(reader bigint REFERENCES readers(id), occurred date, access_token_id bigint);
 INSERT INTO readers VALUES (43);
 INSERT INTO downloads VALUES (43,'2025-01-01',24),(43,'2025-01-01',25);
 CREATE TABLE "GameRounds" ("playerId" bigint, "startedAt" timestamptz, "moveCount" integer);
 INSERT INTO "GameRounds" VALUES (43,'2025-01-01 00:00+00',1),(43,'2025-01-01 00:00+00',0),(44,'2025-01-01 00:00+00',0);
 CREATE TABLE visits(member_id bigint, visitor_id text, occurred date);
 INSERT INTO visits VALUES (43,'visitor-value','2025-01-01'),(43,'second-value','2025-01-01');
 CREATE VIEW private_view AS SELECT * FROM actions;
 CREATE TABLE api_tokens(user_id text, created_at timestamp);
 CREATE TABLE activity(user_id text,created_at date,surface text);
 INSERT INTO activity VALUES ('one','2025-01-01','message'),('two','2025-01-01','background');
 INSERT INTO usage_ledger VALUES ('private-id','2025-01-01',1),('private-id','2025-01-01',2),('other-id','2025-01-01',0),(NULL,'2025-01-01',1);
 INSERT INTO actions VALUES ('private-id','2025-01-02 01:00+02','private-content'),('third-id','2025-01-01 19:00+00','x'),('third-id','2025-01-03 00:00+00','x');
 `,
      ],
      { cwd }
    );
    writeFileSync(
      join(cwd, '.env.local'),
      'DATABASE_URL=postgresql://fixture:secret-value@127.0.0.1:' + port + '/postgres'
    );
    const inventory = await projectReportRead(config, 'postgres', 'inventory');
    assert.match(inventory.text, /actions.occurred_at/);
    assert.match(inventory.text, /usage_ledger.usage_date/);
    assert.doesNotMatch(inventory.text, /private_view|api_tokens|private-id|secret-value|message/);
    assert.match(inventory.text, /downloads.occurred:reader/);
    assert.doesNotMatch(inventory.text, /access_token_id/);
    assert.match(inventory.text, /GameRounds.startedAt:playerId.*moveCount/);
    assert.match(inventory.text, /visits.occurred:member_id/);
    const compare = await projectReportRead(
      config,
      'postgres',
      '2025-01-01 2025-01-01 GameRounds.startedAt:playerId visits.occurred:member_id'
    );
    assert.match(compare.text, /2025-01-01 [|] 3\/2\/1 [|] 2\/1 [|] 1/);
    const visitors = await postgresEvidence(config, '2025-01-01 2025-01-01 visits.occurred:visitor_id');
    assert.match(visitors.text, /2025-01-01 [|] 2\/2/);
    assert.doesNotMatch(visitors.text, /visitor-value|second-value/);
    for (const query of ['visits.occurred', 'visits.occurred:playerId', 'actions.occurred_at:message'])
      await assert.rejects(
        postgresEvidence(config, '2025-01-01 2025-01-01 ' + query),
        /Unknown activity column/
      );
    const oldServiceFile = process.env.PGSERVICEFILE;
    try {
      process.env.PGSERVICEFILE = join(cwd, 'services.conf');
      writeFileSync(
        process.env.PGSERVICEFILE,
        '[fixture]\nhost=127.0.0.1\nport=' + port + '\nuser=fixture\ndbname=postgres\n'
      );
      const service = await postgresEvidence({ pgService: 'fixture' }, 'inventory');
      assert.match(service.text, /usage_ledger.usage_date/);
    } finally {
      if (oldServiceFile === undefined) delete process.env.PGSERVICEFILE;
      else process.env.PGSERVICEFILE = oldServiceFile;
    }
    const restricted = {
      ...config,
      postgresBreakdowns: [{ table: 'activity', column: 'surface', values: ['message'] }],
    };
    assert.match(
      (await postgresEvidence(restricted, 'inventory')).text,
      /activity.created_at@surface=message/
    );
    assert.match(
      (await postgresEvidence(restricted, '2025-01-01 2025-01-02 activity.created_at@surface=message')).text,
      /2025-01-01 \| 1\/1/
    );
    await assert.rejects(
      postgresEvidence(restricted, '2025-01-01 2025-01-02 activity.created_at@surface=other'),
      /Unknown activity column/
    );
    const range = '2025-01-01 2025-01-02 ';
    const scoped = { ...config, postgresSurfaces: ['message'] };
    assert.match((await postgresEvidence(scoped, 'inventory')).text, /activity.created_at@message/);
    assert.match(
      (await postgresEvidence(scoped, range + 'activity.created_at@message')).text,
      /2025-01-01 \| 1\/1/
    );
    await assert.rejects(
      postgresEvidence(scoped, range + 'activity.created_at@background'),
      /Unknown activity column/
    );
    const result = await postgresEvidence(config, range + 'usage_ledger.usage_date actions.occurred_at');
    assert.match(result.text, /2025-01-01 \| 4\/2\/1 \| 2\/2 \| 1/);
    assert.match(result.text, /2025-01-02 \| no rows \| no rows \| unknown/);
    assert.doesNotMatch(JSON.stringify(result), /private-id|private-content|secret-value|127.0.0.1/);
    const single = await postgresEvidence(config, range + 'actions.occurred_at');
    assert.match(single.text, /2025-01-01 \| 2\/2/);
    await assert.rejects(postgresEvidence(config, range + 'actions.message'), /Unknown activity column/);
    execFileSync('pg_ctl', ['-D', dir, '-m', 'immediate', '-w', 'stop'], { cwd });
    requireStop = false;
    await assert.rejects(
      postgresEvidence(config, 'inventory'),
      (e) =>
        e instanceof Error &&
        /PostgreSQL read unavailable/.test(e.message) &&
        !/127.0.0.1|secret-value/.test(e.message)
    );
  }
);
test('Application reporting uses a fixed SSH command and hides connection diagnostics', async (t) => {
  const { primaryRepo } = repo(t);
  const postgresApp = {
    host: 'report@app.test',
    container: 'service',
    python: '/app/env/bin/python',
    dbHost: 'private-db',
  };
  const config = { primaryRepo, postgresApp };
  assert.equal(await hasPostgres(config), true);
  assert.equal(await hasPostgres({ ...config, postgres: false }), false);
  for (const bad of [
    { host: '-oProxyCommand=bad' },
    { container: 'app; false' },
    { python: 'python -c bad' },
    { dbHost: 'bad\nhost' },
  ]) {
    assert.equal(await hasPostgres({ postgresApp: { ...postgresApp, ...bad } }), false);
  }
  const old = process.env.PATH;
  process.env.PATH = primaryRepo;
  t.after(() => {
    process.env.PATH = old;
  });
  const mock = join(primaryRepo, 'ssh');
  writeFileSync(
    mock,
    `#!/bin/sh
case "$*" in
  *StrictHostKeyChecking=yes*'report@app.test docker exec -i service /app/env/bin/python -IB -') ;;
  *) exit 1 ;;
esac
script=$(/bin/cat)
case "$script" in
  *verify-full*default_transaction_read_only=on*transaction_read_only*pg_attribute*db.rollback*) ;;
  *) exit 1 ;;
esac
echo 'events|created_at|date|text|-|f|-|user_id'
`,
    { mode: 0o700 }
  );
  const inventory = await postgresEvidence(config, 'inventory');
  assert.match(inventory.text, /events.created_at/);
  assert.doesNotMatch(inventory.text, /app.test|private-db/);
  writeFileSync(mock, '#!/bin/sh\necho sensitive-diagnostic >&2\nexit 41\n');
  await assert.rejects(
    postgresEvidence(config, 'inventory'),
    (error: Error) => /TLS settings/.test(error.message) && !error.message.includes('sensitive-diagnostic')
  );
});

test('Automatic database discovery stays inside the project and fails closed on conflicting fallbacks', async (t) => {
  const web = repo(t),
    first = repo(t),
    second = repo(t);
  const configure = (path: string, db: string) =>
    writeFileSync(join(path, '.env.local'), 'DATABASE_URL=postgresql://fixture:fake@localhost/' + db);
  configure(first.primaryRepo, 'one');
  configure(second.primaryRepo, 'two');
  const enabled = (repos: string[]) =>
    hasPostgres(reportSettings('sample', { name: 'Sample', ...web, repos }));
  assert.equal(await enabled([web.primaryRepo]), false);
  assert.equal(await enabled([web.primaryRepo, first.primaryRepo]), true);
  assert.equal(await enabled([first.primaryRepo, second.primaryRepo]), false);
  configure(web.primaryRepo, 'main');
  assert.equal(await enabled([first.primaryRepo, second.primaryRepo]), true);
  writeFileSync(join(web.primaryRepo, '.env.local'), 'DATABASE_URL=bad');
  assert.equal(await enabled([first.primaryRepo]), false);
  assert.equal(await hasPostgres({ ...web, repos: [first.primaryRepo], postgres: false }), false);
});
