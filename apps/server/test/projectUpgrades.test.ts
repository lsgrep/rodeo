import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ProjectContext } from '../src/services/upgradeContext.js';
import type { SessionOrchestrator } from '../src/orchestrator/sessionOrchestrator.js';
import { upgradeScope, readEvidence } from '../src/services/upgradeContext.js';
import { previousWeek, productReport } from '../src/services/productReport.js';

test('multi-project upgrade uses separate repository evidence, enforces scope, applies and restores as one version', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-projects-'));
  process.env.HOME = root;
  process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, root);
  const { planWithEvidence } = await import('../src/services/upgradePlanner.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const { RoutineEngine } = await import('../src/services/routineEngine.js');
  const db = new RodeoDb(root);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const template = db.listProjects()[0];
  for (const id of ['alpha', 'beta', 'gamma']) {
    const repo = join(root, id);
    mkdirSync(repo);
    execFileSync('git', ['init', '--quiet'], { cwd: repo });
    writeFileSync(join(repo, 'AGENTS.md'), 'Project notes ' + id + '\nAPI_KEY=do-not-include');
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({ scripts: { ['report:' + id]: 'echo weekly-' + id } })
    );
    writeFileSync(join(repo, 'report.ts'), 'const metric="' + id + '"');
    writeFileSync(join(repo, '.env'), 'SECRET=do-not-include');
    symlinkSync(join(repo, '.env'), join(repo, 'README.md'));
    writeFileSync(join(repo, 'unranked.ts'), 'const extraEvidence=true');
    execFileSync('git', ['add', '--', 'report.ts', 'unranked.ts'], { cwd: repo });
    db.versions.commit('seed ' + id, () =>
      db.upsertProject({
        ...template,
        id,
        name: id.toUpperCase(),
        dataSources: [
          id === 'alpha' ? 'Subscriptions' : id === 'beta' ? 'Delivery analytics' : 'Other',
        ],
        repos: [repo],
        primaryRepo: repo,
      })
    );
  }
  const v = db.versions.current();
  const config = db.versions.read();
  const prompt =
    'Add a weekly status report for Alpha and run the existing Beta reporting script as a manual routine.';
  assert.deepEqual([...upgradeScope(config, [], ['alpha', 'beta']).required].sort(), [
    'alpha',
    'beta',
  ]);
  let contexts: ProjectContext[] = [];
  let raw: unknown;
  let match: unknown;
  let directory: string[] = [];
  let editableInput: string[] = [];
  let matches = 0;
  let plans = 0;
  registerUpgradeRoutes(
    app,
    db,
    () => {},
    async (_, entries, projects, _required, _progress, _publish, workspace) => {
      directory = workspace?.directory.map((p) => p.id) ?? [];
      editableInput = entries.map((e) => e.kind + ':' + e.id);
      plans++;
      contexts = projects;
      assert(!entries.some((e) => e.id === 'gamma'));
      return raw;
    },
    async (input) => {
      matches++;
      assert(input.includes('Subscriptions'));
      assert(input.includes('Delivery analytics'));
      assert(!input.includes('do-not-include'));
      assert(!input.includes('Project notes'));
      assert(!input.includes(root));
      return match;
    }
  );
  const post = async (path: string, payload: object, status = 200) => {
    const res = await app.inject({ method: 'POST', url: '/api/upgrades/' + path, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  };
  const data = { prompt, projectIds: ['alpha', 'beta'], baseVersion: v };
  const report = {
    projectId: 'alpha',
    title: 'Status',
    reportSources: ['supabase', 'ga4', 'searchConsole', 'chatSessions'],
    reportPeriod: 'last7Days',
  };
  const command = { projectId: 'beta', title: 'Status', checkCommand: 'npm run report:beta' };
  raw = { addRoutines: [report] };
  assert.match((await post('preview', data, 422)).message, /omitted BETA/);
  assert.equal(contexts.length, 2);
  assert(!JSON.stringify(contexts).includes('do-not-include'));
  const repo = contexts.find((c) => c.projectId === 'alpha')!.repos[0];
  assert.match(repo.files['AGENTS.md'], /notes alpha/);
  assert(repo.commands.includes('npm run report:alpha'));
  await assert.rejects(
    readEvidence(contexts, [{ projectId: 'beta', root: repo.root, file: 'report.ts' }])
  );
  await assert.rejects(
    readEvidence(contexts, [{ projectId: 'alpha', root: repo.root, file: '../.env' }])
  );
  raw = { addRoutines: [report, { ...command, checkCommand: 'npm run report:alpha' }] };
  await post('preview', data, 422);
  raw = { addRoutines: [report, { ...command, projectId: 'gamma' }] };
  await post('preview', data, 422);
  raw = { addRoutines: [report, command, report] };
  await post('preview', data, 422);
  const projects = [
    { projectId: 'alpha', status: 'changed', summary: 'Product report' },
    { projectId: 'beta', status: 'changed', summary: 'Use local report' },
  ];
  raw = { projects, addRoutines: [report, command] };
  assert.equal(matches, 0, 'explicit filters bypass inference');
  const automatic = { baseVersion: v, prompt: 'Check subscriptions and delivery analytics.' };
  const count = plans;
  match = { clarification: 'Which product should I check?' };
  assert.match((await post('preview', automatic, 422)).message, /Which product/);
  match = { matches: [{ key: 'project:nonexistent', reason: 'unknown' }] };
  await post('preview', automatic, 422);
  match = { matches: [] };
  await post('preview', automatic, 422);
  assert.equal(plans, count, 'ambiguous or invalid matches never trigger full planning');
  match = { matches: [{ key: 'project:alpha', reason: 'Subscriptions' }] };
  await post('preview', automatic, 422); // A proposal for Beta is outside the inferred scope.
  assert.deepEqual(
    contexts.map((p) => p.projectId),
    ['alpha']
  );
  match = {
    matches: [
      { key: 'project:alpha', reason: 'Subscriptions' },
      { key: 'project:beta', reason: 'Delivery analytics' },
    ],
  };
  const inferred = await post('preview', automatic);
  assert.deepEqual(inferred.projects.map((p: { matchReason: string }) => p.matchReason).sort(), [
    'Delivery analytics',
    'Subscriptions',
  ]);
  assert.equal(inferred.changes.length, 2);
  assert.equal(db.versions.current(), v);
  const streamed = await app.inject({
    method: 'POST',
    url: '/api/upgrades/preview',
    headers: { accept: 'application/x-ndjson' },
    payload: data,
  });
  assert.match(String(streamed.headers['content-type']), /application\/x-ndjson/);
  const frames = streamed.body
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(frames[0].type, 'activity');
  assert(frames.some((f) => f.event?.detail?.includes('report.ts')));
  assert(!streamed.body.includes('Project notes'));
  assert(!streamed.body.includes('do-not-include'));
  assert.equal(frames.at(-1).type, 'preview');
  assert.equal(frames.at(-1).preview.changes.length, 2);
  assert.equal(db.versions.current(), v);
  const stalePreview = await app.inject({
    method: 'POST',
    url: '/api/upgrades/preview',
    headers: { accept: 'application/x-ndjson' },
    payload: { ...data, baseVersion: v - 1 },
  });
  assert.equal(JSON.parse(stalePreview.body).type, 'error');
  const draft = await post('preview', data);
  assert.equal(draft.projects.length, 2);
  assert.equal(draft.changes.length, 2);
  assert(draft.notices[0].includes('pgService'));
  assert(!JSON.stringify(draft).includes('Project notes'));
  assert.equal(db.versions.current(), v);
  let round = 0;
  const final = await planWithEvidence(prompt, [], contexts, ['alpha', 'beta'], async (input) => {
    if (++round === 1)
      return {
        readFiles: [
          { projectId: 'alpha', root: repo.root, file: '../.env' },
          { projectId: 'alpha', root: repo.root, file: './unranked.ts' },
          { projectId: 'alpha', root: repo.root, file: 'missing.ts' },
          { projectId: 'beta', root: repo.root, file: 'report.ts' },
        ],
      };
    if (round === 2) {
      assert(!repo.candidates.includes('unranked.ts'));
      assert(input.includes('extraEvidence=true'));
      assert(input.includes('1, 3, 4 (1-based) unavailable'));
      assert(!input.includes('do-not-include'));
      return raw;
    }
    if (round === 3) return { issues: ['Missing a condition on Beta'] };
    if (round === 4) {
      assert(input.includes('Missing a condition on Beta'));
      return raw;
    }
    return { issues: [] };
  });
  assert.deepEqual(final, raw);
  assert.equal(round, 5);
  await assert.rejects(
    planWithEvidence(prompt, [], contexts, ['alpha', 'beta'], async (input) =>
      input.startsWith('Review a proposed') ? { issues: ['Missing weekly totals'] } : raw
    ),
    /Missing weekly totals/
  );
  assert.equal(db.versions.current(), v);
  assert.equal((await post('apply', { token: draft.token })).version, v + 1);
  const created = db.measuredRoutines().filter((c) => c.title === 'Status');
  assert.equal(created.length, 2);
  const saved = created.find((c) => c.projectId === 'alpha')!;
  assert.equal(saved.reportPeriod, 'last7Days');
  assert.deepEqual(saved.reportSources, report.reportSources);
  assert.equal(saved.triggerKind, 'manual');
  assert.equal(saved.onFail, 'save', 'a routine you run by hand only keeps its result');
  const engine = new RoutineEngine(db, {} as SessionOrchestrator, () => {});
  const beta = created.find((c) => c.projectId === 'beta')!;
  await engine.measure(beta.id);
  assert.match(db.listReadings(beta.id)[0].summary, /weekly-beta/);
  assert.equal(engine.runAll('alpha', 'metrics'), 1);
  await engine.measure(saved.id);
  assert.equal(db.listReadings(saved.id)[0].status, 'warn');
  assert.equal(db.versions.current(), v + 1);
  const rollback = await post('preview', { baseVersion: v + 1, restoreVersion: v });
  await post('apply', { token: rollback.token });
  assert(!db.listRoutines().some((c) => c.title === 'Status'));
  const restore = await post('preview', { baseVersion: v + 2, restoreVersion: v + 1 });
  await post('apply', { token: restore.token });
  assert.equal(db.getRoutine(beta.id)?.checkCommand, command.checkCommand);
  assert.equal(db.listReadings(beta.id).length, 1);
  // A mention pins the template. A destination named in prose still gets its own evidence.
  const templateKey = 'routine:' + saved.id;
  const copy = {
    baseVersion: db.versions.current(),
    prompt: "@[Routine · Status] let's do the same for Beta",
    mentions: [{ kind: 'routine', id: saved.id }],
  };
  const destination = { ...report, title: 'Beta report', projectId: 'beta' };
  const duplicate = {
    projects: [
      { projectId: 'alpha', status: 'unchanged', summary: 'Template' },
      { projectId: 'beta', status: 'changed', summary: 'New routine' },
    ],
    addRoutines: [destination],
  };
  match = {
    matches: [
      { key: 'project:alpha', reason: 'Owner' },
      { key: 'project:beta', reason: 'Destination' },
    ],
    referenceOnly: [templateKey],
  };
  raw = duplicate;
  const copied = await post('preview', copy);
  assert.deepEqual(contexts.map((p) => p.projectId).sort(), ['alpha', 'beta']);
  assert(directory.includes('gamma'));
  assert(!editableInput.includes('project:alpha'));
  assert(editableInput.includes('project:beta'));
  assert(editableInput.includes(templateKey));
  assert.equal(copied.changes.length, 1);
  assert.equal(
    copied.projects.find((p: { projectId: string }) => p.projectId === 'alpha').targets.length,
    0
  );
  assert.equal(
    copied.projects.find((p: { projectId: string }) => p.projectId === 'beta').targets.length,
    1
  );
  raw = {
    ...duplicate,
    edits: [{ kind: 'routine', id: saved.id, patch: { title: 'Unrequested rename' } }],
  };
  assert.match((await post('preview', copy, 422)).message, /out-of-scope/);
  raw = duplicate;
  const beforeManual = matches;
  await post('preview', { ...copy, projectIds: ['alpha'] }, 422);
  assert.equal(matches, beforeManual);
  match = { matches: [], referenceOnly: ['routine:unknown'] };
  await post('preview', copy, 422);
  assert.equal(db.versions.current(), copy.baseVersion);
  match = { matches: [] };
  const beforeView = db.versions.current();
  const metrics = () => db.getRoutine(saved.id)!;
  const snapshot = db.listReadings(saved.id)[0].report;
  assert(snapshot?.notices.length);
  const graph = {
    baseVersion: beforeView,
    prompt: 'show a daily graph',
    mentions: [{ kind: 'routine', id: saved.id }],
  };
  raw = { edits: [{ kind: 'routine', id: saved.id, patch: { reportView: 'pie' } }] };
  await post('preview', graph, 422);
  raw = { edits: [{ kind: 'routine', id: beta.id, patch: { reportView: 'bar' } }] };
  await post('preview', { ...graph, mentions: [{ kind: 'routine', id: beta.id }] }, 422);
  raw = { edits: [{ kind: 'routine', id: saved.id, patch: { checkCommand: 'npm run report:alpha' } }] };
  await post('preview', graph, 422);
  raw = { edits: [{ kind: 'routine', id: saved.id, patch: { reportView: 'bar' } }] };
  const graphPreview = await post('preview', graph);
  assert.equal(graphPreview.changes[0].fields[0].name, 'reportView');
  await post('apply', { token: graphPreview.token });
  assert.equal(metrics().reportView, 'bar');
  assert.deepEqual(metrics().reportSources, report.reportSources);
  const undo = await post('preview', { baseVersion: beforeView + 1, restoreVersion: beforeView });
  await post('apply', { token: undo.token });
  assert.equal(metrics().reportView, undefined);
  assert.deepEqual(db.listReadings(saved.id)[0].report, snapshot);

  // The same request can set a schedule and what a failure leads to.
  const plan = (values: object) => ({
    projects: [{ projectId: 'beta', status: 'changed', summary: 'New routines' }],
    addRoutines: [
      { projectId: 'beta', title: 'Weekly numbers', reportSources: ['ga4'], cronExpr: '0 9 * * 1' },
      { ...command, title: 'Nightly report', cronExpr: '0 2 * * *', onFail: 'agent', provider: 'codex', promptTemplate: 'Fix the report.', ...values },
    ],
  });
  const schedule = () => ({ baseVersion: db.versions.current(), prompt: 'Report every week and fix failures', projectIds: ['beta'] });
  for (const values of [{ cronExpr: 'weekly' }, { onFail: 'inbox' }, { reportSources: ['ga4'] }, { title: 'weekly NUMBERS' }]) {
    raw = plan(values);
    await post('preview', schedule(), 422);
  }
  raw = plan({});
  const planned = await post('preview', schedule());
  assert.match(planned.notices[0], /Weekly numbers · beta · 0 9 \* \* 1 · /);
  await post('apply', { token: planned.token });
  const find = (title: string) => db.listRoutines().find((r) => r.title === title)!;
  const [numbers, nightly] = [find('Weekly numbers'), find('Nightly report')];
  assert.deepEqual([numbers.shape, numbers.triggerKind, numbers.onFail], ['metrics', 'schedule', 'inbox']);
  assert.deepEqual([nightly.shape, nightly.cronExpr, nightly.onFail, nightly.provider], ['command', '0 2 * * *', 'agent', 'codex']);
  assert.equal(nightly.promptTemplate, 'Fix the report.');
  assert.equal(nightly.gateMode, 'worktree_inbox');
  db.upsertRoutine({ ...nightly, dedupeCursor: 'known' });
  const only = { ...schedule(), projectIds: undefined, mentions: [{ kind: 'routine', id: nightly.id }] };
  raw = { edits: [{ kind: 'routine', id: nightly.id, patch: { onFail: 'inbox', promptTemplate: 'Look first.' } }] };
  await post('preview', only, 422); // No agent would read it.
  raw = { edits: [{ kind: 'routine', id: nightly.id, patch: { onFail: 'inbox' } }] };
  const quieter = await post('preview', only);
  await post('apply', { token: quieter.token });
  assert.equal(db.getRoutine(nightly.id)?.onFail, 'inbox');
  assert.equal(db.getRoutine(nightly.id)?.dedupeCursor, undefined);
});

test('reports isolate unavailable providers and use the last full Monday–Sunday period', async () => {
  const now = new Date(2026, 0, 5, 12);
  assert.deepEqual(previousWeek(now), { startDate: '2025-12-29', endDate: '2026-01-04' });
  const report = await productReport(
    ['supabase', 'ga4', 'searchConsole'],
    { pgService: 'test', ga4Property: '1', searchSite: 'sc-domain:test' },
    now,
    {
      supabase: async () => ({ totals: { accounts: 123, signups: 0 } }),
      googleToken: async () => 'mock',
      googleReport: async (source) => {
        if (source === 'ga4') return { totals: { sessions: 24 } };
        throw Error('private error');
      },
    }
  );
  assert.match(report.summary, /0 signups · 24 GA4 sessions · Search Console unavailable/);
  assert.equal(report.status, 'warn');
});
