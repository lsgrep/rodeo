import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  Clock,
  ExternalLink,
  Folder,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  memoryTerms,
  type MemoryCaptureMode,
  type MemoryLearnResult,
  type MemoryRevision as Entry,
  type Project,
} from '@rodeo/protocol';
import { jsonFetch, wsHub } from '../api';
import { Picker, projectOptions, Segments, Toggle, type Choice } from './Controls';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { RecallControl, type Recall } from './RecallControl';

type Scope = Entry['scope'];
type StatusFilter = 'approved' | 'pending' | 'archived';

const kindChoices: Choice[] = [
  { value: 'decision', label: 'Decision', detail: 'Architectural choice or trade-off' },
  { value: 'preference', label: 'Preference', detail: 'Style, workflow, or UX preference' },
  { value: 'rule', label: 'Rule', detail: 'Constraint or convention to follow' },
  { value: 'fact', label: 'Fact', detail: 'Verified repository or system fact' },
  { value: 'note', label: 'Note', detail: 'General reference note' },
];

const captureChoices: Choice<MemoryCaptureMode>[] = [
  { value: 'automatic', label: 'Auto-approve', detail: 'Learn from idle runs and reuse immediately' },
  { value: 'review', label: 'Review first', detail: 'Save learned items to Pending for approval' },
  { value: 'off', label: 'Off', detail: 'Only save memories you add manually' },
];

function url(project: string, scope: Scope, path = '') {
  return '/api/memories' + path + '?' + new URLSearchParams({ projectId: project, scope });
}
const read = (project: string, scope: Scope) => jsonFetch<Entry[]>(url(project, scope));
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const kindLabel = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

function useMemoryRefresh() {
  const [reload, refresh] = useState(0);
  useEffect(() => {
    const invalidate = () => refresh((n) => n + 1);
    const unsubscribe = wsHub.subscribe((msg) => {
      if (msg.type === 'memory.changed') invalidate();
    });
    wsHub.addEventListener('open', invalidate);
    return () => {
      unsubscribe();
      wsHub.removeEventListener('open', invalidate);
    };
  }, []);
  return { reload, refresh };
}

function KindPill({ kind }: { kind: string }) {
  return (
    <span className="mem-pill" data-kind={kind.toLowerCase()}>
      {kindLabel(kind)}
    </span>
  );
}

function SourceMeta({ item }: { item: Entry }) {
  const run = item.source?.runId;
  return (
    <div className="mem-meta-row">
      <span>{item.scope === 'personal' ? 'Personal' : 'Project'}</span>
      <span className="mem-dot" aria-hidden="true">·</span>
      <span className="mem-num">v{item.version}</span>
      <span className="mem-dot" aria-hidden="true">·</span>
      <span className="mem-num">{shortDate(item.updatedAt)}</span>
      {item.author === 'agent' && (
        <>
          <span className="mem-dot" aria-hidden="true">·</span>
          <span className="mem-learned-tag">
            <Sparkles size={11} aria-hidden="true" /> Auto-learned
          </span>
        </>
      )}
      {run && (
        <>
          <span className="mem-dot" aria-hidden="true">·</span>
          <a className="mem-source-link" href={'#runs/' + encodeURIComponent(run)}>
            Source run <ExternalLink size={11} aria-hidden="true" />
          </a>
        </>
      )}
      {item.source?.commit && (
        <>
          <span className="mem-dot" aria-hidden="true">·</span>
          <code className="mem-commit">{item.source.commit.slice(0, 8)}</code>
        </>
      )}
    </div>
  );
}

function Editor({
  project,
  initial,
  selection,
  runId,
  scope,
  close,
  saved,
  collections = [],
}: {
  project: Project;
  initial?: Entry;
  selection?: string;
  runId?: string;
  scope: Scope;
  close: () => void;
  saved: (item: Entry) => void;
  collections?: string[];
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<Scope>(initial?.scope ?? scope);
  const [kind, setKind] = useState(initial?.kind ?? 'rule');
  const [text, setText] = useState(initial?.text ?? selection ?? '');
  const [collection, setCollection] = useState(initial?.collection ?? '');
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    modal.current?.showModal();
  }, []);

  const scopeChoices: Choice<Scope>[] = [
    { value: 'project', label: project.name, icon: <Folder size={13} />, detail: 'Only tasks in this project' },
    { value: 'personal', label: 'Personal', icon: <User size={13} />, detail: 'Available across all projects' },
  ];

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    const fields = {
      text: text.trim(),
      collection: collection.trim() || undefined,
      kind,
      pinned,
    };
    setBusy(true);
    setError('');
    try {
      const result = await jsonFetch<Entry>(url(project.id, target, initial ? '/' + initial.id : ''), {
        method: initial ? 'PATCH' : 'POST',
        body: JSON.stringify(
          initial
            ? { version: initial.version, patch: fields }
            : { ...fields, source: runId ? { runId } : undefined }
        ),
      });
      saved(result);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={modal}
      className="memory-ui memory-dialog"
      aria-label={initial ? 'Edit memory' : 'New memory'}
      onCancel={close}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
    >
      <form onSubmit={onSubmit}>
        <header className="mem-dialog-head">
          <div>
            <h2>{initial ? 'Edit memory' : 'Save to Memory'}</h2>
            {runId && <small>Captured from run · {shortDate(new Date().toISOString())}</small>}
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={close}>
            <X size={14} />
          </Button>
        </header>

        <div className="mem-field">
          <label htmlFor="mem-editor-text">What should agents remember?</label>
          <Textarea
            id="mem-editor-text"
            autoFocus
            required
            maxLength={16000}
            rows={5}
            placeholder="e.g. Always use Rodeo UI primitives (Button, Picker, Segments) instead of native HTML selects."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>

        <div className="mem-field-grid">
          <div className="mem-field">
            <label>Scope</label>
            <Picker
              label="Scope"
              value={target}
              options={scopeChoices}
              disabled={!!initial}
              onChange={setTarget}
            />
          </div>
          <div className="mem-field">
            <label>Kind</label>
            <Picker label="Kind" value={kind} options={kindChoices} onChange={setKind} />
          </div>
        </div>

        <div className="mem-field">
          <label htmlFor="mem-editor-collection">Collection (optional)</label>
          <Input
            id="mem-editor-collection"
            list="memory-collections"
            placeholder="e.g. UI, Deployment, Testing"
            maxLength={80}
            value={collection}
            onChange={(e) => setCollection(e.target.value)}
          />
          <datalist id="memory-collections">
            {collections.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </datalist>
        </div>

        <div className="mem-toggle-row">
          <div>
            <strong>Prioritize in recall</strong>
            <small>Always include this memory in Quick Launch prompts for matching scope.</small>
          </div>
          <Toggle label="Prioritize in recall" checked={pinned} onChange={setPinned} />
        </div>

        {error && (
          <p className="mem-alert" role="alert">
            {error}
          </p>
        )}

        <footer className="mem-dialog-foot">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" busyLabel={busy ? 'Saving…' : false} disabled={!text.trim()}>
            Save memory
          </Button>
        </footer>
      </form>
    </dialog>
  );
}

export function SaveFromRun({
  project,
  runId,
  body,
  notify,
}: {
  project: Project;
  runId: string;
  body: React.RefObject<HTMLDivElement | null>;
  notify: (message: string) => void;
}) {
  const [selection, setSelection] = useState<string>();
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        title="Save selected transcript text to Memory"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const s = window.getSelection();
          if (
            !s?.toString().trim() ||
            !body.current?.contains(s.anchorNode) ||
            !body.current.contains(s.focusNode)
          )
            return notify('Select text in the transcript first.');
          if (s.toString().length > 16000) return notify('Select up to 16,000 characters.');
          setSelection(s.toString().trim());
        }}
      >
        <BookOpen size={14} /> Save to Memory
      </Button>
      {selection && (
        <Editor
          project={project}
          scope="project"
          runId={runId}
          selection={selection}
          close={() => setSelection(undefined)}
          saved={() => {
            setSelection(undefined);
            notify('Saved to Memory');
          }}
        />
      )}
    </>
  );
}

function History({
  item,
  restore,
  project,
}: {
  project: string;
  item: Entry;
  restore: (version: number) => void;
}) {
  const [rows, setRows] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  return (
    <details
      className="mem-history"
      onToggle={(e) => {
        if (e.currentTarget.open)
          jsonFetch<Entry[]>(url(project, item.scope, '/' + item.id + '/history'))
            .then(setRows)
            .catch((err) => setError(err.message));
      }}
    >
      <summary>
        <Clock size={13} aria-hidden="true" />
        <span>Revision history</span>
        <span className="mem-num">v{item.version}</span>
      </summary>
      {error && (
        <p className="mem-alert" role="alert">
          {error}
        </p>
      )}
      <div className="mem-history-list">
        {rows.map((r) => (
          <div className="mem-revision" key={r.version}>
            <div className="mem-revision-head">
              <SourceMeta item={r} />
              {r.version !== item.version && (
                <Button variant="outline" size="xs" onClick={() => restore(r.version)}>
                  Restore v{r.version}
                </Button>
              )}
            </div>
            <p>{r.text}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

export function MemoryLibrary({
  project,
  projects,
  onProject,
}: {
  project: Project;
  projects: Project[];
  onProject: (id: string) => void;
}) {
  const [scope, setScope] = useState<Scope>('project');
  const [items, setItems] = useState<Entry[]>();
  const [id, select] = useState('');
  const [edit, setEdit] = useState<Entry | 'new'>();
  const [error, setError] = useState('');
  const [learnNote, setLearnNote] = useState('');
  const [confirmForgetId, setConfirmForgetId] = useState<string | null>(null);
  const { reload, refresh } = useMemoryRefresh();
  const [query, search] = useState('');
  const [collection, collect] = useState('');
  const [status, filter] = useState<StatusFilter>('approved');
  const [kind, choose] = useState('');
  const [pinned, pin] = useState(false);

  const captureEndpoint = url(project.id, 'project', '/capture');
  const [captureMode, setCaptureMode] = useState<MemoryCaptureMode>('automatic');
  const [queued, setQueued] = useState(0);
  const [savingCapture, setSavingCapture] = useState(false);

  useEffect(() => {
    let active = true;
    jsonFetch<{ mode: MemoryCaptureMode; queued?: number }>(captureEndpoint)
      .then((data) => {
        if (active) {
          setCaptureMode(data.mode);
          setQueued(data.queued ?? 0);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [captureEndpoint, reload]);

  useEffect(() => {
    let active = true;
    setError('');
    read(project.id, scope)
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [scope, project.id, reload]);

  useEffect(() => {
    setConfirmForgetId(null);
  }, [id, scope, project.id]);

  async function saveCaptureMode(next: MemoryCaptureMode) {
    setSavingCapture(true);
    setError('');
    try {
      const data = await jsonFetch<{ mode: MemoryCaptureMode; queued?: number }>(captureEndpoint, {
        method: 'PUT',
        body: JSON.stringify({ mode: next }),
      });
      setCaptureMode(data.mode);
      setQueued(data.queued ?? 0);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingCapture(false);
    }
  }

  async function runLearnNow() {
    setError('');
    setLearnNote('');
    const result = await jsonFetch<MemoryLearnResult>(url(project.id, 'project', '/learn'), {
      method: 'POST',
    });
    refresh((n) => n + 1);
    const changes: string[] = [];
    if (result.added) changes.push(`+${result.added} learned`);
    if (result.updated) changes.push(`${result.updated} updated`);
    if (result.archived) changes.push(`${result.archived} archived`);
    if (!result.processed) {
      setLearnNote('No new idle sessions to reflect on yet.');
    } else if (!changes.length) {
      setLearnNote(`Reflected on ${result.processed} session${result.processed === 1 ? '' : 's'} · nothing new to save.`);
    } else {
      setLearnNote(
        `Reflected on ${result.processed} session${result.processed === 1 ? '' : 's'} · ${changes.join(', ')}.`
      );
    }
  }

  const counts = useMemo(() => {
    const all = items ?? [];
    return {
      approved: all.filter((m) => !m.archived && m.review === 'approved').length,
      pending: all.filter((m) => !m.archived && m.review === 'pending').length,
      archived: all.filter((m) => m.archived).length,
    };
  }, [items]);

  const collections = useMemo(
    () => [...new Set((items ?? []).map((m) => m.collection || '').filter(Boolean))].sort(),
    [items]
  );

  const visible = useMemo(
    () =>
      (items ?? [])
        .filter(
          (m) =>
            (!collection || m.collection === collection) &&
            (!kind || m.kind === kind) &&
            (!pinned || m.pinned) &&
            (m.archived ? 'archived' : m.review) === status &&
            [m.text, m.collection, m.kind].join(' ').toLowerCase().includes(query.trim().toLowerCase())
        )
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)
        ),
    [items, collection, kind, pinned, status, query]
  );

  const item = visible.find((m) => m.id === id) ?? visible[0];
  const original = item?.proposes && items?.find((m) => m.id === item.proposes?.id);
  const hasFilters = !!(query.trim() || collection || kind || pinned);

  function clearFilters() {
    search('');
    collect('');
    choose('');
    pin(false);
  }

  function update(next?: Entry) {
    setEdit(undefined);
    setConfirmForgetId(null);
    if (next) {
      clearFilters();
      filter(next.archived ? 'archived' : next.review);
      select(next.id);
      setScope(next.scope);
    }
    refresh((n) => n + 1);
  }

  async function mutate(action: object, forget = false) {
    if (!item) return;
    try {
      const result = await jsonFetch<Entry | undefined>(url(project.id, scope, '/' + item.id), {
        method: forget ? 'DELETE' : 'PATCH',
        body: JSON.stringify({ version: item.version, ...action }),
      });
      update(
        status === 'pending' && (result?.archived || result?.review === 'approved') ? undefined : result
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const scopeOptions: Choice<Scope>[] = [
    { value: 'project', label: project.name, icon: <Folder size={13} /> },
    { value: 'personal', label: 'Personal', icon: <User size={13} /> },
  ];

  const statusOptions: Choice<StatusFilter>[] = [
    { value: 'approved', label: `Active (${counts.approved})` },
    ...(counts.pending > 0 || status === 'pending'
      ? [{ value: 'pending' as const, label: `Pending (${counts.pending})` }]
      : []),
    { value: 'archived', label: `Archived (${counts.archived})` },
  ];

  const collectionOptions: Choice[] = [
    { value: '', label: 'All collections' },
    ...collections.map((c) => ({ value: c, label: c })),
  ];

  const kindFilterOptions: Choice[] = [{ value: '', label: 'All kinds' }, ...kindChoices];

  return (
    <div className="memory-ui view-container">
      <header className="mem-head">
        <div className="mem-head-copy">
          <h1>Memory</h1>
          <p>
            Active knowledge learned from your sessions and supplied to every task Rodeo starts.
          </p>
        </div>
        <div className="mem-head-actions">
          <Picker
            label="Project"
            value={project.id}
            options={projectOptions(projects)}
            onChange={(next) => {
              setLearnNote('');
              onProject(next);
            }}
          />
          {captureMode !== 'off' && (
            <ActionButton
              variant="outline"
              action={runLearnNow}
              busyLabel="Learning…"
              onFailure={(msg) => setError(msg)}
              title="Reflect on recent idle sessions now"
            >
              <Sparkles size={13} />
              Learn now
              {queued > 0 && <span className="mem-count-pill">{queued}</span>}
            </ActionButton>
          )}
          <Button onClick={() => setEdit('new')}>
            <Plus size={14} /> New memory
          </Button>
        </div>
      </header>

      <div className="mem-toolbar">
        <div className="mem-toolbar-group">
          <Segments
            label="Memory scope"
            value={scope}
            options={scopeOptions}
            onChange={(s) => {
              if (scope !== s) {
                setScope(s);
                clearFilters();
                filter('approved');
              }
            }}
          />
          <Segments
            label="Memory status"
            value={status}
            options={statusOptions}
            onChange={filter}
          />
        </div>
        {scope === 'project' && (
          <div className="mem-capture-inline">
            <span className="mem-capture-label">Learning</span>
            <Picker
              label="Capture mode"
              value={captureMode}
              options={captureChoices}
              disabled={savingCapture}
              onChange={(m) => void saveCaptureMode(m)}
            />
          </div>
        )}
      </div>

      <div className="mem-filters">
        <div className="mem-search">
          <Search size={14} aria-hidden="true" />
          <Input
            type="search"
            placeholder="Search memories…"
            aria-label="Search memories"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {collections.length > 0 && (
          <Picker
            label="Collection"
            value={collection}
            options={collectionOptions}
            onChange={collect}
          />
        )}
        <Picker label="Kind" value={kind} options={kindFilterOptions} onChange={choose} />
        <Button
          variant={pinned ? 'secondary' : 'outline'}
          aria-pressed={pinned}
          onClick={() => pin(!pinned)}
        >
          <Pin size={13} /> Pinned
        </Button>
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Reset
          </Button>
        )}
      </div>

      {learnNote && (
        <div className="mem-banner" role="status">
          <Sparkles size={13} aria-hidden="true" />
          <span>{learnNote}</span>
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setLearnNote('')}>
            <X size={12} />
          </Button>
        </div>
      )}

      {error && (
        <div className="mem-alert" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="xs" onClick={() => refresh((n) => n + 1)}>
            Reload
          </Button>
        </div>
      )}

      {!items ? (
        !error && <div className="mem-loading" role="status">Loading memories…</div>
      ) : !item ? (
        <div className="mem-empty">
          <BookOpen size={24} aria-hidden="true" />
          <h2>
            {status === 'pending' && !counts.pending
              ? 'All caught up'
              : hasFilters
                ? 'No matching memories'
                : status === 'archived'
                  ? 'No archived memories'
                  : 'No memories yet'}
          </h2>
          <p>
            {hasFilters
              ? 'Try clearing your search or filters.'
              : 'Rodeo learns decisions, preferences, and project facts when sessions finish — or add one manually.'}
          </p>
          <div className="mem-empty-actions">
            {hasFilters ? (
              <Button variant="outline" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : (
              <>
                <Button onClick={() => setEdit('new')}>
                  <Plus size={14} /> New memory
                </Button>
                {captureMode !== 'off' && (
                  <ActionButton
                    variant="outline"
                    action={runLearnNow}
                    busyLabel="Learning…"
                    onFailure={(msg) => setError(msg)}
                  >
                    <Sparkles size={13} /> Learn from recent runs
                  </ActionButton>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="mem-grid">
          <div className="mem-list" role="listbox" aria-label="Memories">
            {visible.map((m) => (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={m.id === item.id}
                className="mem-card"
                data-active={m.id === item.id || undefined}
                onClick={() => select(m.id)}
              >
                <div className="mem-card-top">
                  <KindPill kind={m.kind} />
                  {m.pinned && <Pin size={11} className="mem-pin-icon" aria-label="Pinned" />}
                  {m.author === 'agent' && (
                    <Sparkles size={11} className="mem-auto-icon" aria-label="Auto-learned" />
                  )}
                  <span className="mem-card-date mem-num">{shortDate(m.updatedAt)}</span>
                </div>
                <div className="mem-card-text">{m.text}</div>
                {m.collection && <span className="mem-collection-tag">{m.collection}</span>}
              </button>
            ))}
          </div>

          <article className="mem-detail" key={item.id}>
            <div className="mem-detail-head">
              <div className="mem-detail-badges">
                <KindPill kind={item.kind} />
                {item.collection && <span className="mem-collection-tag">{item.collection}</span>}
                {item.pinned && (
                  <span className="mem-pill" data-kind="pinned">
                    <Pin size={10} aria-hidden="true" /> Pinned
                  </span>
                )}
                {status !== 'approved' && (
                  <span className="mem-pill" data-kind={status}>
                    {kindLabel(status)}
                  </span>
                )}
              </div>
              <SourceMeta item={item} />
            </div>

            <div className="mem-detail-body">{item.text}</div>
            {item.proposes && (
              <p className="mem-meta-row">
                {item.proposes.archive
                  ? 'Suggested: archive this memory.'
                  : `Suggested replacement for: ${original?.text ?? 'a memory that is no longer here'}`}
              </p>
            )}

            <div className="mem-detail-actions">
              {status === 'pending' && (
                <Button onClick={() => void mutate({ patch: { review: 'approved' } })}>
                  <Check size={13} /> Approve
                </Button>
              )}
              <Button variant="outline" onClick={() => setEdit(item)}>
                <Pencil size={13} /> Edit
              </Button>
              {!item.proposes && (
                <Button
                  variant={item.pinned ? 'secondary' : 'outline'}
                  onClick={() => void mutate({ patch: { pinned: !item.pinned } })}
                >
                  {item.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                  {item.pinned ? 'Unpin' : 'Pin'}
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => void mutate({ patch: { archived: !item.archived } })}
              >
                {item.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                {item.proposes ? 'Dismiss' : item.archived ? 'Restore' : 'Archive'}
              </Button>
              <div className="mem-detail-spacer" />
              {confirmForgetId === item.id ? (
                <div className="mem-confirm-inline">
                  <span>Forget permanently?</span>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void mutate({ confirm: true }, true)}
                  >
                    Confirm
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setConfirmForgetId(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  className="mem-forget-btn"
                  onClick={() => setConfirmForgetId(item.id)}
                >
                  <Trash2 size={13} /> Forget
                </Button>
              )}
            </div>

            <History
              key={item.version}
              item={item}
              project={project.id}
              restore={(restore) => void mutate({ restore })}
            />
          </article>
        </div>
      )}

      {edit && (
        <Editor
          initial={edit === 'new' ? undefined : edit}
          project={project}
          scope={scope}
          collections={collections}
          close={() => setEdit(undefined)}
          saved={update}
        />
      )}
    </div>
  );
}

export function useRecall(
  project: string,
  task: string,
  active: boolean,
  sending: boolean,
  manage: () => void
) {
  const { reload, refresh } = useMemoryRefresh();
  const [enabled, enable] = useState(true);
  const [open, expand] = useState(false);
  const [excluded, exclude] = useState<string[]>([]);
  function reset() {
    enable(true);
    expand(false);
    exclude([]);
  }
  useEffect(reset, [project]);

  // Share the debounced lookup with submit, including Enter before the timer
  // fires. Only the matching terms leave the draft, never attached content.
  const terms = [...memoryTerms(task)].join(' ');
  const lookup = useMemo(() => {
    if (!project || !active || !enabled) return;
    let pending: Promise<Recall> | undefined;
    return () =>
      (pending ??= jsonFetch<Recall>(url(project, 'project', '/recall'), {
        method: 'POST',
        body: JSON.stringify({ task: terms }),
        signal: AbortSignal.timeout(5000),
      }));
  }, [project, active, enabled, terms, reload]);
  const [preview, setPreview] = useState<{
    lookup: typeof lookup;
    project: string;
    data?: Recall;
    error?: string;
  }>();
  useEffect(() => {
    if (!lookup) return;
    let live = true;
    const timer = window.setTimeout(() => {
      lookup()
        .then((data) => {
          if (live) setPreview({ lookup, project, data });
        })
        .catch(() => {
          if (live)
            setPreview({ lookup, project, error: 'Memory unavailable. This task will run without it.' });
        });
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [lookup]);
  const included = (rows: Entry[]) => rows.filter((m) => !excluded.includes(m.id));
  async function selection() {
    if (!project) return;
    if (!enabled) return [];
    if (!lookup) return;
    const result = await lookup().catch(() => undefined);
    // Nothing matched, so there is nothing to confirm. Agents can still search the notes themselves.
    if (result && !result.rows.length) return;
    return included(result?.rows ?? []).map(({ id, version, scope }) => ({ id, version, scope }));
  }
  // Keep the last answer on screen while the next lookup runs, so the trigger does not flicker as you type.
  const shown = preview?.project === project ? preview : undefined;
  const control = project && (
    <RecallControl
      enabled={enabled}
      open={open}
      busy={!!lookup && preview?.lookup !== lookup}
      sending={sending}
      data={shown?.data}
      error={shown?.error}
      excluded={excluded}
      onOpen={expand}
      onEnable={enable}
      onExclude={exclude}
      onRefresh={() => refresh((n) => n + 1)}
      onManage={manage}
    />
  );
  const selectedCount = !lookup ? 0 : preview?.lookup === lookup && preview.data ? included(preview.data.rows).length : undefined;
  const current = lookup && preview?.lookup === lookup ? preview : undefined;
  const review = {
    enabled, sending, excluded, available: !!project,
    rows: current?.data?.rows, error: current?.error,
    onEnable: enable, onExclude: exclude, onRefresh: () => refresh((n) => n + 1),
  };
  return { control, reset, selection, selectedCount, review };
}
