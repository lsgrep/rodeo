import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { Dialog } from '@base-ui/react/dialog';
import {
  agentNames,
  initialMrReview,
  type DashboardSnapshot,
  type Project,
  type ProviderId,
  type SearchHit,
} from '@rodeo/protocol';
import { api } from '../api';
import { formatRelativeOnly } from '../utils/time';
import { WorkMark } from './ActivityMotion';
import { ProviderGlyph, RodeoIcon, type IconName } from './Icons';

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
    | 'results'
    | 'problems'
    | 'projects'
    | 'goals'
    | 'pipelines'
    | 'routines'
    | 'runs'
    | 'checks'
    | 'gitlab'
    | 'system'
    | 'usage'
    | 'logs'
    | 'upgrades';
  icon: IconName;
  provider?: ProviderId | 'shell';
  title: string;
  detail: string;
  snippet?: string;
  searchText?: string;
  matchedByFts?: boolean;
  ftsRank?: number;
  updatedAt?: string;
  highlight?: string;
  id?: string;
  sessionKey?: string;
  project?: string;
};

export function shortcutKey(
  key: string,
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
) {
  return (/Mac/i.test(platform) ? '⌘ ' : 'Ctrl ') + key.toUpperCase();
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
      title: 'Inbox',
      detail: 'Workspace · ' + shortcutKey('P', platform),
      searchText: 'Inbox Quick Launch Workspace composer waiting',
    },
    { view: 'goals', icon: 'goal', title: 'Goals', detail: 'Workspace · Problems' },
    {
      view: 'pipelines',
      icon: 'branch',
      title: 'Pipelines',
      detail: 'Workspace · Multi-agent stages & blinded judging',
      searchText: 'Pipelines multi-agent compare judge stages approve gate',
    },
    {
      view: 'runs',
      icon: 'run',
      title: 'Runs',
      detail: 'Workspace · Sessions',
      searchText: 'Runs Studio Sessions transcripts live TUI',
    },
    { view: 'system', icon: 'audit', title: 'Overview', detail: 'System' },
    {
      view: 'usage', icon: 'check', title: 'Usage', detail: 'System',
      searchText: 'System token usage consumption history input output cache agents daily monthly charts estimated costs dollars USD',
    },
    { view: 'upgrades', icon: 'spark', title: 'Upgrades', detail: 'System' },
    {
      view: 'gitlab',
      icon: 'diff',
      title: 'Merge request review checks',
      detail:
        'MR review · ' +
        (snapshot.mrReview ?? initialMrReview).checks.filter((c) => c.enabled).length +
        ' active',
    },
    { view: 'logs', icon: 'terminal', title: 'Logs', detail: 'System' },
  ];
  for (const p of snapshot.projects)
    items.push({
      view: 'projects',
      icon: 'project',
      title: p.name,
      detail: 'Project',
      id: p.id,
      project: p.id,
    });
  for (const [view, icon, kind, rows] of [
    [
      'results',
      'goal',
      'Result',
      (snapshot.goalResults ?? []).map((r) => ({
        id: r.actionId + '/' + r.id,
        projectId: r.projectId,
        title: r.verdict + ' · ' + (r.window?.end ?? r.at.slice(0, 10)) + ' · ' + r.actionTitle,
      })),
    ],
    ['problems', 'branch', 'Action', snapshot.goalActions ?? []],
    ['problems', 'branch', 'Implementation', snapshot.goalActions?.flatMap((a) => a.plans) ?? []],
    ['problems', 'branch', 'Problem', snapshot.problems ?? []],
    ['goals', 'goal', 'Goal', snapshot.goals],
    ['routines', 'routine', 'Routine', snapshot.routines],
    ['checks', 'check', 'Check', snapshot.savedChecks],
  ] as const) {
    for (const row of rows)
      items.push({
        view,
        icon,
        title: row.title,
        detail: kind + ' · ' + (projects.get(row.projectId) ?? 'All projects'),
        id: row.id,
        project: row.projectId,
      });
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
      icon: 'branch',
      title: pipe.title,
      detail: ['Pipeline', projName, pipe.strategySummary, rel].filter(Boolean).join(' · '),
      searchText: [pipe.title, pipe.objective, pipe.strategySummary, projName, 'Pipeline'].filter(Boolean).join(' '),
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
    const agentLabel = r.provider === 'shell' ? 'Ship' : agentNames[r.provider];
    const rel = formatRelativeOnly(r.updatedAt);
    const detail = ['Session', agentLabel, projName, rel].filter(Boolean).join(' · ');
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
    const agentLabel = agentNames[s.provider];
    const rel = formatRelativeOnly(s.updatedAt);
    const detail = ['Session', agentLabel, projName, rel].filter(Boolean).join(' · ');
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
    const agentLabel = hit.provider ? agentNames[hit.provider] : undefined;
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
    return items.filter(({ view }) => view !== 'goals' && view !== 'problems' && view !== 'results');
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
  const scored: { item: WorkspaceDestination; score: number; index: number; ts: number }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const haystack = (item.searchText ?? item.detail + ' ' + item.title).toLowerCase();
    const tokenMatch = tokens.every((t) => haystack.includes(t));
    if (!tokenMatch && !item.matchedByFts) continue;

    const titleLower = item.title.toLowerCase();
    const headLower = titleLower + ' ' + item.detail.toLowerCase();
    let score = 20;
    if (titleLower === q) score = 100;
    else if (titleLower.startsWith(q)) score = 85;
    else if (titleLower.includes(q)) score = 75;
    else if (tokens.every((t) => titleLower.includes(t))) score = 65;
    else if (tokens.every((t) => headLower.includes(t))) score = 50;
    else if (item.matchedByFts) score = 38;
    else score = 28;

    if (item.matchedByFts && score < 75) score += 4;

    const ts = item.updatedAt ? Date.parse(item.updatedAt) || 0 : 0;
    scored.push({ item, score, index: i, ts });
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
  provider?: ProviderId | 'shell';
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

export function WorkspaceSearch({
  snapshot,
  jump,
}: {
  snapshot: DashboardSnapshot;
  jump: (destination: WorkspaceDestination) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [ftsState, setFtsState] = useState<{ query: string; hits: SearchHit[] }>({
    query: '',
    hits: [],
  });
  const input = useRef<HTMLInputElement>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery('');
      setFtsState({ query: '', hits: [] });
    }
  };

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k' || e.isComposing || e.defaultPrevented)
        return;
      if (open) {
        e.preventDefault();
        if (!e.repeat) handleOpenChange(false);
        return;
      }
      if (
        document.querySelector('dialog[open], [aria-modal=true], .modal-backdrop') ||
        (e.target instanceof Element && e.target.closest('.xterm'))
      )
        return;
      e.preventDefault();
      if (!e.repeat) handleOpenChange(true);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [open]);

  const trimmedQuery = query.trim();
  useEffect(() => {
    if (!open || trimmedQuery.length < 2) {
      setFtsState((prev) => (prev.hits.length ? { query: '', hits: [] } : prev));
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      api
        .search({ q: trimmedQuery, hideInternal: true, limit: 25 })
        .then((res) => {
          if (active) setFtsState({ query: trimmedQuery, hits: res.hits });
        })
        .catch(() => {
          // Local session search continues to work even if FTS request fails.
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, trimmedQuery]);

  const activeFtsHits = ftsState.query === trimmedQuery ? ftsState.hits : [];
  const items = useMemo(
    () => buildWorkspaceDestinations(snapshot, activeFtsHits, trimmedQuery),
    [snapshot, activeFtsHits, trimmedQuery]
  );
  const filtered = useMemo(
    () => filterWorkspaceDestinations(items, trimmedQuery),
    [items, trimmedQuery]
  );

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger
        className="jump-trigger"
        aria-label="Jump to a page, item, or session"
        aria-keyshortcuts="Meta+K Control+K"
      >
        <RodeoIcon name="search" size={14} />
        <span>Jump to…</span>
        <kbd>{shortcutKey('K')}</kbd>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal jump-popup" initialFocus={input} aria-label="Jump to">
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
                aria-label="Search workspace and sessions"
                placeholder="Search sessions, projects, goals, routines, checks…"
              />
              <Dialog.Close aria-label="Close search">Esc</Dialog.Close>
            </div>
            <Autocomplete.Empty className="ui-empty">No matches</Autocomplete.Empty>
            <Autocomplete.List className="ui-options" aria-label="Workspace results">
              {(item: WorkspaceDestination) => (
                <Autocomplete.Item
                  className="ui-item"
                  value={item}
                  key={item.view + ':' + (item.id ?? item.title)}
                  onClick={() => {
                    const highlight = sessionHighlightForQuery(item, query);
                    handleOpenChange(false);
                    jump(highlight ? { ...item, highlight } : item);
                  }}
                >
                  {item.id && (item.view === 'goals' || item.view === 'problems') && snapshot.workSignals?.[item.id] ? (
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
          <footer aria-hidden="true">
            <kbd>↑</kbd><kbd>↓</kbd> Navigate
            <kbd>↵</kbd> Open
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
