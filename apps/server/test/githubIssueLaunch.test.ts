import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('GitHub updates precede dispatch, wait for approval, and block launches on failure', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-issue-'));
  const repo = join(home, 'repo');
  const data = join(home, '.rodeo');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: data,
    RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);

  const { createSessionHost } = await import('../src/index.js');
  const { RodeoDb } = await import('../src/db/database.js');
  const { meshSockets } = await import('../src/runtime/access.js');
  const { Integrations } = await import('../src/services/integrations.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const link = { id: 'github-I_42', reference: 'acme/web#42' };
  // Simulate a workspace from before explicit links. Only the exact old template should match.
  const instruction = 'Work on acme/web#42: Fix login\nhttps://github.com/acme/web/issues/42';
  const prior = new RodeoDb(repo);
  const now = new Date().toISOString();
  for (const id of ['legacy', 'mismatch']) {
    prior.upsertRun({
      id, projectId: prior.matchProjectForCwd(repo), sessionKind: 'solo', sessionId: 'solo-' + id,
      provider: 'claude', origin: 'quick_launch', originLabel: 'Rodeo · Solo', title: 'Fix login',
      instruction: id === 'legacy' ? instruction : instruction.replace('issues/42', 'issues/43'),
      status: 'idle', repoPath: repo, diffStat: '', outcomeSummary: '', createdAt: now, updatedAt: now,
    });
  }
  prior.db.exec('DROP INDEX idx_work_item_runs_run_id; DROP INDEX idx_run_ticket; ALTER TABLE work_item_runs DROP COLUMN ticket_json');
  prior.db.close();
  const events: string[] = [];
  let deny = false;
  t.mock.method(Integrations.prototype, 'workQueue', () => ({
    enabled: ['github'], errors: {},
    items: [
      { ...link, source: 'github', kind: 'issue', url: 'https://github.com/acme/web/issues/42' },
      { id: 'github-I_77', reference: 'acme/api#42', source: 'github', kind: 'issue' },
    ],
  }));
  t.mock.method(Integrations.prototype, 'githubIssueForLaunch', (id: string) => {
    assert.equal(id, link.id);
    return link;
  });
  t.mock.method(Integrations.prototype, 'startGithubIssue', async (item: typeof link) => {
    assert.deepEqual(item, link);
    await new Promise(resolve => setImmediate(resolve));
    events.push('github');
    if (deny) throw Object.assign(new Error('Label failed'), { statusCode: 502 });
  });
  t.mock.method(SessionOrchestrator.prototype, 'sendSoloTurn', async () => { events.push('solo'); });
  t.mock.method(PipelineOrchestrator.prototype, 'execute', async () => { events.push('pipeline'); });
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = async (url: string, payload: object, status = 200) => {
    const response = await host.app.inject({ method: 'POST', url, headers, payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  };
  const launch = '/api/runs/launch';
  const solo = { mode: 'solo', instruction, useWorktree: false };
  const linked = { ...solo, githubIssueId: link.id };
  const issueRuns = async () => {
    const { items } = await post('/api/integrations/refresh', {});
    assert.equal(items[1].issueRuns, undefined);
    assert.equal(items[0].reviewRuns, undefined);
    return items[0].issueRuns ?? [];
  };
  const unlinked = await post(launch, solo);
  assert.deepEqual(events.splice(0), ['solo']);
  const remote = t.mock.method(meshSockets, 'has', () => true);
  deny = true;
  assert.match((await post(launch, linked, 502)).message, /Label failed/);
  assert.deepEqual(events.splice(0), ['github']);
  assert.deepEqual((await issueRuns()).map(r => r.runId), ['legacy']);
  deny = false;
  const first = await post(launch, linked);
  remote.mock.restore();
  assert.deepEqual(events.splice(0), ['github', 'solo']);
  const second = await post(launch, { ...linked, instruction: 'A different task' });
  assert.deepEqual(events.splice(0), ['github', 'solo']);
  const expected = [second.run.id, first.run.id, 'legacy'];
  assert.deepEqual((await issueRuns()).map(r => r.runId), expected);
  const snapshot = (await host.app.inject({ url: '/api/snapshot', headers })).json();
  assert.deepEqual(snapshot.workQueue.items[0].issueRuns.map(r => r.runId), expected);
  assert.equal(first.run.ticket.url, 'https://github.com/acme/web/issues/42');
  assert.equal(unlinked.run.ticket, undefined);
  for (const id of expected) assert.equal(snapshot.runs.find(r => r.id === id).ticket.url, first.run.ticket.url);
  assert.ok(snapshot.runs.filter(run => expected.includes(run.id)).every(run => !run.prUrl));

  for (const action of ['execute', 'switch-to-solo', 'inbox', 'judge', 'synthesize']) {
    const { pipeline, run } = await post(launch, {
      ...linked, mode: 'pipeline', pipelinePattern: 'compare', contenders: ['codex', 'claude'],
    });
    assert.equal(pipeline.status, 'draft');
    assert.deepEqual(pipeline.githubIssue, link);
    assert.deepEqual(pipeline.ticket, first.run.ticket);
    assert.deepEqual(run.ticket, first.run.ticket);
    assert.deepEqual(events, []);
    const newest = (await issueRuns())[0];
    assert.equal(newest.sessionId, pipeline.id);
    assert.equal(newest.sessionKind, 'pipeline');
    assert.equal(newest.status, 'awaiting_approval');
    const url = action === 'inbox' ? '/api/inbox/' + pipeline.approvalInboxId + '/resolve'
      : '/api/pipelines/' + pipeline.id + '/' + action;
    const body = action === 'inbox' ? { action: 'approve_resume' } : { provider: 'codex', useWorktree: false };
    if (action === 'synthesize') {
      await post(url, { ...body, autoExecute: false });
      assert.deepEqual(events, []);
    }
    deny = true;
    await post(url, body, 502);
    assert.deepEqual(events.splice(0), ['github']);
    deny = false;
    const result = await post(url, body);
    expected.unshift(action === 'switch-to-solo' ? result.run.id : run.id);
    assert.deepEqual((await issueRuns()).map(r => r.runId), expected);
    assert.deepEqual(events.splice(0), ['github', action === 'switch-to-solo' ? 'solo' : 'pipeline']);
  }
  const reopened = new RodeoDb(repo);
  try {
    reopened.linkWorkItemRun(link.id, first.run.id);
    assert.deepEqual(reopened.workItemRuns().get(link.id)?.map(r => r.runId), expected.slice(0, -1));
    assert.equal(reopened.workItemForRun(unlinked.run.id), undefined);
  } finally {
    reopened.db.close();
  }
});
