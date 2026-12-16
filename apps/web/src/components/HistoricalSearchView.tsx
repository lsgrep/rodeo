import { ActionButton, Button } from './ui/button';
import { Orbit } from './ActivityMotion';
import { Input } from './ui/input';
import { Picker } from './Controls';
import React, { useCallback, useEffect, useState } from 'react';
import type { ProviderId, SearchHit, SearchStats, SessionSortMode } from '@rodeo/protocol';
import { api } from '../api';
import { formatRelativeAndDate } from '../utils/time';
import { ProviderTag, RodeoIcon } from './Icons';

export function renderHighlightedSnippet(snippet: string): React.ReactNode {
  if (!snippet) return null;
  const parts = snippet.split(/(\[\[MARK\]\][\s\S]*?\[\[\/MARK\]\])/g);
  return parts.map((part, i) => {
    if (part.startsWith('[[MARK]]') && part.endsWith('[[/MARK]]')) {
      const inner = part.slice(8, -9);
      return (
        <mark key={i} className="hl-mark">
          {inner}
        </mark>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function buildResumeCliCommand(hit: SearchHit): string | null {
  if (!hit.provider || !hit.nativeId) return null;
  const cdPart = hit.cwd ? `cd "${hit.cwd}" && ` : '';
  if (hit.provider === 'claude') return `${cdPart}claude --resume ${hit.nativeId}`;
  if (hit.provider === 'codex') return `${cdPart}codex resume ${hit.nativeId}`;
  return `${cdPart}agy --resume ${hit.nativeId}`;
}

interface HistoricalSearchViewProps {
  initialQuery?: string;
  activeProjectFilter?: string;
  onOpenTranscript: (hit: SearchHit, searchKeyword: string) => void;
  onResumePty: (hit: SearchHit) => void;
  onPromoteToRoutine?: (hit: SearchHit) => void;
  onToast: (msg: string) => void;
}

export function HistoricalSearchView({
  initialQuery = '',
  activeProjectFilter = '',
  onOpenTranscript,
  onResumePty,
  onPromoteToRoutine,
  onToast,
}: HistoricalSearchViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [provider, setProvider] = useState<'all' | ProviderId | 'swarm'>('all');
  const [role, setRole] = useState<'all' | 'user' | 'assistant' | 'tool'>('all');
  const [sortMode, setSortMode] = useState<SessionSortMode>('latest_activity');
  const [repoFilter, setRepoFilter] = useState(activeProjectFilter);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [stats, setStats] = useState<SearchStats | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialQuery) setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setRepoFilter(activeProjectFilter);
  }, [activeProjectFilter]);

  const runSearch = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.search({
        q: query,
        provider: provider === 'all' ? undefined : provider,
        role: role === 'all' ? undefined : role,
        repo: repoFilter.trim() || undefined,
        sort: sortMode,
        hideInternal: true,
        limit: 50,
      });
      setHits(res.hits);
      setStats(res.stats);
    } catch (err: any) {
      onToast(`Search error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, [query, provider, role, repoFilter, sortMode, onToast]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void runSearch();
    }, 180);
    return () => window.clearTimeout(t);
  }, [runSearch]);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="search" size={19} style={{ color: 'var(--accent-bright)' }} />
            <span>Instruction History</span>
          </h2>
          <p className="page-sub">
            Full-text FTS5 index across{' '}
            <strong>{stats?.indexedSessions?.toLocaleString() || '…'}</strong> sessions and{' '}
            <strong>{stats?.indexedTurns?.toLocaleString() || '…'}</strong> turns. Open any past
            run, resume its live TUI, or save a repeated prompt as a Routine.
          </p>
        </div>
        <ActionButton
          variant="outline" size="sm"
          onFailure={onToast}
          busyLabel="Rescanning…"
          action={async () => {
            await api.rescanDisk();
            await runSearch();
            onToast('Transcript index updated');
          }}
        >
          <RodeoIcon name="refresh" size={14} /> Rescan Disk
        </ActionButton>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search across all past instructions, diffs, branches, and tool calls…"
            style={{ flex: 1, minWidth: 260, padding: '9px 13px', fontSize: 13 }}
          />
          <Input
            value={repoFilter}
            onChange={(e) => setRepoFilter(e.target.value)}
            placeholder="Filter folder / repo…"
            className="mono"
            style={{ width: 210, fontSize: 12 }}
          />
          <Picker
            value={sortMode}
            onChange={(next) => setSortMode(next as SessionSortMode)}
            label="Sort history"
            className="inline-picker"
            options={[
              { value: 'latest_activity', label: 'Latest activity' },
              { value: 'recent_used', label: 'Recently used' },
              { value: 'relevance', label: 'Keyword relevance' },
              { value: 'oldest', label: 'Oldest first' },
            ]}
          />
          {query && (
            <Button variant="ghost" size="sm" onClick={() => setQuery('')}>
              Clear
            </Button>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 11,
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
            {(
              [
                ['all', 'All Agents'],
                ['claude', 'Claude'],
                ['codex', 'Codex'],
                ['agy', 'Antigravity'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                className={`filter-chip ${provider === k ? 'active' : ''}`}
                onClick={() => setProvider(k)}
              >
                {lbl}
              </button>
            ))}

            <span className="meta-dot" style={{ margin: '0 4px' }}>
              ·
            </span>

            {(
              [
                ['all', 'All Turns'],
                ['user', 'My Instructions'],
                ['assistant', 'Replies'],
                ['tool', 'Tools'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                className={`filter-chip ${role === k ? 'active' : ''}`}
                onClick={() => setRole(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="section-bar" style={{ marginTop: 6 }}>
        <span className="section-title">
          {loading
            ? <><Orbit /> Searching transcripts…</>
            : query.trim()
              ? `${hits.length} sessions matching "${query}"`
              : `Recent Indexed Sessions (${hits.length})`}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {hits.map((hit) => {
          const resumeCmd = buildResumeCliCommand(hit);
          return (
            <div className="card" key={`${hit.kind}-${hit.id}`}>
              <div className="card-top" style={{ marginBottom: 6 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="meta-inline" style={{ marginBottom: 4, flexWrap: 'wrap' }}>
                    {hit.provider && <ProviderTag provider={hit.provider} />}
                    {hit.gitBranch && (
                      <span className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <RodeoIcon name="branch" size={13} /> {hit.gitBranch}
                      </span>
                    )}
                    {hit.cwd && (
                      <>
                        <span className="meta-dot">·</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {hit.cwd}
                        </span>
                      </>
                    )}
                    {hit.updatedAt && (
                      <>
                        <span className="meta-dot">·</span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {formatRelativeAndDate(hit.updatedAt)}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="card-title">{hit.title}</div>
                </div>

                <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                  {onPromoteToRoutine && (
                    <Button variant="outline" size="sm" onClick={() => onPromoteToRoutine(hit)}>
                      <RodeoIcon name="routine" size={13} /> Save as Routine
                    </Button>
                  )}
                  {hit.provider && (
                    <Button variant="outline" size="sm" onClick={() => onResumePty(hit)}>
                      <RodeoIcon name="terminal" size={13} /> Live TUI
                    </Button>
                  )}
                  {resumeCmd && (
                    <Button
                      variant="ghost" size="sm"
                      title={resumeCmd}
                      onClick={() => {
                        void navigator.clipboard.writeText(resumeCmd);
                        onToast('Copied resume command');
                      }}
                    >
                      Copy CLI
                    </Button>
                  )}
                  <Button
                    variant="default" size="sm"
                    onClick={() => onOpenTranscript(hit, query.trim())}
                  >
                    Open <RodeoIcon name="arrowRight" size={13} />
                  </Button>
                </div>
              </div>

              {hit.matchedTurns.length > 0 ? (
                <div>
                  {hit.matchedTurns.map((t, idx) => (
                    <div key={idx} className={`search-turn-box role-${t.role}`}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 10.5,
                          color: 'var(--text-muted)',
                          marginBottom: 3,
                          fontWeight: 600,
                        }}
                      >
                        <span>
                          {t.role === 'user'
                            ? 'Instruction'
                            : t.role === 'tool'
                              ? 'Tool / Command'
                              : 'Agent Reply'}{' '}
                          · Turn #{t.turnIndex}
                        </span>
                        {t.createdAt && (
                          <span className="mono">{formatRelativeAndDate(t.createdAt)}</span>
                        )}
                      </div>
                      <div style={{ color: 'var(--text-primary)', lineHeight: 1.5 }}>
                        {renderHighlightedSnippet(t.snippet)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="card-desc">{hit.subtitle}</p>
              )}
            </div>
          );
        })}

        {!loading && hits.length === 0 && (
          <div className="card" style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>
            No indexed sessions matched <strong>"{query}"</strong> with current filters.
          </div>
        )}
      </div>
    </div>
  );
}
