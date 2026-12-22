import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DashboardSnapshot, SearchHit } from '@rodeo/protocol';
import {
  buildWorkspaceDestinations,
  filterWorkspaceDestinations,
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
        ciBranches: ['main'],
        ciStatus: 'passing',
        dataSources: [],
        shipCommands: [],
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ],
    goals: [{ id: 'g1', projectId: 'atlas', title: 'Reduce latency' } as any],
    routines: [],
    savedChecks: [],
    inbox: [],
    approvals: [],
    playbooks: [],
    monitors: [],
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

test('Command-K finds System usage by token and cost keywords', () => {
  const items = buildWorkspaceDestinations(sampleSnapshot());
  for (const query of ['System Usage', 'token history', 'token cost', 'USD']) {
    assert.equal(filterWorkspaceDestinations(items, query)[0].view, 'usage');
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
  assert.ok(!list.some(({ view }) => ['goals', 'problems', 'results'].includes(view)));
  assert.ok(list.some(({ view }) => view === 'runs'));
});
