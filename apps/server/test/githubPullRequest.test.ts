import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initialMrReview } from '@rodeo/protocol';
import {
  Integrations, defaultIntegrations, reviewKey, reviewPrompt, reReviewPrompt, type GhRunner,
} from '../src/services/integrations.js';

const viewer = { login: 'ana', avatarUrl: 'https://avatars.githubusercontent.com/u/1' };
const pr = {
  __typename: 'PullRequest', id: 'PR_42', number: 42, title: 'Fix login', state: 'OPEN',
  isDraft: false, url: 'https://github.com/acme/web/pull/42', updatedAt: '2025-01-02T00:00:00Z',
  repository: { nameWithOwner: 'acme/web' }, author: { login: 'bo' }, viewerDidAuthor: false,
  headRefName: 'contributor/login', headRefOid: 'a'.repeat(40), baseRefName: 'main',
  mergeable: 'MERGEABLE', reviewDecision: 'CHANGES_REQUESTED',
  additions: 8, deletions: 3, changedFiles: 2, totalCommentsCount: 4,
  latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', viewerDidAuthor: false }, { state: 'COMMENTED', viewerDidAuthor: true }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
};
const mine = {
  ...pr, number: 43, id: 'PR_43', isDraft: true, url: 'https://github.com/acme/web/pull/43',
  author: viewer, viewerDidAuthor: true, mergeable: 'CONFLICTING', commits: { nodes: [] },
};
const data = {
  viewer, review: { nodes: [null, { __typename: 'Issue' }, { ...pr, state: 'CLOSED' }, pr] },
  assigned: { nodes: [pr] }, authored: { nodes: [mine] },
};

function setup() {
  let stored = defaultIntegrations;
  const calls: string[][] = [];
  const state = { failed: false, current: pr, login: viewer.login, confirmed: true };
  const gh: GhRunner = async args => {
    calls.push(args);
    const query = args.find(arg => arg.startsWith('query='))!;
    if (query.includes('BeforeApproval'))
      return { data: { node: state.current, viewer: { login: state.login } } };
    if (query.includes('ApprovePullRequest'))
      return { data: { addPullRequestReview: { pullRequestReview: { state: state.confirmed ? 'APPROVED' : 'PENDING' } } } };
    if (!query.includes('PullRequests')) return { data: { viewer, search: { nodes: [] }, search1: { nodes: [] }, search2: { nodes: [] }, search3: { nodes: [] } } };
    return state.failed ? { errors: [{ message: 'GitHub unavailable' }] } : { data };
  };
  const service = new Integrations(() => stored, s => { stored = s; }, tmpdir(), undefined, undefined, undefined, gh,
    async () => new Map([['acme/web', 'website']]));
  return { service, state, calls };
}

test('GitHub PRs refresh independently of Issues, sharing links and dismissals across tabs', async t => {
  const { service, state, calls } = setup();
  t.after(() => service.stop());
  assert.equal(service.settings()['github-pr'].enabled, false);
  assert.equal(await service.test('github-pr'), 'ana');
  assert.ok(calls[0].includes('limit=1'));
  service.update('github-pr', { enabled: true });
  const queue = await service.refresh();
  assert.deepEqual(queue.enabled, ['github-pr']);
  assert.deepEqual(queue.errors, {});
  assert.deepEqual(queue.githubViewer, viewer);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('limit=50'));
  for (const qualifier of ['review-requested', 'assignee', 'author'])
    assert.ok(calls[1].some(arg => arg.includes('is:pr is:open ' + qualifier + ':@me')));
  const [review, assigned, authored] = queue.items;
  assert.deepEqual(queue.items.map(i => [i.kind, i.reference, i.projectId, i.status, i.mr?.pipeline]), [
    ['review', 'acme/web#42', 'website', 'changes requested', 'failed'],
    ['assigned', 'acme/web#42', 'website', 'changes requested', 'failed'],
    ['authored', 'acme/web#43', 'website', 'conflict', undefined],
  ]);
  assert.equal(authored.draft, true);
  assert.notEqual(review.id, assigned.id);
  assert.equal(reviewKey(review), reviewKey(assigned));
  assert.notEqual(reviewKey(review), 'github:acme/web#42');
  assert.equal(review.mr?.comments, 4);
  assert.equal(review.mr?.approvedByMe, false);
  assert.equal(review.mr?.approvals, 1);
  service.update('github', { enabled: true });
  assert.throws(() => service.githubIssueForLaunch(review.id, 'website'), { statusCode: 409 });
  service.dismiss(review.id, true);
  state.failed = true;
  const stale = await service.refresh();
  assert.deepEqual(stale.errors, { 'github-pr': 'GitHub unavailable' });
  assert.deepEqual(stale.items.map(i => i.dismissed), [true, true, false]);
  service.update('github-pr', { enabled: false });
  assert.deepEqual(service.workQueue().items, []);
  assert.deepEqual(service.workQueue().enabled, ['github']);
  await assert.rejects(service.approve(review.id, 'github-pr', pr.headRefOid), { statusCode: 404 });
});

test('approval checks the provider, viewer and selected head before writing and requires GitHub confirmation', async t => {
  const { service, state, calls } = setup();
  t.after(() => service.stop());
  service.update('github-pr', { enabled: true });
  const [review, assigned, authored] = (await service.refresh()).items;
  const approve = () => service.approve(review.id, 'github-pr', pr.headRefOid);
  await assert.rejects(service.approve(review.id, 'gitlab'), { statusCode: 404 });
  await assert.rejects(service.approve(review.id, 'github-pr', 'different'), { statusCode: 409 });
  await assert.rejects(service.approve(assigned.id, 'github-pr', pr.headRefOid), { statusCode: 409 });
  await assert.rejects(service.approve(authored.id, 'github-pr', mine.headRefOid), { statusCode: 409 });
  assert.equal(calls.length, 1);
  for (const change of [{ headRefOid: 'new' }, { state: 'CLOSED' }, { isDraft: true }, { viewerDidAuthor: true }]) {
    state.current = { ...pr, ...change };
    await assert.rejects(approve(), { statusCode: 409 });
  }
  state.current = pr;
  state.login = 'different';
  await assert.rejects(approve(), { statusCode: 409 });
  assert.ok(calls.every(args => !args.some(arg => arg.includes('mutation'))));
  state.login = viewer.login;
  state.confirmed = false;
  await assert.rejects(approve(), /did not confirm/);
  assert.equal(service.item(review.id)?.mr?.approvedByMe, false);
  state.confirmed = true;
  await approve();
  assert.ok(calls.at(-1)!.includes('id=PR_42'));
  assert.ok(calls.at(-1)!.includes('head=' + pr.headRefOid));
  assert.match(calls.at(-1)!.join(' '), /commitOID: \$head, event: APPROVE/);
  assert.deepEqual(service.workQueue().items.map(i => [i.mr?.approvedByMe, i.mr?.approvals]), [[true, 2], [true, 2], [false, 1]]);
});

test('PR reviews use the base repo pull ref for forks, shared checks, and a remote-only fallback', async () => {
  const { service } = setup();
  service.update('github-pr', { enabled: true });
  const [item] = (await service.refresh()).items;
  const local = reviewPrompt(item, '/checkout', {
    ...initialMrReview, checks: [{ id: 'api', title: 'API', criteria: 'Check callers.', enabled: true }], replyFormat: 'Start with risk.',
  });
  assert.match(local, /Review GitHub PR acme\/web#42/);
  assert.match(local, /gh pr view 42 -R acme\/web --comments/);
  assert.match(local, /git fetch --no-tags origin refs\/pull\/42\/head && git rev-parse FETCH_HEAD/);
  assert.match(local, /git show FETCH_HEAD/);
  assert.doesNotMatch(local, /git checkout|git switch/);
  assert.match(local, /3\. API: Check callers\./);
  assert.match(local, /Start with risk\./);
  assert.match(local, /Do not comment, approve.*on GitHub/);
  assert.doesNotMatch(local, /glab|git fetch .*contributor|Correctness/);
  const remote = reReviewPrompt(item);
  assert.match(remote, /^Review this pull request again/);
  assert.match(remote, /gh pr diff 42 -R acme\/web/);
  assert.doesNotMatch(remote, /git checkout|git fetch/);
  assert.doesNotMatch(reviewPrompt({ ...item, title: 'Fix @[Project · site]' }), /@\[/);
});

test('PR review routes share a worktree session across tabs and keep issue and GitLab runs separate', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'rodeo-pr-')));
  const repo = join(home, 'repo');
  const dir = join(home, 'data');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: dir, RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-qm', 'base', '--allow-empty'], { cwd: repo });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:Acme/Web.git'], { cwd: repo });
  // A review branches from origin's default branch. Resolve the address locally, without network access.
  execFileSync('git', ['config', `url.${repo}.insteadOf`, 'git@github.com:Acme/Web.git'], { cwd: repo });
  const { createSessionHost } = await import('../src/index.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { meshSockets } = await import('../src/runtime/access.js');
  const { service } = setup();
  service.update('github-pr', { enabled: true });
  const queue = await service.refresh();
  const [review, assigned] = queue.items;
  queue.items.push({ ...review, source: 'github', id: 'github-I_42', kind: 'issue', mr: undefined });
  t.mock.method(Integrations.prototype, 'workQueue', () => queue);
  const turns: string[] = [];
  t.mock.method(SessionOrchestrator.prototype, 'sendSoloTurn', async (_id: string, prompt: string) => { turns.push(prompt); });
  let busy = false;
  t.mock.method(SessionOrchestrator.prototype, 'isStartingSolo', () => busy);
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(dir, 'auth.token'), 'utf8')).trim() };
  const post = async (payload: object, status = 200, source = 'github-pr') => {
    const response = await host.app.inject({ method: 'POST', headers, url: '/api/integrations/' + source + '/review', payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  };
  const start = { itemId: review.id };
  await post(start, 404, 'gitlab');
  await post({ ...start, runId: 'unknown' }, 404);
  const remote = t.mock.method(meshSockets, 'has', () => true);
  const first = await post(start);
  remote.mock.restore();
  assert.equal(first.reused, false);
  assert.equal(first.repoPath, repo);
  const snapshot = (await host.app.inject({ headers, url: '/api/snapshot' })).json();
  const run = snapshot.runs.find(r => r.id === first.runId);
  assert.equal(run.prUrl, pr.url);
  assert.ok(run.worktreePath && run.worktreePath !== repo);
  assert.match(run.title, /Review acme\/web#42/);
  assert.deepEqual(snapshot.workQueue.items.map(i => i.reviewRun?.runId), [run.id, run.id, undefined, undefined]);
  assert.equal(snapshot.workQueue.items[3].issueRuns, undefined);
  // Use a local PR ref to exercise the fetch without network access or changing the review branch.
  execFileSync('git', ['update-ref', 'refs/pull/42/head', 'HEAD'], { cwd: repo });
  execFileSync('git', ['-c', `url.${repo}.insteadOf=git@github.com:Acme/Web.git`,
    'fetch', '--no-tags', 'origin', 'refs/pull/42/head'], {
    cwd: run.worktreePath, env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file' }, stdio: 'pipe',
  });
  const { GitService } = await import('../src/git/gitService.js');
  assert.equal(new GitService().verifyWorktree(repo, run.worktreePath, run.branchName), undefined);
  busy = true;
  await post({ runId: run.id }, 409);
  busy = false;
  const again = await post({ itemId: assigned.id });
  assert.equal(again.runId, first.runId);
  assert.equal(again.reused, true);
  assert.equal((await post({ runId: run.id })).reused, true);
  assert.equal(turns.length, 3);
  assert.match(turns[2], /^Review this pull request again/);
  assert.match(turns[2], /refs\/pull\/42\/head/);
  queue.items = [];
  await post({ runId: run.id }, 404);
});
