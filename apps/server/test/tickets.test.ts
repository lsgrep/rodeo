import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { WorkItem } from '@rodeo/protocol';
import { manualTicket } from '../src/services/tickets.js';

test('manual links validate URLs, recognize issue references and keep other trackers accessible', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', '//example.com/1', 'https://user:pass@site.test',
    'https://a.test/this path', 'https://', 'https://x.test/' + 'x'.repeat(2048), null, 42]) {
    assert.throws(() => manualTicket(url, []), { statusCode: 400 });
  }
  assert.equal(manualTicket('https://github.com/acme/web/issues/7#issuecomment-1', []).reference, 'acme/web#7');
  assert.equal(manualTicket('https://tracker.test/browse/ABC-12', []).reference, 'ABC-12');
  assert.equal(manualTicket('https://github.com.example.org/acme/web/issues/7', []).source, 'external');
  const other = manualTicket('https://tracker.test/task?id=19', []);
  assert.equal(other.url, 'https://tracker.test/task?id=19');
  assert.equal(other.source, 'external');
});

test('tickets follow sessions through launch, replanning, switching, queue changes and local edits', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-tickets-'));
  const repo = join(home, 'repo');
  const data = join(home, '.rodeo');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: data,
    RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const { createSessionHost } = await import('../src/index.js');
  const { RodeoDb } = await import('../src/db/database.js');
  const { Integrations, mapJiraIssue } = await import('../src/services/integrations.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const jira = mapJiraIssue({ id: '7', key: 'WEB-7', fields: { summary: 'Fix login' } }, 'acme.atlassian.net');
  const otherSite = mapJiraIssue({ id: '7', key: 'WEB-7', fields: {} }, 'other.atlassian.net');
  assert.notEqual(jira.id, otherSite.id);
  const github: WorkItem = {
    id: 'github-I_7', source: 'github', kind: 'issue', reference: 'acme/web#7', project: 'acme/web',
    title: 'A related issue', url: 'https://github.com/acme/web/issues/7', updatedAt: '',
  };
  let items = [jira, github];
  t.mock.method(Integrations.prototype, 'workQueue', () => ({ enabled: ['jira', 'github'], items, errors: {} }));
  const writes = t.mock.method(Integrations.prototype, 'startGithubIssue', async () => {});
  t.mock.method(Integrations.prototype, 'githubIssueForLaunch', () => ({ id: github.id, reference: github.reference }));
  t.mock.method(SessionOrchestrator.prototype, 'sendSoloTurn', async () => {});
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const request = async (url: string, payload?: object, status = 200) => {
    const method = !payload ? 'GET' : url.endsWith('/ticket') ? 'PUT' : 'POST';
    const response = await host.app.inject({ url, headers, method, payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  };
  const launch = '/api/runs/launch';
  const body = { mode: 'solo', instruction: 'Investigate login', useWorktree: false };
  await request(launch, { ...body, ticketId: 'missing' }, 409);
  await request(launch, { ...body, ticketId: jira.id, githubIssueId: github.id }, 400);
  await request(launch, { ...body, ticketUrl: 'javascript:alert(1)' }, 400);
  const { run } = await request(launch, { ...body, ticketId: jira.id });
  const ticket = { id: jira.id, source: 'jira', reference: jira.reference, url: jira.url, title: jira.title };
  assert.deepEqual(run.ticket, ticket);
  assert.equal(run.prUrl, undefined);
  const draft = await request('/api/pipelines', {
    sourceRunId: run.id, objective: 'Try several approaches', pattern: 'compare', repoPath: repo,
  });
  assert.deepEqual(draft.pipeline.ticket, ticket);
  assert.deepEqual(draft.run.ticket, ticket);
  assert.equal(draft.pipeline.githubIssue, undefined);
  const snapshot = await request('/api/snapshot');
  assert.deepEqual(snapshot.solos.find(s => s.id === run.sessionId).ticket, ticket);
  assert.deepEqual(snapshot.pipelines.find(p => p.id === draft.pipeline.id).ticket, ticket);
  assert.deepEqual(snapshot.workQueue.items[0].issueRuns.map(r => r.runId), [draft.run.id, run.id]);
  assert.equal(snapshot.workQueue.items[1].issueRuns, undefined);

  items = [otherSite, github];
  assert.equal((await request('/api/snapshot')).workQueue.items[0].issueRuns, undefined);
  const detail = await request('/api/sessions/' + run.sessionId);
  assert.deepEqual(detail.run.ticket, ticket);
  assert.deepEqual(detail.solo.ticket, ticket);
  const switched = await request('/api/pipelines/' + draft.pipeline.id + '/switch-to-solo', { provider: 'codex', useWorktree: false });
  assert.deepEqual(switched.run.ticket, ticket);
  assert.deepEqual(switched.solo.ticket, ticket);

  items = [jira, github];
  const edit = '/api/runs/' + run.id + '/ticket';
  await request(edit, { url: 'javascript:alert(1)' }, 400);
  await request(edit, {}, 400);
  assert.deepEqual((await request('/api/sessions/' + run.id)).run.ticket, ticket);
  await request(edit, { url: github.url });
  const queue = await request('/api/integrations/refresh', {});
  assert.deepEqual(queue.items[0].issueRuns.map(r => r.runId), [switched.run.id]);
  assert.deepEqual(queue.items[1].issueRuns.map(r => r.runId), [run.id]);
  await request(edit, { url: null });
  assert.equal((await request('/api/sessions/' + run.id)).solo.ticket, undefined);
  const manual = await request(launch, { ...body, ticketUrl: 'https://tracker.test/task/123' });
  assert.equal(manual.run.ticket.reference, 'tracker.test/task/123');

  const gated = await request(launch, { ...body, mode: 'pipeline', pipelinePattern: 'compare', githubIssueId: github.id });
  assert.equal(gated.pipeline.ticket.url, github.url);
  await request('/api/runs/' + gated.pipeline.id + '/ticket', { url: jira.url });
  const changed = await request('/api/pipelines/' + gated.pipeline.id);
  assert.equal(changed.pipeline.githubIssue, undefined);
  assert.deepEqual(changed.run.ticket, ticket);
  const inbox = (await request('/api/snapshot')).inbox.find(i => i.sessionId === gated.pipeline.id);
  assert.doesNotMatch(inbox.summary, /assign .* on GitHub/);
  await request('/api/pipelines/' + gated.pipeline.id + '/switch-to-solo', { provider: 'codex', useWorktree: false });
  assert.equal(writes.mock.callCount(), 0);

  const db = new RodeoDb(repo);
  try {
    assert.deepEqual(db.getRun(switched.run.id)?.ticket, ticket);
    assert.equal(db.getRun(manual.run.id)?.ticket?.url, manual.run.ticket.url);
    assert.equal(db.getRun(run.id)?.ticket, undefined);
    assert.equal(db.workItemRuns().get(github.id), undefined);
  } finally {
    db.db.close();
  }
});
