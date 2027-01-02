import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Pipeline } from '@rodeo/protocol';
import { RunAlerts } from '../src/cloud/runAlerts.js';

test('only an opted-in, paired and connected host sends run events', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-alerts-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const device = '74a12826-1044-4c77-8379-946befc81f51';
  const session = 'solo-6f649847';
  const delivered: Record<string, unknown>[] = [];
  let connected = true;
  let current = device;
  let active = true;
  const alerts = () => new RunAlerts(home, {
    status: async () => ({ signedIn: true, account: { name: 'Private' }, device: { id: current, name: 'Secret' } }),
    accessToken: async () => ({ access_token: 'access' }),
  }, {
    status: () => ({ enabled: true, connected, peers: [] }),
  }, async (url, options) => {
    delivered.push({ ...(JSON.parse(String(options?.body))), url: String(url), redirect: options?.redirect });
    return Response.json({ active });
  });
  const sender = alerts();
  sender.settled({ id: session, status: 'completed' });
  assert.equal(await sender.enable('other'), false);
  connected = false;
  assert.equal(await sender.enable(device), false);
  connected = true;
  assert.equal(await sender.enable(device), true);
  const restarted = alerts();
  restarted.settled({ id: session, status: 'running' });
  restarted.settled({ id: session, status: 'idle' });
  restarted.settled({ id: session, status: 'ready', isInternalSubrun: true });
  current = 'changed';
  restarted.notify('approval', session);
  await setImmediate();
  assert.equal(delivered.length, 0);
  current = device;
  const solo = {
    id: session, provider: 'codex', status: 'ready', title: 'Private first prompt',
    summary: 'Private response', cwd: '/private/project', diffStat: 'Private diff',
  } as const;
  const stats = { elapsedSeconds: 134, changedFiles: 3, queuePaused: false };
  restarted.settled(solo, stats);
  restarted.settled({ ...solo, provider: 'acp-private', status: 'error' }, { ...stats, queuePaused: true });
  restarted.settled({ ...solo, provider: 'claude', status: 'awaiting_approval' }, stats);
  restarted.notify('approval', '/Users/private/worktree');
  restarted.settled({ ...solo, provider: 'agy', status: 'completed' }, { ...stats, changedFiles: 0 });
  await setImmediate();
  const common = { url: 'https://api.rdo.run/v1/push', redirect: 'error', action: 'event', device };
  assert.deepEqual(delivered, [
    { ...common, event: 'finished', session, agent: 'codex', elapsedSeconds: 134, changedFiles: 3 },
    { ...common, event: 'failed', session, agent: 'acp', elapsedSeconds: 134, queuePaused: true },
    { ...common, event: 'approval', session, agent: 'claude', elapsedSeconds: 134, review: 'plan' },
    { ...common, event: 'approval' },
    { ...common, event: 'finished', session, agent: 'agy', elapsedSeconds: 134, changedFiles: 0 },
  ]);
  active = false;
  restarted.settled({ id: session, status: 'completed' });
  await setImmediate();
  restarted.notify('approval', session);
  await setImmediate();
  assert.equal(delivered.length, 6, 'stop reporting once the last phone opts out');
});

test('one live activity follows concurrent sessions, survives queue handoff and ends silently', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-live-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const device = '74a12826-1044-4c77-8379-946befc81f51';
  const first = 'solo-aabbccdd', second = 'solo-fefefefe';
  const updates: Record<string, unknown>[] = [];
  const sender = new RunAlerts(home, {
    status: async () => ({ signedIn: true, account: { name: 'Private' }, device: { id: device, name: 'Secret' } }),
    accessToken: async () => ({ access_token: 'access' }),
  }, {
    status: () => ({ enabled: true, connected: true, peers: [] }),
  }, async (_, options) => {
    updates.push(JSON.parse(String(options?.body)));
    return Response.json({ active: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await setImmediate(); };
  await sender.enable(device);
  sender.running(first, 'codex');
  await advance(5000);
  assert.deepEqual(updates, [], 'regular alerts alone do not share running state');
  sender.running(first, null);
  await advance(1);
  await sender.enable(device, true);
  sender.running(first, 'codex');
  sender.running(first, null);
  sender.running('/private/project', 'codex');
  await advance(6000);
  assert.deepEqual(updates, [], 'skip quick or unaddressable runs');
  sender.running(first, 'codex');
  await advance(5000);
  const { batch, startedAt } = updates[0];
  assert.match(String(batch), /^[0-9a-f-]{36}$/);
  assert.equal(typeof startedAt, 'number');
  const common = { action: 'live', device, batch };
  const codex = { id: first, agent: 'codex', phase: 'start' };
  const acp = { id: second, agent: 'acp', phase: 'start' };
  assert.deepEqual(updates[0], { ...common, details: { pipelines: 0, items: [codex] }, count: 1, agent: 'codex', session: first, startedAt });
  sender.running(first, 'codex');
  sender.running(second, 'acp-private');
  await advance(1000);
  assert.deepEqual(updates[1], { ...common, details: { pipelines: 0, items: [codex, acp] }, count: 2, agent: 'codex', session: first, startedAt });
  sender.running(first, null);
  await advance(1000);
  assert.deepEqual(updates[2], { ...common, details: { pipelines: 0, items: [acp] }, count: 1, agent: 'acp', session: second, startedAt: updates[2].startedAt });
  await advance(180_000);
  assert.deepEqual(updates[3], updates[2], 'refresh the stale deadline during long runs');
  sender.running(second, null);
  await advance(1);
  assert.deepEqual(updates[4], { ...common, count: 0 });
  await advance(200_000);
  assert.equal(updates.length, 5);
});

test('pipeline tasks, approvals and bounded progress share one private activity', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-live-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const device = '74a12826-1044-4c77-8379-946befc81f51';
  const updates: any[] = [];
  const sender = new RunAlerts(home, {
    status: async () => ({ signedIn: true, account: { name: 'Private' }, device: { id: device, name: 'Secret' } }),
    accessToken: async () => ({ access_token: 'access' }),
  }, {
    status: () => ({ enabled: true, connected: true, peers: [] }),
  }, async (_, options) => {
    updates.push(JSON.parse(String(options?.body)));
    return Response.json({ active: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await setImmediate(); };
  await sender.enable(device, true);
  const id = 'pipe-abcdef01', solo = 'solo-abcdef01';
  const pipe = { id, title: 'Private title', status: 'running', pattern: 'compare', activeStageId: 'a',
    stages: [
      { id: 'a', kind: 'work', title: 'Private stage', status: 'running',
        tasks: [{ status: 'completed' }, { status: 'running' }, { status: 'failed' }] },
      { id: 'b', kind: 'judge', status: 'pending', tasks: [{ status: 'queued' }] },
    ],
  } as Pipeline;
  sender.pipeline(id, pipe);
  sender.running(solo, 'codex');
  const progress = (stepCount: number) => sender.progress({ targetId: solo, phase: 'tool_running', stepCount,
    headline: 'Bash: npm test /Private/Project' });
  progress(5);
  await advance(5000);
  const first = updates[0];
  assert.equal(first.count, 2);
  assert.equal(first.details.pipelines, 1);
  assert.deepEqual(first.details.items, [
    { id, phase: 'work', pipeline: { pattern: 'compare', stage: 1, stages: 2, done: 1, total: 3, workers: 1, failed: 1 } },
    { id: solo, phase: 'test', agent: 'codex', steps: 5 },
  ]);
  for (let step = 6; step <= 25; step++) {
    progress(step);
    await advance(1000);
  }
  assert.equal(updates.length, 2);
  assert.equal(updates[1].details.items[1].steps, 25);
  pipe.activeStageId = 'b';
  sender.pipeline(id, pipe);
  sender.pipeline('pipe-00000002', { ...pipe, id: 'pipe-00000002' });
  sender.running('solo-00112233', 'claude');
  sender.approval(solo, true);
  await advance(1000);
  const mixed = updates.at(-1);
  assert.equal(mixed.count, 4);
  assert.equal(mixed.details.items.length, 3);
  assert.equal(mixed.details.pipelines, 2);
  assert.equal(mixed.details.items[0].phase, 'approval');
  assert.equal(mixed.details.items[1].pipeline.stage, 2);
  sender.approval(solo, false);
  sender.running('solo-00112233', null);
  sender.pipeline('pipe-00000002', null);
  sender.pipeline(id, null);
  await advance(1000);
  assert.equal(updates.at(-1).details.items[0].phase, 'test');
  assert.equal(updates.at(-1).count, 1);
  sender.running(solo, null);
  await advance(1);
  assert.equal(updates.at(-1).count, 0);
  assert.ok(updates.every(entry => entry.batch === first.batch));
  assert.doesNotMatch(JSON.stringify(updates), /Private|Bash|npm/);
});

test('the last action stays visible between tool calls', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-steps-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const device = '74a12826-1044-4c77-8379-946befc81f51';
  const targetId = 'solo-aabbccdd';
  const items: any[] = [];
  const sender = new RunAlerts(home, {
    status: async () => ({ signedIn: true, account: { name: 'Private' }, device: { id: device, name: 'Secret' } }),
    accessToken: async () => ({ access_token: 'access' }),
  }, {
    status: () => ({ enabled: true, connected: true, peers: [] }),
  }, async (_, options) => {
    items.push(JSON.parse(String(options?.body)).details.items[0]);
    return Response.json({ active: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await setImmediate(); };
  await sender.enable(device, true);
  sender.running(targetId, 'claude');
  sender.progress({ targetId, phase: 'tool_running', headline: 'Bash: git diff', stepCount: 4 });
  sender.progress({ targetId, phase: 'waiting_api', headline: 'Reading the result', stepCount: 5 });
  await advance(5000);
  assert.deepEqual(items.at(-1), { id: targetId, agent: 'claude', phase: 'tool', steps: 5, operation: 'Checking changes' });
  sender.progress({ targetId, phase: 'thinking', headline: 'Reasoning', stepCount: 6 });
  await advance(20_000);
  assert.deepEqual(items.at(-1), { id: targetId, agent: 'claude', phase: 'think', steps: 6 });
});

test('mixed agents stay visible, count every session and use private task titles only after consent', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-names-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const device = '74a12826-1044-4c77-8379-946befc81f51';
  const sent: any[] = [];
  let consent = false;
  const sender = new RunAlerts(home, {
    status: async () => ({ signedIn: true, account: { name: 'Private' }, device: { id: device, name: 'Secret' } }),
    accessToken: async () => ({ access_token: 'access' }),
  }, {
    status: () => ({ enabled: true, connected: true, peers: [] }),
  }, async (_, options) => {
    const body = JSON.parse(String(options?.body));
    if (body.action === 'previews') return Response.json({ titles: consent });
    sent.push(body);
    return Response.json({ active: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await setImmediate(); };
  await sender.enable(device, true);
  const first = 'solo-00000000';
  for (const [i, provider] of (['codex', 'codex', 'codex', 'claude', 'claude', 'agy'] as const).entries()) {
    sender.running('solo-0000000' + i, provider, i === 0 ? 'Fix Google sign-in' : 'Private task ' + i);
  }
  sender.progress({ targetId: first, phase: 'tool_running', headline: 'Bash: xcodebuild test -project Private', stepCount: 18 });
  await advance(5000);
  const initial = sent[0].details;
  assert.deepEqual(initial.agents, { codex: 3, claude: 2, agy: 1 });
  assert.deepEqual(initial.items.map((i: any) => i.agent), ['codex', 'claude', 'agy']);
  assert.equal(initial.items[0].topic, 'Sign-in');
  assert.equal(initial.items[0].operation, 'Running iOS tests');
  assert.doesNotMatch(JSON.stringify(sent), /Private|Google|xcodebuild/);
  await sender.enable(device, true, true);
  await advance(1000);
  assert.doesNotMatch(JSON.stringify(sent), /Private|Google|xcodebuild/);
  consent = true;
  await sender.enable(device, true, true);
  await advance(1000);
  assert.equal(sent.at(-1).details.items[0].title, 'Fix Google sign-in');
  assert.equal(sent.at(-1).details.items[1].title, 'Private task 3');
  sender.pipeline('pipe-abcdef01', { id: 'pipe-abcdef01', title: 'Check new dashboard', pattern: 'compare',
    status: 'running', activeStageId: 'one', stages: [{ id: 'one', kind: 'work', tasks: [] }] } as unknown as Pipeline);
  sender.approval('solo-00000005', true);
  await advance(1000);
  const mixed = sent.at(-1);
  assert.equal(mixed.count, 7);
  assert.equal(mixed.details.items[0].agent, 'agy');
  assert.equal(mixed.details.items[0].phase, 'approval');
  assert.equal(mixed.details.items[1].title, 'Check new dashboard');
  sender.settled({ id: first, provider: 'codex', status: 'completed' });
  sender.running(first, null);
  await advance(1);
  assert.equal(sent.at(-1).title, 'Fix Google sign-in');
  consent = false;
  await advance(1000);
  assert.doesNotMatch(JSON.stringify(sent.at(-1)), /Private|dashboard|Google/);
});

test('preview labels reject secrets, paths, opaque IDs, and raw commands', async () => {
  const { runOperation, runTopic, shortTitle } = await import('../src/cloud/runLabels.js');
  for (const title of ['  ', 'solo-abcdefff', '-----BEGIN PRIVATE KEY-----', 'api_key=bad', 'Check /private/repo',
    'alice@example.org', 'curl https://example.com', 'Open `code`', 'AuthKey_ABCDEFGHIJ.p8', 'a'.repeat(50)]) {
    assert.equal(shortTitle(title), undefined);
  }
  assert.equal(shortTitle('Fix search\nsecret prompt'), 'Fix search');
  assert.equal(shortTitle('Artistic Horse and Cow 404/403 Pages'), 'Artistic Horse and Cow 404\u2215403 Pages');
  assert.equal(shortTitle('Evaluate /about page'), 'Evaluate \u2215about page');
  for (const title of ['Check src/private/repo', 'Read ~/notes', 'Open config/app.json', 'Use password/hunter2']) {
    assert.equal(shortTitle(title), undefined);
  }
  assert.equal(runTopic('Please fix the Dynamic Island and run tests'), 'Live Activities');
  assert.equal(runTopic('Go [CLI Tooling Rule: tests]'), undefined);
  assert.equal(runOperation('Bash: git diff --private'), 'Checking changes');
});
