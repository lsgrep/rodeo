import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultJiraJql } from '@rodeo/protocol';
import { Integrations, findLocalRepo, reReviewPrompt, reviewPrompt, type GlabRunner, type HttpFetch } from '../src/services/integrations.js';

const node = (iid: string, extra = {}) => ({
  id: `gid://gitlab/MergeRequest/${iid}0`, iid, title: `Draft: MR ${iid}`,
  webUrl: `https://git.example.com/g/p/-/merge_requests/${iid}`, draft: true, updatedAt: `2026-12-0${iid}T00:00:00Z`,
  sourceBranch: `feat-${iid}`, targetBranch: 'main', detailedMergeStatus: 'UNCHECKED', userNotesCount: 2,
  approvedBy: { nodes: [] }, author: { name: 'Ana B', username: 'ana' }, project: { fullPath: 'g/p', name: 'p' },
  diffStatsSummary: { additions: 5, deletions: 1, fileCount: 2 }, headPipeline: { status: 'SUCCESS' }, ...extra,
});

function fakeGitlab() {
  const calls: string[][] = [];
  const state = { fail: '', limited: 0 };
  const glab: GlabRunner = async (_host, args) => {
    calls.push(args);
    if (state.fail) throw new Error(state.fail);
    if (args[0] === 'graphql' && state.limited-- > 0) throw new Error('glab: HTTP 429');
    if (args[0] === 'user') return { username: 'me' };
    if (args[0] === '-X') return { id: 1 };
    return { data: { currentUser: {
      username: 'me',
      reviewRequestedMergeRequests: { nodes: [node('1', { detailedMergeStatus: 'CONFLICT', approvedBy: { nodes: [{ username: 'bo' }] } })] },
      assignedMergeRequests: { nodes: [node('2', { headPipeline: null })] },
    } } };
  };
  return { glab, calls, state };
}

test('one GraphQL request fills both merge request lists, and a failed refresh keeps the last list', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let stored: any;
  const { glab, calls, state } = fakeGitlab();
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, glab);
  t.after(() => integrations.stop());

  assert.deepEqual((await integrations.refresh()).items, []);
  integrations.update('gitlab', { enabled: true, host: 'https://git.example.com/' });
  const queue = await integrations.refresh();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'graphql');
  assert.deepEqual(queue.items.map(i => [i.kind, i.reference, i.title, i.project, i.status, i.draft, i.mr?.approvals, i.mr?.approvedByMe, i.mr?.pipeline]), [
    ['assigned', 'g/p!2', 'MR 2', 'p', undefined, true, 0, false, undefined],
    ['review', 'g/p!1', 'MR 1', 'p', 'conflict', true, 1, false, 'success'],
  ]);

  state.fail = '401 Unauthorized';
  const failed = await integrations.refresh();
  assert.equal(failed.errors.gitlab, '401 Unauthorized');
  assert.equal(failed.items.length, 2);
  await assert.rejects(integrations.test('gitlab'), /401/);

  integrations.update('gitlab', { enabled: false });
  assert.deepEqual(integrations.workQueue().items, []);
});

test('approve posts to the merge request and marks every copy of it as approved by me', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let stored: any;
  const { glab, calls } = fakeGitlab();
  let changes = 0;
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, glab, undefined, () => changes++);
  t.after(() => integrations.stop());
  integrations.update('gitlab', { enabled: true, host: 'git.example.com' });
  const queue = await integrations.refresh();
  const review = queue.items.find(i => i.kind === 'review')!;
  const before = changes;
  await integrations.approve(review.id);
  assert.deepEqual(calls.at(-1), ['-X', 'POST', 'projects/g%2Fp/merge_requests/1/approve']);
  assert.equal(integrations.item(review.id)?.mr?.approvedByMe, true);
  assert.equal(integrations.item(review.id)?.mr?.approvals, 2);
  assert.equal(changes, before + 1);
  await assert.rejects(integrations.approve('missing'), { statusCode: 404 });
});

test('GitLab rate limits on the merge request query are retried', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let stored: any;
  const { glab, calls, state } = fakeGitlab();
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, glab);
  integrations.retryDelaysMs = [1, 1];
  t.after(() => integrations.stop());
  integrations.update('gitlab', { enabled: true, host: 'git.example.com' });
  state.limited = 1;
  assert.deepEqual((await integrations.refresh()).errors, {});
  assert.equal(calls.length, 2);
  state.limited = 3;
  assert.equal((await integrations.refresh()).errors.gitlab, 'glab: HTTP 429');
  assert.equal(calls.length, 5);
});

test('review runs use the local clone whose origin matches the merge request project', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const clone = (name: string, url: string) => mkdir(join(home, name, '.git'), { recursive: true })
    .then(() => writeFile(join(home, name, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`));
  await clone('ssh', 'git@git.example.com:Group/Sub/repo.git');
  await clone('https', 'https://git.example.com/other/repo.git');
  const repos = [join(home, 'missing'), join(home, 'https'), join(home, 'ssh')];
  assert.equal(findLocalRepo('group/sub/repo', repos), join(home, 'ssh'));
  assert.equal(findLocalRepo('other/repo', repos), join(home, 'https'));
  assert.equal(findLocalRepo('nobody/repo', repos), undefined);

  let stored: any;
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, fakeGitlab().glab);
  t.after(() => integrations.stop());
  integrations.update('gitlab', { enabled: true, host: 'git.example.com' });
  const item = (await integrations.refresh()).items.find(i => i.kind === 'review')!;
  const local = reviewPrompt(item, join(home, 'ssh'));
  assert.match(local, /GITLAB_HOST=git\.example\.com glab mr view 1 -R g\/p --comments/);
  assert.match(local, /git fetch origin feat-1 main && git checkout --detach origin\/feat-1/);
  assert.match(local, /git diff origin\/main\.\.\.HEAD/);
  assert.match(local, /Do not comment, approve or push on GitLab/);
  assert.match(local, /4\. Design: does the change fit the existing architecture/);
  assert.match(local, /\[bug\|design\|test\]/);
  assert.match(local, /ASCII diagram in a ```text block/);
  const again = reReviewPrompt(item, join(home, 'ssh'));
  assert.match(again, /^Review this merge request again from its current state/);
  assert.match(again, /which are fixed, which still apply, and what is new/);
  assert.ok(again.endsWith(local));
  const remote = reviewPrompt(item);
  assert.match(remote, /GITLAB_HOST=git\.example\.com glab mr diff 1 -R g\/p/);
  assert.doesNotMatch(remote, /git checkout/);

  const custom = reviewPrompt(item, join(home, 'ssh'), {
    provider: 'claude',
    checks: [
      { id: 'correctness', title: 'Correctness', criteria: 'bugs and regressions.', enabled: true },
      { id: 'disabled', title: 'Legacy Check', criteria: 'should not appear.', enabled: false },
      { id: 'naming', title: 'Naming & Scope', criteria: 'abstraction fit and side effects.', enabled: true },
    ],
    replyFormat: '**Verdict:** approve | request changes',
  });
  assert.match(custom, /3\. Correctness: bugs and regressions\./);
  assert.match(custom, /4\. Naming & Scope: abstraction fit and side effects\./);
  assert.doesNotMatch(custom, /Legacy Check/);
});

test('Jira needs a site, email and token; the token stays in a private file and never reaches settings', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let stored: any;
  const requests: { url: string; init: any }[] = [];
  let status = 200;
  const http: HttpFetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: status === 200,
      status,
      json: async () => url.endsWith('/myself')
        ? { displayName: 'Ana B' }
        : { issues: [{ id: '7', key: 'RMLP-7', fields: { summary: 'Fix lag', updated: '2026-12-10T00:00:00Z', status: { name: 'In Progress' }, project: { key: 'RMLP' } } }] },
    };
  };
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, undefined, http);

  assert.throws(() => integrations.update('jira', { enabled: true, site: 'acme.atlassian.net' }), { statusCode: 400 });
  const settings = integrations.update('jira', {
    enabled: true, site: 'https://acme.atlassian.net/', email: 'ana@acme.test', token: ' secret ', jql: '',
  });
  assert.deepEqual(settings.jira, { enabled: true, site: 'acme.atlassian.net', email: 'ana@acme.test', jql: defaultJiraJql, tokenSet: true });
  assert.ok(!JSON.stringify(stored).includes('secret'));
  const tokenFile = join(home, 'secrets', 'jira-token');
  assert.equal(await readFile(tokenFile, 'utf8'), 'secret');
  assert.equal((await stat(tokenFile)).mode & 0o077, 0);

  assert.throws(() => integrations.update('jira', { site: 'other.example' }), /saved token/);
  assert.throws(() => integrations.update('jira', { site: 'other.example', clearToken: 'false' }), /saved token/);
  assert.equal(await integrations.test('jira'), 'Ana B');
  const queue = await integrations.refresh();
  const search = requests.find(r => r.url.endsWith('/search/jql'))!;
  assert.equal(search.url, 'https://acme.atlassian.net/rest/api/3/search/jql');
  assert.equal(search.init.headers.Authorization, 'Basic ' + Buffer.from('ana@acme.test:secret').toString('base64'));
  assert.equal(JSON.parse(search.init.body).jql, defaultJiraJql);
  assert.deepEqual(queue.items.map(i => [i.reference, i.title, i.url, i.status, i.project]), [
    ['RMLP-7', 'Fix lag', 'https://acme.atlassian.net/browse/RMLP-7', 'In Progress', 'RMLP'],
  ]);

  status = 401;
  await assert.rejects(integrations.test('jira'), /rejected the email or API token/);
  integrations.update('jira', { clearToken: true, enabled: false });
  assert.equal(integrations.settings().jira.tokenSet, false);
  await assert.rejects(stat(tokenFile), { code: 'ENOENT' });
});

test('a dismissed merge request stays hidden until it changes, survives restarts, and is forgotten when it closes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-int-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let stored: any;
  let open = [node('1', { updatedAt: '2026-01-01T00:00:00Z' }), node('2')];
  const glab: GlabRunner = async () => ({ data: { currentUser: {
    username: 'me', reviewRequestedMergeRequests: { nodes: open }, assignedMergeRequests: { nodes: [] },
  } } });
  const integrations = new Integrations(() => stored, s => { stored = s; }, home, glab);
  t.after(() => integrations.stop());
  integrations.update('gitlab', { enabled: true, host: 'git.example.com' });
  const [old] = (await integrations.refresh()).items.filter(i => i.reference === 'g/p!1');

  integrations.dismiss(old.id, true);
  const dismissed = () => integrations.workQueue().items.filter(i => i.dismissed).map(i => i.reference);
  assert.deepEqual(dismissed(), ['g/p!1']);
  const restarted = new Integrations(() => stored, s => { stored = s; }, home, glab);
  await restarted.refresh();
  assert.deepEqual(restarted.workQueue().items.filter(i => i.dismissed).map(i => i.reference), ['g/p!1']);

  integrations.dismiss(old.id, false);
  assert.deepEqual(dismissed(), []);
  integrations.dismiss(old.id, true);

  open = [node('1', { updatedAt: new Date(Date.now() + 60_000).toISOString() }), node('2')];
  await integrations.refresh();
  assert.deepEqual(dismissed(), []);

  integrations.dismiss(integrations.workQueue().items.find(i => i.reference === 'g/p!1')!.id, true);
  open = [node('2')];
  await integrations.refresh();
  assert.deepEqual(stored.dismissed, {});
  assert.throws(() => integrations.dismiss('gitlab-review-unknown', true), { statusCode: 404 });
});
