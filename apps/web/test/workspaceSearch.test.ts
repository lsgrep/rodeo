import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DashboardSnapshot, SearchHit } from '@rodeo/protocol';
import {
  buildWorkspaceDestinations,
  filterWorkspaceDestinations,
  matchComposerFocusShortcut,
  matchSearchShortcut,
  recentDestinations,
  rememberItem,
  sessionHighlightForQuery,
  shortcutKey,
} from '../src/components/WorkspaceSearch.tsx';

function sampleSnapshot(): DashboardSnapshot {
  return {
    projects: [
      {
        id: 'atlas',
        name: 'Atlas',
        emblem: 'generic',
        repos: ['/work/atlas'],
        primaryRepo: '/work/atlas',
        ciStatus: 'passing',
        dataSources: [],
        shipCommands: [],
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ],
    goals: [{ id: 'g1', projectId: 'atlas', title: 'Reduce latency' } as any],
    routines: [],
    inbox: [],
    approvals: [],
    rules: [],
    runtimes: {
      claude: { installed: true, activeCount: 0 },
      codex: { installed: true, activeCount: 0 },
      agy: { installed: true, activeCount: 0 },
    },
    defaultRepoPath: '/work/atlas',
    runs: [
      {
        id: 'run-1',
        projectId: 'atlas',
        sessionId: 'solo-1',
        sessionKind: 'solo',
        provider: 'claude',
        origin: 'quick_launch',
        originLabel: 'Rodeo Launch',
        title: 'Fix OAuth callback race',
        instruction: 'Investigate why refresh tokens expire during concurrent requests',
        status: 'completed',
        repoPath: '/work/atlas',
        branchName: 'fix/oauth-refresh-lock',
        diffStat: '+24 -6',
        outcomeSummary: 'Added per-session mutex around refresh token rotation',
        createdAt: '2026-12-15T10:00:00Z',
        updatedAt: '2026-12-15T10:20:00Z',
      },
      {
        id: 'run-2',
        projectId: 'atlas',
        sessionId: 'solo-2',
        sessionKind: 'solo',
        provider: 'codex',
        origin: 'discovered_cli',
        originLabel: 'CLI Discovered',
        title: 'Audit billing webhook retries',
        instruction: 'Check Stripe idempotency keys [v2] in api.charge(customer)',
        status: 'idle',
        repoPath: '/work/atlas',
        branchName: 'chore/stripe-webhooks',
        diffStat: '4 turns',
        outcomeSummary: 'Verified idempotency key persistence',
        createdAt: '2026-12-16T08:00:00Z',
        updatedAt: '2026-12-16T08:30:00Z',
      },
    ],
    solos: [
      // Already represented by run-1 -> must not duplicate
      {
        id: 'solo-1',
        provider: 'claude',
        title: 'Fix OAuth callback race',
        summary: 'Added per-session mutex',
        origin: 'rodeo',
        cwd: '/work/atlas',
        leaseMode: 'idle',
        status: 'completed',
        diffStat: '+24 -6',
        updatedAt: '2026-12-15T10:20:00Z',
      },
      // Internal subrun -> must be excluded
      {
        id: 'solo-internal',
        provider: 'agy',
        title: 'Internal subrun secret keyword',
        summary: 'Should not appear',
        origin: 'rodeo',
        isInternalSubrun: true,
        cwd: '/work/atlas',
        leaseMode: 'idle',
        status: 'completed',
        diffStat: '',
        updatedAt: '2026-12-16T09:00:00Z',
      },
      // Unlinked solo session -> must be searchable
      {
        id: 'solo-unlinked',
        provider: 'agy',
        title: 'Prototype WebSocket backpressure',
        summary: 'Tested ring buffer drop threshold',
        origin: 'discovered',
        cwd: '/work/atlas/packages/ws',
        branchName: 'exp/ws-ringbuffer',
        leaseMode: 'idle',
        status: 'idle',
        diffStat: '7 turns',
        updatedAt: '2026-12-14T12:00:00Z',
      },
    ],
  };
}

test('shortcutKey formats platform-appropriate Inbox and Jump shortcuts', () => {
  assert.equal(shortcutKey('P', 'MacIntel'), '⌘ P');
  assert.equal(shortcutKey('K', 'MacArm'), '⌘ K');
  assert.equal(shortcutKey('p', 'Linux x86_64'), 'Ctrl P');
  assert.equal(shortcutKey('k', 'Win32'), 'Ctrl K');

  const items = buildWorkspaceDestinations(sampleSnapshot(), [], '', 'MacIntel');
  const inbox = items.find((i) => i.view === 'inbox');
  assert.ok(inbox);
  assert.equal(inbox.detail, 'Workspace · ⌘ P');
});

test('matchSearchShortcut keeps Ctrl+E free on macOS and binds Cmd+E to recent items', () => {
  const base = { shiftKey: false, altKey: false, isComposing: false, defaultPrevented: false };
  assert.equal(matchSearchShortcut({ ...base, key: 'e', metaKey: true, ctrlKey: false }, 'MacIntel'), 'recent');
  assert.equal(matchSearchShortcut({ ...base, key: 'e', metaKey: false, ctrlKey: true }, 'MacIntel'), null);
  assert.equal(matchSearchShortcut({ ...base, key: 'e', metaKey: false, ctrlKey: true }, 'Linux x86_64'), 'recent');
  assert.equal(matchSearchShortcut({ ...base, key: 'e', metaKey: true, ctrlKey: false }, 'Win32'), null);
  assert.equal(matchSearchShortcut({ ...base, key: 'k', metaKey: true, ctrlKey: false }, 'MacIntel'), 'workspace');
});

test('matchComposerFocusShortcut binds / outside inputs and Cmd/Ctrl+I across fields without hijacking macOS Ctrl+I', () => {
  const base = { shiftKey: false, altKey: false, isComposing: false, defaultPrevented: false };
  assert.equal(matchComposerFocusShortcut({ ...base, key: '/', metaKey: false, ctrlKey: false }, false, 'MacIntel'), 'slash');
  assert.equal(matchComposerFocusShortcut({ ...base, key: '/', metaKey: false, ctrlKey: false }, true, 'MacIntel'), null);
  assert.equal(matchComposerFocusShortcut({ ...base, key: 'i', metaKey: true, ctrlKey: false }, true, 'MacIntel'), 'modifier');
  assert.equal(matchComposerFocusShortcut({ ...base, key: 'i', metaKey: false, ctrlKey: true }, false, 'MacIntel'), null);
  assert.equal(matchComposerFocusShortcut({ ...base, key: 'i', metaKey: false, ctrlKey: true }, true, 'Linux x86_64'), 'modifier');
});

test('Inbox search routes approval and report queries to their respective tabs', () => {
  const items = buildWorkspaceDestinations(sampleSnapshot());
  assert.equal(filterWorkspaceDestinations(items, 'approvals')[0]?.view, 'inbox');
  const [reports] = filterWorkspaceDestinations(items, 'scheduled reports');
  assert.equal(reports.view, 'briefings');
  assert.equal(reports.detail, 'Inbox');
});

test('Command-K finds token usage under System', () => {
  const items = buildWorkspaceDestinations(sampleSnapshot());
  for (const query of ['System Usage', 'token usage', 'token consumption', 'token history', 'token cost', 'USD']) {
    const [result] = filterWorkspaceDestinations(items, query);
    assert.equal(result.view, 'usage');
    assert.equal(result.title, 'Usage');
    assert.equal(result.detail, 'System');
  }
});

test('Command-K finds System integrations by provider even before either is enabled', () => {
  const items = buildWorkspaceDestinations(sampleSnapshot());
  for (const query of ['integrations', 'system integrations', 'GitLab settings', 'GitHub Issues', 'Jira']) {
    const [result] = filterWorkspaceDestinations(items, query);
    assert.equal(result.view, 'integrations');
    assert.equal(result.detail, 'System');
  }
});

test('Command-K finds enabled apps by name and keeps their settings under System', () => {
  const items = buildWorkspaceDestinations({
    ...sampleSnapshot(), workQueue: { enabled: ['github', 'github-pr', 'gitlab', 'jira'], items: [], errors: {} },
  });
  assert.deepEqual(filterWorkspaceDestinations(items, 'Apps').map(item => item.title), ['GitHub', 'GitLab', 'Jira']);
  for (const name of ['GitHub', 'GitLab', 'Jira']) {
    const [app] = filterWorkspaceDestinations(items, name);
    assert.equal(app.view, name.toLowerCase());
    assert.match(app.detail, /^Apps · /);
    assert.equal(filterWorkspaceDestinations(items, name + ' settings')[0].view, 'integrations');
  }
  assert.equal(filterWorkspaceDestinations(items, 'GitHub PRs')[0].detail, 'Apps · Pull Requests');
});

test('Command-K opens the GitHub Issues queue when enabled and still finds its settings', () => {
  const items = buildWorkspaceDestinations({
    ...sampleSnapshot(), workQueue: { enabled: ['github'], items: [], errors: {} },
  });
  assert.equal(filterWorkspaceDestinations(items, 'GitHub Issues')[0].view, 'github');
  assert.equal(filterWorkspaceDestinations(items, 'GitHub settings')[0].view, 'integrations');
});

test('Command-K finds pull requests and shared checks independently of GitHub Issues', () => {
  const items = buildWorkspaceDestinations({
    ...sampleSnapshot(), workQueue: { enabled: ['github-pr'], items: [], errors: {} },
  });
  for (const query of ['GitHub Pull Requests', 'PRs', 'PR review', 'Code review checks'])
    assert.equal(filterWorkspaceDestinations(items, query)[0].view, 'github-pr');
  assert.equal(filterWorkspaceDestinations(items, 'GitHub Issues')[0].view, 'integrations');
  assert.equal(filterWorkspaceDestinations(items, 'GitHub settings')[0].view, 'integrations');
});

test('Command-K lists GitHub once and directs issue and PR searches to the matching tab', () => {
  const snapshot: DashboardSnapshot = {
    ...sampleSnapshot(), workQueue: { enabled: ['github-pr', 'github', 'gitlab'], items: [], errors: {} },
  };
  const destinations = buildWorkspaceDestinations(snapshot);
  const github = destinations.filter(item => item.view === 'github' || item.view === 'github-pr');
  assert.equal(github.length, 1);
  assert.equal(github[0].title, 'GitHub');
  assert.match(github[0].detail, /Issues.*Pull Requests/);
  for (const [query, view] of [
    ['GitHub Pull Requests', 'github-pr'], ['PRs', 'github-pr'], ['PR review', 'github-pr'],
    ['GitHub', 'github'], ['GitHub Issues', 'github'], ['GitHub settings', 'integrations'],
  ]) {
    const [result] = filterWorkspaceDestinations(destinations, query);
    assert.equal(result.view, view, query);
  }
});

test('Command-K finds sessions by title, instruction, branch, regex-special query, and agent+keyword without duplicates', () => {
  const snap = sampleSnapshot();

  // Deduplicates run-1 / solo-1 and hides internal subruns
  const all = buildWorkspaceDestinations(snap, [], '');
  const sessionItems = all.filter((i) => i.view === 'runs' && i.id);
  assert.deepEqual(
    sessionItems.map((i) => i.id),
    ['run-1', 'run-2', 'solo-unlinked']
  );

  // Title keyword match
  const byTitle = filterWorkspaceDestinations(
    buildWorkspaceDestinations(snap, [], 'OAuth'),
    'OAuth'
  );
  assert.equal(byTitle[0].id, 'run-1');
  assert.equal(sessionHighlightForQuery(byTitle[0], 'OAuth'), '');

  // Body/outcome keyword match generates highlighted snippet and transcript highlight keyword
  const byBody = filterWorkspaceDestinations(
    buildWorkspaceDestinations(snap, [], 'mutex'),
    'mutex'
  );
  assert.equal(byBody[0].id, 'run-1');
  assert.match(byBody[0].snippet ?? '', /\[\[MARK\]\]mutex\[\[\/MARK\]\]/i);
  assert.equal(sessionHighlightForQuery(byBody[0], 'claude mutex'), 'mutex');

  // Multi-word agent + regex-special keyword in instruction
  const bySpecial = filterWorkspaceDestinations(
    buildWorkspaceDestinations(snap, [], 'codex api.charge(customer)'),
    'codex api.charge(customer)'
  );
  assert.equal(bySpecial[0].id, 'run-2');
  assert.match(bySpecial[0].snippet ?? '', /\[\[MARK\]\]api\.charge\(customer\)\[\[\/MARK\]\]/);

  // Unlinked solo session matched by branch keyword and mapped to project
  const byBranch = filterWorkspaceDestinations(
    buildWorkspaceDestinations(snap, [], 'ringbuffer'),
    'ringbuffer'
  );
  assert.equal(byBranch[0].id, 'solo-unlinked');
  assert.equal(byBranch[0].project, 'atlas');
});

test('Command-K merges FTS5 full-transcript hits into existing sessions and appends older indexed sessions', () => {
  const snap = sampleSnapshot();
  const ftsHits: SearchHit[] = [
    {
      kind: 'solo',
      id: 'solo-2',
      title: 'Audit billing webhook retries',
      subtitle: 'Verified idempotency key persistence',
      provider: 'codex',
      cwd: '/work/atlas',
      updatedAt: '2026-12-16T08:30:00Z',
      matchCount: 2,
      matchedTurns: [
        {
          role: 'assistant',
          turnIndex: 9,
          snippet: 'Found duplicate [[MARK]]deadletter[[/MARK]] queue consumer in worker.ts',
        },
      ],
    },
    {
      kind: 'solo',
      id: 'solo-archived-99',
      title: 'Migrate legacy feature flags',
      subtitle: 'Cleaned up old toggles',
      provider: 'claude',
      cwd: '/work/atlas',
      updatedAt: '2026-10-02T15:00:00Z',
      matchCount: 1,
      matchedTurns: [
        {
          role: 'user',
          turnIndex: 3,
          snippet: 'Check [[MARK]]deadletter[[/MARK]] fallback flag before rollout',
        },
      ],
    },
  ];

  const items = buildWorkspaceDestinations(snap, ftsHits, 'deadletter');
  const results = filterWorkspaceDestinations(items, 'deadletter');
  assert.deepEqual(
    results.map((r) => r.id),
    ['run-2', 'solo-archived-99']
  );
  assert.match(results[0].snippet ?? '', /\[\[MARK\]\]deadletter\[\[\/MARK\]\]/);
  assert.equal(results[1].project, 'atlas');
  assert.equal(sessionHighlightForQuery(results[1], 'deadletter'), 'deadletter');
});

test('the host without Goals omits its navigation and records from workspace search', () => {
  const snapshot = sampleSnapshot();
  const list = buildWorkspaceDestinations({ ...snapshot, investigationsEnabled: false });
  assert.ok(!list.some(({ view }) => view === 'goals'));
  assert.ok(list.some(({ view }) => view === 'runs'));
});

test('ticket references, URLs and titles find linked sessions independently of the prompt', () => {
  const snapshot = sampleSnapshot();
  const ticket = {
    id: 'jira-acme-9', source: 'jira' as const, reference: 'LOGIN-9', title: 'Resolve sign-in delays',
    url: 'https://acme.atlassian.net/browse/LOGIN-9',
  };
  snapshot.runs[0].ticket = ticket;
  snapshot.pipelines = [{
    id: 'pipe-1', title: 'Try two agents', projectId: 'atlas', updatedAt: snapshot.runs[0].updatedAt, ticket,
  }] as DashboardSnapshot['pipelines'];
  const destinations = buildWorkspaceDestinations(snapshot);
  for (const query of ['login-9', 'acme.atlassian.net', 'sign-in delays']) {
    const hits = filterWorkspaceDestinations(destinations, query);
    assert.deepEqual(hits.map(hit => hit.id).sort(), ['pipe-1', 'run-1']);
    assert.ok(hits.every(hit => hit.detail.includes('LOGIN-9')));
  }
});

test('Command-E follows visits across runs, pipelines and goals, skipping the active item', () => {
  const snapshot = sampleSnapshot();
  snapshot.pipelines = [{
    id: 'pipe-1', title: 'Compare fixes', projectId: 'atlas', updatedAt: snapshot.runs[0].updatedAt,
  }] as DashboardSnapshot['pipelines'];
  const visits = ['runs:solo-1', 'goals:g1', 'pipelines:pipe-1', 'runs:solo-2', 'runs:solo-1'];
  const history = visits.reduce(rememberItem, [] as string[]);
  const items = buildWorkspaceDestinations(snapshot);
  const previous = recentDestinations(items, history, 'runs:solo-1', '');
  assert.deepEqual(previous.map(item => item.id), ['run-2', 'pipe-1', 'g1']);
  const back = rememberItem(history, 'runs:solo-2');
  assert.equal(recentDestinations(items, back, 'runs:solo-2', '')[0].id, 'run-1');
  assert.equal(recentDestinations(items, back, undefined, '')[0].id, 'run-2');
});

test('Command-E filters visited items locally in visit order and skips unavailable items', () => {
  const snapshot = sampleSnapshot();
  snapshot.runs[0].title = 'Renamed session';
  const items = buildWorkspaceDestinations(snapshot);
  const keys = ['runs:missing', 'runs:solo-internal', 'runs:solo-1', 'runs:solo-2'];
  const matches = recentDestinations(items, keys, undefined, 'ATLAS session');
  assert.deepEqual(matches.map(item => item.title), ['Renamed session', 'Audit billing webhook retries']);
  assert.deepEqual(recentDestinations(items, keys, undefined, 'websocket'), []);
  assert.deepEqual(recentDestinations(items, [], undefined, ''), []);
});

test('recent history keeps the last 25 distinct items', () => {
  let keys: string[] = [];
  for (let i = 0; i < 30; i++) keys = rememberItem(keys, 'runs:' + i);
  keys = rememberItem(keys, 'runs:5');
  assert.equal(keys.length, 25);
  assert.equal(keys[0], 'runs:5');
  assert.equal(keys.at(-1), 'runs:6');
});

test('Command-K indexes unified Claim DAG hypotheses, parts, and delivered branches under Goals', () => {
  const snapshot = sampleSnapshot();
  snapshot.goalParts = {
    g1: {
      status: 'ready',
      done: 2,
      total: 2,
      working: 0,
      used: 6,
      limit: 40,
      asks: 1,
      revision: 14,
      flowName: 'Autonomous Deep Solve',
      branch: 'rodeo/goal/reduce-latency-9f8e7d6',
      items: [
        { id: 'h-cache', title: 'Cold Cache Premise', kind: 'finding', state: 'done' },
        { id: 'pool-fix', title: 'Connection Pool Warmup', state: 'done' },
      ],
    },
  };
  const destinations = buildWorkspaceDestinations(snapshot);
  const byHypothesis = filterWorkspaceDestinations(destinations, 'Cold Cache');
  assert.equal(byHypothesis[0]?.id, 'g1/parts');
  assert.match(byHypothesis[0]?.detail ?? '', /Claim Hypothesis · Reduce latency/);

  const byBranch = filterWorkspaceDestinations(destinations, 'reduce-latency-9f8e7d6');
  assert.ok(byBranch.some((item) => item.id === 'g1/parts'));
});

test('a routine is found by its name and by what it does', () => {
  const snapshot = sampleSnapshot();
  snapshot.routines = [
    { id: 'lint', projectId: 'atlas', title: 'Lint', shape: 'command', checkCommand: 'npm run lint', readings: [] },
    { id: 'review', projectId: 'all', title: 'Review', shape: 'prompt', description: 'Review open requests', readings: [] },
  ] as unknown as DashboardSnapshot['routines'];
  const items = buildWorkspaceDestinations(snapshot);
  const found = (query: string) => filterWorkspaceDestinations(items, query).filter((i) => i.view === 'routines').map((i) => i.id);
  for (const query of ['lint', 'routine lint', 'npm run lint', 'lint atlas']) assert.deepEqual(found(query), ['lint'], query);
  assert.deepEqual(found('open requests'), ['review']);
});
