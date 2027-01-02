import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project, WorkItem, WorkQueue } from '@rodeo/protocol';
import { AppsNav } from '../src/components/AppsNav.tsx';
import { GithubSettings, IntegrationSettings } from '../src/components/IntegrationSettings.tsx';
import { WorkItemsPage, workItemPrompt } from '../src/components/WorkItemsPage.tsx';
import { defaultGithubFilters, githubIssueView, isActiveWorkItem, projectForWorkItem, type GithubFilters } from '../src/githubIssues.ts';
import { workPageId, workQueueEntries } from '../src/workQueue.ts';

test('the Integrations page loads settings for workspace owners', () => {
  const html = renderToStaticMarkup(
    React.createElement(IntegrationSettings, { refreshSnapshot: async () => {} })
  );
  assert.match(html, /<h2[^>]*>.*Integrations<\/h2>/);
  assert.match(html, /under Apps in the sidebar/);
  assert.match(html, /Loading integrations/);
});

const issue: WorkItem = {
  id: 'github-I_42', source: 'github', kind: 'issue', reference: 'acme/web#42',
  title: 'Fix login', url: 'https://github.com/acme/web/issues/42', project: 'acme/web',
  updatedAt: new Date().toISOString(), author: 'ana', status: 'Open',
};

test('Apps groups enabled integrations by name and disappears when none are enabled', () => {
  const render = (enabled: WorkQueue['enabled']) => renderToStaticMarkup(React.createElement(AppsNav, {
    entries: workQueueEntries({ enabled, items: [issue], errors: { 'github-pr': 'Failed' } }),
    active: workPageId('github-pr'), onSelect() {},
  }));
  assert.equal(render([]), '');
  const jira = render(['jira']);
  assert.match(jira, /<nav aria-labelledby="apps-label">.*id="apps-label"[^>]*>Apps<.*>Jira</);
  assert.doesNotMatch(jira, /GitHub|GitLab|aria-current/);

  const all = render(['gitlab', 'github-pr', 'github', 'jira']);
  assert.equal(all.match(/<button/g)?.length, 3);
  assert.match(all, />GitLab</);
  assert.match(all, />Jira</);
  assert.match(all, /aria-current="page"[^>]*>.*>GitHub<.*class="nav-count urgent">1</);
});

test('GitHub has one settings card with independent switches and a single connection test', () => {
  const render = (issues: boolean) => renderToStaticMarkup(React.createElement(GithubSettings, {
    settings: { github: { enabled: issues, query: 'assignee:@me' }, 'github-pr': { enabled: true } },
    checks: { github: { ok: 'Signed in as ana' }, 'github-pr': { ok: 'Signed in as ana' } },
    save: async () => true, test: async () => {},
  }));
  const both = render(true);
  assert.equal(both.match(/<form/g)?.length, 1);
  assert.equal(both.match(/gh auth login/g)?.length, 1);
  assert.match(both, /Show GitHub issues.*Show GitHub pull requests/);
  assert.match(both, /Saved issue search.*assignee:@me.*Save and test/);
  assert.equal(both.match(/Signed in as ana/g)?.length, 1);
  assert.doesNotMatch(render(false), /Saved issue search|Save and test/);
  assert.match(render(false), /Test connection/);
});

test('one GitHub entry counts active URLs across roles and respects enabled sources', () => {
  const pr: WorkItem = { ...issue, source: 'github-pr', kind: 'review', url: 'https://github.com/acme/web/pull/7' };
  const queue: WorkQueue = {
    enabled: ['gitlab', 'github-pr', 'github', 'jira'], errors: { 'github-pr': 'Failed' },
    items: [
      issue, { ...issue, status: 'Closed', url: 'closed' }, { ...issue, dismissed: true, url: 'hidden' },
      pr, { ...pr, kind: 'assigned' }, { ...pr, kind: 'authored', url: 'mine' }, { ...pr, dismissed: true, url: 'ignored' },
    ],
  };
  const entries = workQueueEntries(queue);
  assert.deepEqual(entries.map(entry => entry.id), ['gitlab', 'github', 'jira']);
  assert.equal(workPageId('github-pr'), workPageId('github'));
  assert.deepEqual(entries[1], {
    id: 'github', target: 'github', count: 3, failed: true,
    summary: 'GitHub · 1 open issue · 2 pull requests · 1 to review',
  });
  assert.deepEqual(workQueueEntries({ ...queue, enabled: ['github'] }), [{
    id: 'github', target: 'github', count: 1, failed: false, summary: 'GitHub · 1 open issue',
  }]);
  assert.deepEqual(workQueueEntries({ ...queue, enabled: ['github-pr'] }), [{
    id: 'github', target: 'github-pr', count: 2, failed: true, summary: 'GitHub · 2 pull requests · 1 to review',
  }]);
  assert.deepEqual(workQueueEntries({ ...queue, enabled: [] }), []);
});

test('GitHub tabs keep old links, show the active list only and isolate refresh failures', () => {
  const queue: WorkQueue = {
    enabled: ['github-pr', 'github'], items: [issue], errors: { 'github-pr': 'PR fetch failed' },
  };
  const render = (source: 'github' | 'github-pr', enabled = queue.enabled) => renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source, queue: { ...queue, enabled }, ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
  }));
  const issues = render('github');
  assert.match(issues, /<span>GitHub<\/span>.*href="#github" aria-current="page".*Issues.*>1<.*href="#github-pr".*Pull Requests.*>0</);
  assert.match(issues, /Work on it/);
  assert.doesNotMatch(issues, /role="alert"|Review checks|To review/);
  const prs = render('github-pr');
  assert.match(prs, /href="#github-pr" aria-current="page".*Review checks.*role="alert".*PR fetch failed/);
  assert.doesNotMatch(prs, /Work on it|Fix login/);
  assert.doesNotMatch(render('github', ['github']), /github-tabs|Pull Requests/);
  assert.doesNotMatch(render('github-pr', ['github-pr']), /github-tabs|Search GitHub issues/);
});

test('GitHub Issues links to settings when off and shows issue actions when enabled', () => {
  const render = (queue?: WorkQueue) => renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github', queue, ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
  }));
  assert.match(render(), /Open Integrations settings/);
  assert.doesNotMatch(render(), /Filter GitHub issues by project/);
  const queue: WorkQueue = { enabled: ['github'], items: [issue], errors: {}, fetchedAt: issue.updatedAt };
  const html = render(queue);
  assert.match(html, /GitHub Issues/);
  assert.ok(html.includes('href="' + issue.url + '"'));
  assert.match(html, /acme\/web#42/);
  assert.match(html, /Work on it/);
  assert.match(html, /Dismiss Fix login/);
  const started = render({ ...queue, items: [{ ...issue, status: 'In progress', assignees: [{ login: 'ana' }, { login: 'bo' }] }] });
  assert.match(started, /Assigned to @ana, @bo/);
  assert.match(started, /mr-signal pipe-run">In progress/);
  assert.doesNotMatch(html, /Approve|Merge Requests|Jira/);
  assert.match(render({ ...queue, items: [] }), /No open GitHub issues in your projects or saved search/);
  assert.match(render({ ...queue, errors: { github: 'Sign in to GitHub' } }), /Sign in to GitHub/);
});

test('GitHub uses the author avatar until someone is assigned, including for the signed-in author', () => {
  const viewer = { login: 'ana', avatarUrl: 'https://avatars.githubusercontent.com/u/42' };
  const other = { login: 'bo', avatarUrl: 'https://avatars.githubusercontent.com/u/17' };
  const renderRow = (item: WorkItem) => renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github', queue: { enabled: ['github'], githubViewer: viewer, errors: {}, items: [item] },
    ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
  })).split('role="listitem"')[1];

  const mine = renderRow(issue);
  assert.ok(mine.includes(viewer.avatarUrl));
  assert.match(mine, /Opened by @ana/);
  assert.doesNotMatch(mine, /Assigned to|>ac<\/span>/);
  const theirs = renderRow({ ...issue, author: other.login, authorAvatarUrl: other.avatarUrl });
  assert.ok(theirs.includes(other.avatarUrl));
  assert.ok(!theirs.includes(viewer.avatarUrl));
  const assigned = renderRow({ ...issue, authorAvatarUrl: viewer.avatarUrl, assignees: [other] });
  assert.ok(assigned.includes(other.avatarUrl));
  assert.match(assigned, /Assigned to @bo/);
  assert.doesNotMatch(renderRow({ ...issue, author: undefined }), /<img/);
});

test('GitHub shows the signed-in assignee and distinct links for every session in both issue views', () => {
  const viewer = { login: 'ana', avatarUrl: 'https://avatars.githubusercontent.com/u/42' };
  const queue: WorkQueue = {
    enabled: ['github'], githubViewer: viewer, errors: {},
    items: [{ ...issue, projectId: 'site', assignees: [{ login: 'bo' }, viewer], issueRuns: [
      { runId: 'run-solo-b', sessionId: 'solo-b', sessionKind: 'solo', title: 'Fix login',
        provider: 'codex', status: 'running', startedAt: issue.updatedAt },
      { runId: 'run-solo-a', sessionId: 'solo-a', sessionKind: 'solo', title: 'Fix login',
        provider: 'claude', status: 'completed', startedAt: issue.updatedAt },
      { runId: 'run-pipe-c', sessionId: 'pipe-c', sessionKind: 'pipeline', title: 'Review fixes',
        provider: 'claude', status: 'awaiting_approval', startedAt: issue.updatedAt },
    ] }],
  };
  for (const activeProject of ['all', 'site']) {
    const html = renderToStaticMarkup(React.createElement(WorkItemsPage, {
      source: 'github', queue, activeProject, projects: [{ id: 'site', name: 'Site', repos: [] } as Project],
      ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
    }));
    assert.equal(html.split(viewer.avatarUrl).length - 1, 2);
    assert.match(html, /Assigned to @bo, @ana/);
    assert.match(html, /3 sessions/);
    assert.match(html, /#runs\/run-solo-b.*Codex.*Running.*#runs\/run-solo-a.*Claude.*Completed/);
    assert.match(html, /#pipelines\/pipe-c.*Pipeline.*Review fixes.*Awaiting approval/);
    assert.doesNotMatch(html, /Review again|review session|Live TUI/);
  }
});

test('GitHub groups multiple checkouts under one project, filters by project and keeps other saved results', () => {
  const projects = [
    { id: 'website', name: 'Website', repos: ['/web', '/mobile'], githubRemote: 'Acme/Web' },
    { id: 'api', name: 'API', repos: ['/api'], githubRemote: 'acme/api' },
    { id: 'docs', name: 'Docs', repos: ['/docs'] },
  ] as Project[];
  const mobile = { ...issue, id: 'mobile', project: 'acme/mobile', reference: 'acme/mobile#9', projectId: 'website',
    title: 'Mobile crash', matchesGithubSearch: false, updatedAt: '2023-01-01T00:00:00Z' };
  const items = [
    { ...issue, id: 'outside', project: 'other/docs', reference: 'other/docs#1', title: 'Other account' },
    issue, { ...issue, id: 'api', project: 'acme/api', reference: 'acme/api#2', title: 'Fix endpoint' },
    mobile, { ...mobile, id: 'dismissed', dismissed: true, title: 'Hidden issue' },
  ];
  const render = (activeProject: string) => renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github', projects, activeProject, onProjectChange() {},
    queue: { enabled: ['github'], items, errors: {}, fetchedAt: issue.updatedAt },
    ask() {}, notify() {}, openSettings() {}, openRun() {},
  }));
  const html = render('all');
  assert.match(html, /aria-label="Filter GitHub issues by project"/);
  assert.match(html, /title="All projects · 4"/);
  assert.doesNotMatch(html, /proj-chip|project-tabs/);
  assert.match(html, /Saved search only/);
  assert.match(html, /Website<.*2 issues.*Fix login.*Mobile crash.*API<.*1 issue.*Fix endpoint.*Other repositories.*Other account/);
  assert.doesNotMatch(html, /Hidden issue|<strong>Docs/);
  assert.equal(projectForWorkItem(mobile, projects), projects[0]);
  assert.equal(projectForWorkItem(items[0], projects), undefined);
  const website = render('website');
  assert.match(website, /title="Website · 2"/);
  assert.match(website, /Open · 2/);
  assert.match(render('api'), /title="API · 1"/);
  assert.match(render('docs'), /title="Docs · 0"/);
  assert.match(website, /Fix login.*Mobile crash/);
  assert.match(website, /Show dismissed \(1\)/);
  assert.doesNotMatch(website, /Other account|Fix endpoint|<details/);
  assert.match(render('docs'), /No open GitHub issues for Docs/);
});

test('Work on it uses the GitHub owner and repo to distinguish projects with the same checkout name', () => {
  const first = { name: 'web', repos: ['/a/web'], githubRemote: 'other/web' } as Project;
  const exact = { name: 'Website', repos: ['/b/site'], githubRemote: 'Acme/Web' } as Project;
  assert.equal(projectForWorkItem(issue, [first, exact]), exact);
  assert.equal(projectForWorkItem(issue, [first]), undefined);
  assert.equal(workItemPrompt(issue), 'Work on acme/web#42: Fix login\nhttps://github.com/acme/web/issues/42');
});

test('GitHub uses one searchable dropdown for 20 projects and shows the selected project and count', () => {
  const projects = Array.from({ length: 20 }, (_, i) => ({ id: 'project-' + i, name: 'Project ' + i, repos: [] })) as Project[];
  const activeProject = 'project-19';
  const html = renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github', projects, activeProject, onProjectChange() {},
    queue: { enabled: ['github'], items: [{ ...issue, projectId: activeProject }], errors: {}, fetchedAt: issue.updatedAt },
    ask() {}, notify() {}, openSettings() {}, openRun() {},
  }));
  assert.match(html, /data-slot="combobox-trigger"/);
  assert.match(html, /Project 19 · 1/);
  assert.equal(html.match(/aria-label="Filter GitHub issues by project"/g)?.length, 1);
  assert.match(html, /Fix login/);
  assert.doesNotMatch(html, /<details|proj-chip|project-tabs|More projects/);
});

test('GitHub defaults to open work and counts both states within the selected project and filters', () => {
  const projects = [{ id: 'web', name: 'Website', repos: [] }] as Project[];
  const open = { ...issue, projectId: 'web', status: 'In progress', labels: ['bug'], assignees: [{ login: 'ANA' }] };
  const closed = { ...open, id: 'done', title: 'Fixed yesterday', status: 'Closed', matchesGithubSearch: false };
  const outside = { ...issue, id: 'other', status: 'Closed' };
  const items = [open, closed, outside, { ...closed, id: 'hidden', dismissed: true }];
  const view = (projectId: string, filters: Partial<GithubFilters> = {}) =>
    githubIssueView(items, projects, projectId, { ...defaultGithubFilters, ...filters }, { login: 'ana' }, 0);
  const html = renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github', projects, activeProject: 'all', onProjectChange() {},
    queue: { enabled: ['github'], items, errors: {}, fetchedAt: issue.updatedAt },
    ask() {}, notify() {}, openSettings() {}, openRun() {},
  }));
  assert.match(html, /Open · 1.*Closed · 2.*All · 3/);
  assert.match(html, /Filter by assignee.*Filter by label.*Sort GitHub issues/);
  assert.doesNotMatch(html, /Fixed yesterday/);
  assert.deepEqual(items.filter(isActiveWorkItem), [open]);
  assert.deepEqual(view('all').items, [open]);
  assert.deepEqual(view('web').counts, { open: 1, closed: 1, all: 2 });
  const done = view('web', { state: 'closed' });
  assert.deepEqual(done.items, [closed]);
  assert.equal(done.total, 2);
  assert.equal(done.dismissed, 1);
  assert.deepEqual(done.groups.get(undefined), [outside]);
  assert.deepEqual(view('', { state: 'all' }).items, [outside]);
  assert.equal(view('web', { state: 'closed', dismissed: true }).items[0].id, 'hidden');
  assert.deepEqual(view('all', { state: 'closed', assignee: 'me', label: '#bug', search: 'yesterday' }).items, [closed]);
  assert.deepEqual(view('all', { state: 'all', assignee: '@ANA', savedOnly: true }).items, [open]);
  assert.deepEqual(view('all', { state: 'all', label: 'none', assignee: 'none' }).items, [outside]);
  assert.deepEqual(view('all', { state: 'all', search: 'BUG' }).items, [open, closed]);
});

test('GitHub sorts by creation or update time without changing the queue and keeps closed sessions searchable', () => {
  const first = { ...issue, createdAt: '2025-01-01', updatedAt: '2025-03-01', status: 'Closed',
    issueRuns: [{ title: 'Repair redirects', sessionId: 'solo-123' }] } as WorkItem;
  const second = { ...issue, id: 'second', createdAt: '2025-02-01', updatedAt: '2025-02-01' };
  const items = [first, second];
  const view = (filters: Partial<GithubFilters>) =>
    githubIssueView(items, [], 'all', { ...defaultGithubFilters, state: 'all', ...filters }, undefined, Date.parse('2025-02-15')).items;
  assert.deepEqual(view({ sort: 'oldest' }), [first, second]);
  assert.deepEqual(view({ sort: 'updated' }), [first, second]);
  assert.deepEqual(view({ sort: 'newest' }), [second, first]);
  assert.deepEqual(view({ sort: 'least-updated' }), [second, first]);
  assert.deepEqual(items, [first, second]);
  assert.deepEqual(view({ hideStale: true }), [first]);
  assert.deepEqual(view({ search: 'redirects' }), [first]);
  assert.deepEqual(view({ search: 'solo-123' }), [first]);
});

test('project filtering stays specific to GitHub even with a workspace project selected', () => {
  const jira: WorkItem = { ...issue, source: 'jira', project: 'OPS', reference: 'OPS-42' };
  const html = renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'jira', projects: [{ id: 'web', name: 'Website', repos: [] } as Project], activeProject: 'web',
    queue: { enabled: ['github', 'jira'], items: [issue, jira], errors: {}, fetchedAt: issue.updatedAt },
    ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
  }));
  assert.match(html, /OPS-42/);
  assert.doesNotMatch(html, /Filter GitHub issues by project|Saved search only|acme\/web#42/);
});

test('Pull Requests renders GitHub review metadata, tabs, shared checks and linked sessions separately from Issues', () => {
  const pr: WorkItem = {
    id: 'github-pr-review-PR_42', kind: 'review', source: 'github-pr', project: 'acme/web',
    title: 'Improve the login form', reference: 'acme/web#42', url: 'https://github.com/acme/web/pull/42',
    author: 'bo', updatedAt: issue.updatedAt, authorAvatarUrl: 'https://avatars.githubusercontent.com/u/2',
    mr: {
      host: 'github.com', projectPath: 'acme/web', iid: '42', sourceBranch: 'feature/login', targetBranch: 'main',
      approvedByMe: false, approvals: 2, additions: 8, deletions: 3, files: 2, comments: 4, pipeline: 'success',
      github: { id: 'PR_42', headOid: 'abcdef0123456', viewerDidAuthor: false },
    },
  };
  const assigned = { ...pr, kind: 'assigned', id: 'github-pr-assigned-PR_42' } as const;
  const render = (item: WorkItem) => renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'github-pr',
    queue: {
      enabled: ['github-pr', 'github'], items: [item, assigned, issue], githubViewer: { login: 'ana' }, errors: {},
    },
    ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {}, openUpgrade() {},
  }));
  const html = render(pr);
  assert.match(html, /Pull Requests.*@ana/);
  assert.match(html, /Review checks.*Correctness.*Design.*Edit checks.*Upgrade checks/);
  assert.match(html, /To review · 1.*Assigned to me · 1.*Created by me · 0/);
  assert.ok(html.includes(pr.authorAvatarUrl!));
  assert.ok(html.includes('href="' + pr.url + '"'));
  assert.match(html, /acme\/web#42.*feature\/login → main.*abcdef0/);
  assert.match(html, /Checks success.*\+8.*−3.*4 comments.*2 approved/);
  assert.match(html, /Review<\/button>.*Approve<\/button>.*Dismiss Improve the login form/);
  assert.doesNotMatch(html, /Fix login|Work on it|GitHub issues|!42/);
  const draft = render({ ...pr, draft: true });
  assert.match(draft, /Draft/);
  assert.doesNotMatch(draft, /Approve<\/button>/);
  const run = { runId: 'run-1', status: 'idle', startedAt: issue.updatedAt } as const;
  const reviewed = render({ ...pr, mr: { ...pr.mr!, approvedByMe: true }, reviewRuns: [run], reviewRun: run });
  assert.match(reviewed, /Review again.*Approved.*Latest review session.*Open session.*Live TUI/);
  assert.match(workItemPrompt(assigned), /Continue this GitHub pull request.*https:\/\/github.com\/acme\/web\/pull\/42/);
  assert.match(workItemPrompt({ ...assigned, kind: 'authored' }), /Continue this GitHub pull request/);
  const projects = [{ id: 'web', name: 'Site', githubRemote: 'Acme/Web', repos: [] }] as Project[];
  assert.equal(projectForWorkItem(assigned, projects), projects[0]);
});

test('Jira lists linked Solo and Pipeline sessions and offers Work on it', () => {
  const jira: WorkItem = {
    ...issue, id: 'jira-site-7', source: 'jira', reference: 'WEB-7', url: 'https://site.test/browse/WEB-7',
    issueRuns: [
      { runId: 'run-solo-1', sessionId: 'solo-1', sessionKind: 'solo', title: 'Check login',
        provider: 'codex', status: 'running', startedAt: issue.updatedAt },
      { runId: 'run-pipe-2', sessionId: 'pipe-2', sessionKind: 'pipeline', title: 'Compare fixes',
        provider: 'claude', status: 'completed', startedAt: issue.updatedAt },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(WorkItemsPage, {
    source: 'jira', queue: { enabled: ['jira'], items: [jira], errors: {} },
    ask() {}, notify() {}, openSettings() {}, openRun() {}, onProjectChange() {},
  }));
  assert.match(html, /Work on it.*2 sessions.*#runs\/run-solo-1.*#pipelines\/pipe-2/);
  assert.doesNotMatch(html, /Review again|View on GitHub/);
});

test('a ticket opens separately from the session and can be edited or attached', async () => {
  const { SessionTicket } = await import('../src/components/SessionTicket.tsx');
  const render = (url?: string) => renderToStaticMarkup(React.createElement(SessionTicket, {
    ticket: url ? { id: issue.id, source: 'github', reference: issue.reference, url } : undefined,
    save: async () => {},
  }));
  assert.match(render(), /Link ticket/);
  assert.match(render(issue.url), /href="https:\/\/github.com\/acme\/web\/issues\/42" target="_blank" rel="noreferrer".*acme\/web#42.*Edit ticket link/);
  assert.doesNotMatch(render('javascript:alert(1)'), /href=/);
});
