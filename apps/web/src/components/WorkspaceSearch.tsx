import { uiText } from '../workspaceText';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { Dialog } from '@base-ui/react/dialog';
import {
  agentName,
  initialMrReview,
  type DashboardSnapshot,
  type IntegrationId,
  type Project,
  type RunProvider,
  type SearchHit,
} from '@rodeo/protocol';
import { api } from '../api';
import { githubTabs, ticketSearchText, workApps } from '../workQueue';
import { formatRelativeOnly } from '../utils/time';
import { WorkMark } from './ActivityMotion';
import { ProviderGlyph, RodeoIcon, type IconName } from './Icons';
import { subtitle } from './routineText';
import { Button } from './ui/button';

function renderHighlightedSnippet(snippet: string): ReactNode {
  if (!snippet) return null;
  const parts = snippet.split(/(\[\[MARK\]\][\s\S]*?\[\[\/MARK\]\])/g);
  return parts.map((part, i) => {
    if (part.startsWith('[[MARK]]') && part.endsWith('[[/MARK]]')) {
      return (
        <mark key={i} className="hl-mark">
          {part.slice(8, -9)}
        </mark>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export type WorkspaceDestination = {
  view:
    | 'inbox'
    | 'briefings'
    | 'memory'
    | 'projects'
    | 'goals'
    | 'pipelines'
    | 'routines'
    | 'runs'
    | IntegrationId
    | 'system'
    | 'usage'
    | 'integrations'
    | 'logs'
    | 'upgrades';
  icon: IconName;
  provider?: RunProvider | 'shell';
  title: string;
  detail: string;
  snippet?: string;
  searchText?: string;
  githubPulls?: boolean;
  matchedByFts?: boolean;
  ftsRank?: number;
  updatedAt?: string;
  highlight?: string;
  id?: string;
  sessionKey?: string;
  project?: string;
};

export function isMacPlatform(
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
) {
  return /Mac/i.test(platform);
}

export function shortcutKey(
  key: string,
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
) {
  return (isMacPlatform(platform) ? '⌘ ' : 'Ctrl ') + key.toUpperCase();
}

export function matchSearchShortcut(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'defaultPrevented'>,
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
): SearchMode | null {
  if (e.isComposing || e.defaultPrevented) return null;
  const key = e.key.toLowerCase();
  if (key === 'k') {
    return e.metaKey || e.ctrlKey ? 'workspace' : null;
  }
  if (key === 'e' && !e.shiftKey && !e.altKey) {
    const recentMod = isMacPlatform(platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    return recentMod ? 'recent' : null;
  }
  return null;
}

export function matchComposerFocusShortcut(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'defaultPrevented'>,
  editable: boolean,
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
): 'modifier' | 'slash' | null {
  if (e.isComposing || e.defaultPrevented || e.shiftKey || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === 'i') {
    const mod = isMacPlatform(platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    return mod ? 'modifier' : null;
  }
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !editable) {
    return 'slash';
  }
  return null;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchProjectIdForPath(cwd: string | undefined, projects: Project[]): string | undefined {
  if (!cwd) return undefined;
  for (const p of projects) {
    if (p.repos.some((repo) => cwd === repo || cwd.startsWith(repo + '/'))) {
      return p.id;
    }
  }
  return undefined;
}

function buildLocalSnippet(text: string | undefined, tokens: string[]): string | undefined {
  if (!text || !tokens.length) return undefined;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const matched = tokens.filter((t) => lower.includes(t));
  if (!matched.length) return undefined;
  const firstIdx = lower.indexOf(matched[0]);
  const start = Math.max(0, firstIdx - 28);
  const end = Math.min(clean.length, firstIdx + 84);
  let excerpt = (start > 0 ? '… ' : '') + clean.slice(start, end) + (end < clean.length ? ' …' : '');
  const pattern = new RegExp(
    `(${matched.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|')})`,
    'gi'
  );
  excerpt = excerpt.replace(pattern, '[[MARK]]$1[[/MARK]]');
  return excerpt;
}

export function sessionHighlightForQuery(item: WorkspaceDestination, query: string): string {
  if (item.view !== 'runs' || !item.id) return '';
  const trimmed = query.trim();
  if (!trimmed) return '';
  const head = (item.title + ' ' + item.detail).toLowerCase();
  const bodyTokens = trimmed
    .split(/\s+/)
    .filter((token) => token && !head.includes(token.toLowerCase()));
  return bodyTokens.join(' ');
}

export function buildWorkspaceDestinations(
  snapshot: DashboardSnapshot,
  ftsHits: SearchHit[] = [],
  activeQuery = '',
  platform?: string
): WorkspaceDestination[] {
  const projects = new Map(snapshot.projects.map((p) => [p.id, p.name]));
  const tokens = activeQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items: WorkspaceDestination[] = [
    {
      view: 'inbox',
      icon: 'inbox',
      title: uiText('Inbox'),
      detail: 'Workspace · ' + shortcutKey('P', platform),
      searchText: 'Inbox Quick Launch Workspace composer waiting actions approvals alerts',
    },
    {
      view: 'briefings',
      icon: 'audit',
      title: uiText('Briefings'),
      detail: uiText('Inbox'),
      searchText: 'Briefings scheduled routine reports',
    },
    { view: 'goals', icon: 'goal', title: uiText('Goals'), detail: uiText('Workspace · Problems') },
    {
      view: 'pipelines',
      icon: 'pipeline',
      title: uiText('Pipelines'),
      detail: uiText('Workspace · Multi-agent stages & blinded judging'),
      searchText: 'Pipelines multi-agent compare judge stages approve gate',
    },
    {
      view: 'runs',
      icon: 'run',
      title: uiText('Runs'),
      detail: uiText('Workspace · Sessions'),
      searchText: 'Runs Studio Sessions transcripts live TUI',
    },
    { view: 'system', icon: 'audit', title: uiText('Overview'), detail: uiText('System') },
    {
      view: 'usage', icon: 'check', title: uiText('Usage'), detail: uiText('System'),
      searchText: 'System token usage consumption history input output cache agents daily monthly charts estimated costs dollars USD',
    },
    {
      view: 'integrations',
      icon: 'plug',
      title: uiText('Integrations'),
      detail: uiText('System'),
      searchText: 'System Integrations settings GitLab GitHub Issues Pull Requests PRs Jira',
    },
    { view: 'upgrades', icon: 'spark', title: uiText('Upgrades'), detail: uiText('System') },
    {
      view: snapshot.workQueue?.enabled.includes('github-pr') && !snapshot.workQueue.enabled.includes('gitlab') ? 'github-pr' : 'gitlab',
      icon: 'diff',
      title: uiText('Code review checks'),
      searchText: 'Code review checks MR merge request PR pull request',
      detail:
        'GitLab and GitHub · ' +
        (snapshot.mrReview ?? initialMrReview).checks.filter((c) => c.enabled).length +
        ' active',
    },
    { view: 'logs', icon: 'terminal', title: uiText('Logs'), detail: uiText('System') },
  ];
  const github = githubTabs.filter(tab => snapshot.workQueue?.enabled.includes(tab.source));
  if (github.length) {
    const pulls = github.some(tab => tab.source === 'github-pr');
    const labels = github.map(tab => tab.label).join(' · ');
    items.push({
      view: github[0].source, ...workApps.github, detail: `Apps · ${labels}`, githubPulls: pulls,
      searchText: `Apps GitHub ${labels}` + (pulls ? ' PRs code review checks' : ''),
    });
  }
  if (snapshot.workQueue?.enabled.includes('gitlab')) {
    items.push({ view: 'gitlab', ...workApps.gitlab, detail: uiText('Apps · Merge Requests') });
  }
  if (snapshot.workQueue?.enabled.includes('jira')) {
    items.push({ view: 'jira', ...workApps.jira, detail: uiText('Apps · Issues') });
  }
  for (const p of snapshot.projects)
    items.push({
      view: 'projects',
      icon: 'project',
      title: p.name,
      detail: uiText('Project'),
      id: p.id,
      project: p.id,
    });
  for (const row of snapshot.goals) {
    items.push({
      view: 'goals',
      icon: 'goal',
      title: row.title,
      detail: 'Goal · ' + (projects.get(row.projectId) ?? 'All projects'),
      id: row.id,
      project: row.projectId,
    });
  }

  for (const r of snapshot.routines) {
    const detail = 'Routine · ' + (projects.get(r.projectId) ?? 'All projects');
    items.push({
      view: 'routines',
      icon: 'routine',
      title: r.title,
      detail,
      searchText: [r.title, detail, subtitle(r)].filter(Boolean).join(' '),
      id: r.id,
      project: r.projectId,
    });
  }

  // Index unified Claim DAG nodes (hypotheses, parts, delivered branches) for Cmd+K search.
  if (snapshot.goalParts) {
    const goalById = new Map(snapshot.goals.map((g) => [g.id, g]));
    for (const [gId, summary] of Object.entries(snapshot.goalParts)) {
      const g = goalById.get(gId);
      if (!g) continue;
      const projName = projects.get(g.projectId) ?? 'All projects';
      for (const claim of summary.items ?? []) {
        const kindLabel =
          claim.kind === 'finding'
            ? 'Claim Hypothesis'
            : claim.kind === 'effect'
              ? 'External Step'
              : 'Goal Part';
        items.push({
          view: 'goals',
          icon: 'goal',
          title: claim.title,
          detail: [kindLabel, g.title, projName].filter(Boolean).join(' · '),
          searchText: [claim.title, kindLabel, g.title, summary.flowName, summary.branch, projName]
            .filter(Boolean)
            .join(' '),
          id: `${gId}/parts`,
          project: g.projectId,
        });
      }
    }
  }

  const ftsById = new Map<string, { hit: SearchHit; rank: number }>();
  for (const [idx, hit] of ftsHits.entries()) {
    if (hit.kind === 'solo' && !hit.isInternalSubrun) {
      ftsById.set(hit.id, { hit, rank: idx });
    }
  }

  for (const pipe of snapshot.pipelines ?? []) {
    const projName = projects.get(pipe.projectId) ?? 'All projects';
    const rel = formatRelativeOnly(pipe.updatedAt);
    items.push({
      view: 'pipelines',
      icon: 'pipeline',
      title: pipe.title,
      detail: ['Pipeline', projName, pipe.ticket?.reference, pipe.strategySummary, rel].filter(Boolean).join(' · '),
      searchText: [pipe.title, pipe.objective, pipe.strategySummary, ticketSearchText(pipe.ticket), projName, 'Pipeline'].filter(Boolean).join(' '),
      updatedAt: pipe.updatedAt,
      id: pipe.id,
      project: pipe.projectId,
    });
  }

  const seenSessionKeys = new Set<string>();
  for (const r of snapshot.runs ?? []) {
    if (r.sessionKind === 'pipeline') continue;
    const sessionKey = r.sessionId || r.id;
    if (seenSessionKeys.has(sessionKey)) continue;
    seenSessionKeys.add(sessionKey);
    seenSessionKeys.add(r.id);

    const fts = ftsById.get(sessionKey) || ftsById.get(r.id);
    const projName =
      projects.get(r.projectId) ||
      (r.repoPath ? r.repoPath.split('/').filter(Boolean).at(-1) : undefined);
    const agentLabel = r.provider === 'shell' ? 'Ship' : agentName(r.provider);
    const rel = formatRelativeOnly(r.updatedAt);
    const detail = ['Session', agentLabel, projName, r.ticket?.reference, rel].filter(Boolean).join(' · ');
    const headLower = (r.title + ' ' + detail).toLowerCase();
    const missingTokens = tokens.filter((t) => !headLower.includes(t));

    const snippet =
      fts?.hit.matchedTurns[0]?.snippet ||
      (missingTokens.length > 0
        ? buildLocalSnippet(
            [r.branchName, r.outcomeSummary, r.instruction].filter(Boolean).join(' · '),
            missingTokens
          )
        : undefined);

    items.push({
      view: 'runs',
      icon: r.provider === 'shell' ? 'ship' : 'run',
      provider: r.provider,
      title: r.title,
      detail,
      snippet,
      searchText: [
        r.title,
        ticketSearchText(r.ticket),
        detail,
        'Session Run',
        agentLabel,
        r.provider,
        projName,
        r.originLabel,
        r.branchName,
        r.repoPath,
        r.outcomeSummary,
        r.instruction,
        r.nativeId,
        r.id,
        r.sessionId,
      ]
        .filter(Boolean)
        .join(' '),
      matchedByFts: Boolean(fts),
      ftsRank: fts?.rank,
      updatedAt: r.updatedAt,
      id: r.id,
      sessionKey,
      project: r.projectId || undefined,
    });
  }

  for (const s of snapshot.solos ?? []) {
    if (s.isInternalSubrun || seenSessionKeys.has(s.id)) continue;
    seenSessionKeys.add(s.id);
    const fts = ftsById.get(s.id);
    const projId = matchProjectIdForPath(s.worktreePath || s.cwd, snapshot.projects);
    const projName =
      (projId && projects.get(projId)) ||
      (s.cwd ? s.cwd.split('/').filter(Boolean).at(-1) : undefined);
    const agentLabel = agentName(s.provider);
    const rel = formatRelativeOnly(s.updatedAt);
    const detail = ['Session', agentLabel, projName, s.ticket?.reference, rel].filter(Boolean).join(' · ');
    const headLower = (s.title + ' ' + detail).toLowerCase();
    const missingTokens = tokens.filter((t) => !headLower.includes(t));
    const snippet =
      fts?.hit.matchedTurns[0]?.snippet ||
      (missingTokens.length > 0
        ? buildLocalSnippet([s.branchName, s.summary].filter(Boolean).join(' · '), missingTokens)
        : undefined);

    items.push({
      view: 'runs',
      icon: 'run',
      provider: s.provider,
      title: s.title,
      detail,
      snippet,
      searchText: [
        s.title,
        ticketSearchText(s.ticket),
        detail,
        'Session Run',
        agentLabel,
        s.provider,
        projName,
        s.branchName,
        s.cwd,
        s.summary,
        s.nativeId,
        s.id,
      ]
        .filter(Boolean)
        .join(' '),
      matchedByFts: Boolean(fts),
      ftsRank: fts?.rank,
      updatedAt: s.updatedAt,
      id: s.id,
      sessionKey: s.id,
      project: projId,
    });
  }

  for (const [idx, hit] of ftsHits.entries()) {
    if (hit.kind !== 'solo' || hit.isInternalSubrun) continue;
    if (seenSessionKeys.has(hit.id)) continue;
    seenSessionKeys.add(hit.id);
    const projId = matchProjectIdForPath(hit.cwd, snapshot.projects);
    const projName =
      (projId && projects.get(projId)) ||
      (hit.cwd ? hit.cwd.split('/').filter(Boolean).at(-1) : undefined);
    const agentLabel = hit.provider ? agentName(hit.provider) : undefined;
    const rel = hit.updatedAt ? formatRelativeOnly(hit.updatedAt) : '';
    const detail = ['Session', agentLabel, projName, rel]
      .filter(Boolean)
      .join(' · ');
    items.push({
      view: 'runs',
      icon: 'run',
      provider: hit.provider,
      title: hit.title,
      detail,
      snippet: hit.matchedTurns[0]?.snippet || hit.subtitle || undefined,
      searchText: [
        hit.title,
        detail,
        'Session Run',
        agentLabel,
        hit.provider,
        projName,
        hit.gitBranch,
        hit.cwd,
        hit.subtitle,
        hit.nativeId,
        hit.id,
      ]
        .filter(Boolean)
        .join(' '),
      matchedByFts: true,
      ftsRank: idx,
      updatedAt: hit.updatedAt,
      id: hit.id,
      sessionKey: hit.id,
      project: projId,
    });
  }

  if (snapshot.investigationsEnabled === false) {
    return items.filter(({ view }) => view !== 'goals');
  }
  return items;
}

export function filterWorkspaceDestinations(
  items: WorkspaceDestination[],
  query: string,
  maxDefaultSessions = 25,
  maxResults = 60
): WorkspaceDestination[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    let sessionCount = 0;
    return items.filter((item) => {
      if (item.view === 'runs' && item.id) {
        sessionCount += 1;
        return sessionCount <= maxDefaultSessions;
      }
      return true;
    });
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const wantsPulls = /\b(prs?|pulls?|requests?|reviews?)\b/.test(q);
  const scored: { item: WorkspaceDestination; score: number; index: number; ts: number }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const haystack = (item.searchText ?? item.detail + ' ' + item.title).toLowerCase();
    const tokenMatch = tokens.every((t) => haystack.includes(t));
    if (!tokenMatch && !item.matchedByFts) continue;

    const openPulls = item.githubPulls && wantsPulls;
    const titleLower = item.title.toLowerCase();
    const headLower = titleLower + ' ' + item.detail.toLowerCase();
    let score = 20;
    if (titleLower === q) score = 100;
    else if (titleLower.startsWith(q)) score = 85;
    else if (titleLower.includes(q)) score = 75;
    else if (tokens.every((t) => titleLower.includes(t))) score = 65;
    else if (openPulls || tokens.every((t) => headLower.includes(t))) score = 50;
    else if (item.matchedByFts) score = 38;
    else score = 28;

    if (item.matchedByFts && score < 75) score += 4;

    const ts = item.updatedAt ? Date.parse(item.updatedAt) || 0 : 0;
    const destination: WorkspaceDestination = openPulls ? { ...item, view: 'github-pr', detail: uiText('Apps · Pull Requests') } : item;
    scored.push({ item: destination, score, index: i, ts });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.item.ftsRank !== undefined && b.item.ftsRank !== undefined && a.item.ftsRank !== b.item.ftsRank) {
      return a.item.ftsRank - b.item.ftsRank;
    }
    if (a.ts !== b.ts) return b.ts - a.ts;
    return a.index - b.index;
  });

  return scored.slice(0, maxResults).map((entry) => entry.item);
}

function SessionProviderGlyph({
  provider,
  fallbackIcon,
}: {
  provider?: RunProvider | 'shell';
  fallbackIcon: IconName;
}) {
  if (provider && provider !== 'shell') {
    return (
      <span className={'jump-provider-dot pt-' + provider} aria-hidden="true">
        <ProviderGlyph provider={provider} size={12} />
      </span>
    );
  }
  return <RodeoIcon name={fallbackIcon} size={16} />;
}

const recentStorageKey = 'rodeo.recentItems';
export const recentLimit = 25;

function readRecentKeys(): string[] {
  try {
    const keys = JSON.parse(sessionStorage.getItem(recentStorageKey) ?? '[]');
    if (Array.isArray(keys) && keys.every(key => typeof key === 'string')) return keys.slice(0, recentLimit);
  } catch {
    // History still works in memory when storage is unavailable.
  }
  return [];
}

export function rememberItem(keys: string[], key: string) {
  if (keys[0] === key) return keys;
  return [key, ...keys.filter(previous => previous !== key)].slice(0, recentLimit);
}

export function recentDestinations(
  items: WorkspaceDestination[],
  keys: string[],
  currentKey: string | undefined,
  query: string
) {
  const byKey = new Map<string, WorkspaceDestination>();
  for (const item of items) {
    if (item.id) byKey.set(item.view + ':' + (item.sessionKey ?? item.id), item);
  }
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  return keys.flatMap(key => {
    const item = byKey.get(key);
    if (!item || key === currentKey) return [];
    const text = (item.title + ' ' + item.detail + ' ' + item.view).toLowerCase();
    return tokens.every(token => text.includes(token)) ? [item] : [];
  });
}

type SearchMode = 'workspace' | 'recent';

export function WorkspaceSearch({
  snapshot,
  currentKey,
  olderItems,
  jump,
}: {
  snapshot: DashboardSnapshot;
  currentKey?: string;
  olderItems: WorkspaceDestination[];
  jump: (destination: WorkspaceDestination) => void;
}) {
  const [recentKeys, setRecentKeys] = useState(readRecentKeys);
  useEffect(() => {
    if (currentKey) setRecentKeys(keys => rememberItem(keys, currentKey));
  }, [currentKey]);
  useEffect(() => {
    try {
      sessionStorage.setItem(recentStorageKey, JSON.stringify(recentKeys));
    } catch {
      // Storage can be disabled.
    }
  }, [recentKeys]);

  const [mode, setMode] = useState<SearchMode | null>(null);
  const recent = mode === 'recent';
  const [query, setQuery] = useState('');
  const [ftsState, setFtsState] = useState<{ query: string; hits: SearchHit[] }>({
    query: '',
    hits: [],
  });
  const input = useRef<HTMLInputElement>(null);

  function changeMode(next: SearchMode | null) {
    setMode(next);
    setQuery('');
    setFtsState({ query: '', hits: [] });
    if (next) input.current?.focus();
  }

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      const next = matchSearchShortcut(e);
      if (!next) return;
      if (mode) {
        e.preventDefault();
        if (!e.repeat) changeMode(mode === next ? null : next);
        return;
      }
      if (
        document.querySelector('dialog[open], [aria-modal=true], .modal-backdrop') ||
        (e.target instanceof Element && e.target.closest('.xterm'))
      )
        return;
      e.preventDefault();
      if (!e.repeat) changeMode(next);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [mode]);

  const trimmedQuery = query.trim();
  useEffect(() => {
    if (mode !== 'workspace' || trimmedQuery.length < 2) {
      setFtsState((prev) => (prev.hits.length ? { query: '', hits: [] } : prev));
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .search({ q: trimmedQuery, hideInternal: true, limit: 25 }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setFtsState({ query: trimmedQuery, hits: res.hits });
        })
        .catch(() => {
          // Local session search continues to work even if FTS request fails or aborts.
        });
    }, 120);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [mode, trimmedQuery]);

  const workspaceQuery = recent ? '' : trimmedQuery;
  const baseDestinations = useMemo(
    () => (mode ? buildWorkspaceDestinations(snapshot) : []),
    [mode, snapshot]
  );
  const items = useMemo(() => {
    if (!mode) return [];
    if (recent) return [...olderItems, ...baseDestinations];
    const hits = ftsState.query === workspaceQuery ? ftsState.hits : [];
    if (!hits.length) return baseDestinations;
    return buildWorkspaceDestinations(snapshot, hits, '');
  }, [mode, snapshot, olderItems, recent, ftsState, workspaceQuery, baseDestinations]);
  const filtered = useMemo(
    () => {
      if (recent) return recentDestinations(items, recentKeys, currentKey, trimmedQuery);
      const top = filterWorkspaceDestinations(items, trimmedQuery);
      if (!workspaceQuery) return top;
      const tokens = workspaceQuery.toLowerCase().split(/\s+/).filter(Boolean);
      return top.map((item) => {
        if (item.snippet || item.view !== 'runs' || !item.searchText) return item;
        const headLower = (item.title + ' ' + item.detail).toLowerCase();
        const missing = tokens.filter((t) => !headLower.includes(t));
        if (!missing.length) return item;
        const snippet = buildLocalSnippet(item.searchText, missing);
        return snippet ? { ...item, snippet } : item;
      });
    },
    [recent, items, recentKeys, currentKey, trimmedQuery, workspaceQuery]
  );
  const label = recent ? uiText('Recent items') : uiText('Jump to');

  return (
    <Dialog.Root open={mode !== null} onOpenChange={open => changeMode(open ? 'workspace' : null)}>
      <Dialog.Trigger
        className="jump-trigger"
        aria-label={uiText('Jump to a page, item, or session')}
        aria-keyshortcuts="Meta+K Control+K"
      >
        <RodeoIcon name="search" size={14} />
        <span>{uiText('Jump to…')}</span>
        <kbd>{shortcutKey('K')}</kbd>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal jump-popup" initialFocus={input} aria-label={label}>
          <Autocomplete.Root<WorkspaceDestination>
            inline
            open
            items={items}
            filteredItems={filtered}
            value={query}
            onValueChange={(nextValue, details) => {
              if (details.reason !== 'item-press') setQuery(nextValue);
            }}
            autoHighlight="always"
            keepHighlight
            itemToStringValue={(item) => item.detail + ' ' + item.title}
          >
            <div className="ui-search">
              <RodeoIcon name="search" size={18} />
              <Autocomplete.Input
                ref={input}
                aria-label={recent ? label : uiText('Search workspace and sessions')}
                placeholder={recent ? label : uiText('Search sessions, projects, goals, routines…')}
              />
              <Dialog.Close aria-label={uiText('Close search')}>{uiText('Esc')}</Dialog.Close>
            </div>
            <Autocomplete.Empty className="ui-empty">
              {recent && !trimmedQuery ? uiText('No other recent items') : uiText('No matches')}
            </Autocomplete.Empty>
            <Autocomplete.List className="ui-options" aria-label={recent ? label : uiText('Workspace results')}>
              {(item: WorkspaceDestination) => (
                <Autocomplete.Item
                  className="ui-item"
                  value={item}
                  key={item.view + ':' + (item.id ?? item.title)}
                  onClick={() => {
                    const highlight = recent ? '' : sessionHighlightForQuery(item, query);
                    changeMode(null);
                    jump(highlight ? { ...item, highlight } : item);
                  }}
                >
                  {item.id && item.view === 'goals' && snapshot.workSignals?.[item.id] ? (
                    <WorkMark signal={snapshot.workSignals[item.id]} />
                  ) : item.view === 'runs' && item.id ? (
                    <SessionProviderGlyph provider={item.provider} fallbackIcon={item.icon} />
                  ) : (
                    <RodeoIcon name={item.icon} size={16} />
                  )}
                  <span className="ui-item-copy">
                    <span>{item.title}</span>
                    {item.snippet && (
                      <span className="jump-snippet">
                        {renderHighlightedSnippet(item.snippet)}
                      </span>
                    )}
                  </span>
                  <small>{item.detail}</small>
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Root>
          <footer>
            <kbd>↑</kbd><kbd>↓</kbd> {uiText('Navigate')}<kbd>↵</kbd> {uiText('Open')}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-auto"
              aria-keyshortcuts={recent ? 'Meta+K Control+K' : 'Meta+E Control+E'}
              onClick={() => changeMode(recent ? 'workspace' : 'recent')}
            >
              {recent ? uiText('Jump to…') : uiText('Recent items')} <kbd>{shortcutKey(recent ? 'K' : 'E')}</kbd>
            </Button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
