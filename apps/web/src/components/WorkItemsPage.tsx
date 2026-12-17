import { useEffect, useState } from 'react';
import {
  agentNames,
  initialMrReview,
  type IntegrationId,
  type MrReviewCheck,
  type MrReviewSettings,
  type ProviderId,
  type WorkItem,
  type WorkItemRun,
  type WorkQueue,
} from '@rodeo/protocol';
import { api } from '../api';
import { formatMessageTimestamp, formatRelativeOnly } from '../utils/time';
import { Segments } from './Controls';
import { RodeoIcon } from './Icons';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

type Tab = WorkItem['kind'];

const pages: Record<IntegrationId, { title: string; sub: string; tabs: { id: Tab; label: string; empty: string }[] }> = {
  gitlab: {
    title: 'Merge Requests',
    sub: 'Open GitLab merge requests that wait for your review or are assigned to you.',
    tabs: [
      { id: 'review', label: 'To review', empty: 'No merge requests wait for your review.' },
      { id: 'assigned', label: 'Assigned to me', empty: 'No open merge requests are assigned to you.' },
    ],
  },
  jira: {
    title: 'Jira',
    sub: 'Jira issues that match the filter in System → Overview → Integrations.',
    tabs: [{ id: 'issue', label: 'Issues', empty: 'No Jira issues match your filter.' }],
  },
};

const staleDays = 90;
const dayMs = 24 * 60 * 60 * 1000;

export function workItemPrompt(item: WorkItem) {
  if (item.kind === 'assigned') return `Continue this merge request: check the pipeline and review comments, then fix what is open: ${item.url}`;
  if (item.kind === 'review') return `Review this merge request and list the problems you find: ${item.url}`;
  return `Work on ${item.reference}: ${item.title}\n${item.url}`;
}

function initials(name = '?') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
}

function hue(text = '') {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

const pipelineTone: Record<string, string> = {
  success: 'ok', failed: 'bad', canceled: 'muted', skipped: 'muted', manual: 'warn',
  running: 'run', pending: 'run', created: 'run', preparing: 'run', waiting_for_resource: 'run',
};

const runLabel: Record<string, string> = {
  running: 'Reviewing…', collaborating: 'Reviewing…', ready: 'Review ready', completed: 'Review ready',
  idle: 'Review ready', awaiting_approval: 'Review waiting', error: 'Review failed', merged: 'Review ready', closed: 'Review closed',
};

function ApproveButton({ item, notify }: { item: WorkItem; notify: (message: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);
  if (item.mr?.approvedByMe)
    return <span className="mr-approved"><RodeoIcon name="checkCircle" size={13} /> Approved</span>;
  if (!confirming)
    return (
      <Button variant="outline" size="sm" className="mr-approve" onClick={() => setConfirming(true)}>
        <RodeoIcon name="checkCircle" size={13} /> Approve
      </Button>
    );
  return (
    <ActionButton
      variant="success"
      size="sm"
      busyLabel="Approving…"
      onFailure={notify}
      action={async () => {
        await api.approveMergeRequest(item.id);
        notify(`Approved ${item.project}!${item.mr?.iid} on GitLab`);
      }}
    >
      Confirm approve
    </ActionButton>
  );
}

function DismissButton({ item, notify }: { item: WorkItem; notify: (message: string) => void }) {
  return (
    <ActionButton
      variant="ghost"
      size="sm"
      className="mr-dismiss"
      title={item.dismissed ? 'Show this item again' : 'Dismiss. It comes back if it changes.'}
      aria-label={item.dismissed ? `Restore ${item.title}` : `Dismiss ${item.title}`}
      busyLabel="…"
      onFailure={notify}
      action={async () => {
        await api.dismissWorkItem(item.id, !item.dismissed);
      }}
    >
      {item.dismissed ? 'Restore' : <RodeoIcon name="close" size={13} />}
    </ActionButton>
  );
}

function MergeRequestRow({ item, notify, ask, openRun }: {
  item: WorkItem;
  notify: (message: string) => void;
  ask: (item: WorkItem) => void;
  openRun: (runId: string, tab?: 'transcript' | 'tui') => void;
}) {
  const mr = item.mr;
  const stale = Date.parse(item.updatedAt) < Date.now() - staleDays * dayMs;
  const run = item.reviewRun;
  const tone = mr?.pipeline ? pipelineTone[mr.pipeline] ?? 'muted' : undefined;
  return (
    <div className={`mr-row${stale ? ' is-stale' : ''}`}>
      <span className="mr-avatar" style={{ ['--avatar-hue' as string]: hue(item.author) }} title={item.author}>
        {initials(item.author)}
      </span>
      <div className="mr-main">
        <a className="mr-title" href={/^https?:\/\//i.test(item.url) ? item.url : undefined} target="_blank" rel="noreferrer" title={item.title}>
          {item.draft && <span className="mr-pill">Draft</span>}
          <span>{item.title}</span>
        </a>
        <div className="mr-meta">
          <span className="mr-project" title={mr?.projectPath ?? item.reference}>{item.project}</span>
          <span className="mr-iid">!{mr?.iid ?? item.reference}</span>
          {item.author && <span>{item.author}</span>}
          <span className={stale ? 'mr-old' : ''} title={formatMessageTimestamp(item.updatedAt)}>{formatRelativeOnly(item.updatedAt)}</span>
          {mr && <span className="mr-branch" title={`${mr.sourceBranch} → ${mr.targetBranch}`}>{mr.sourceBranch}</span>}
        </div>
      </div>
      <div className="mr-signals">
        {tone && (
          <span className={`mr-signal pipe-${tone}`} title={`Pipeline ${mr!.pipeline}`}>
            <i /> {mr!.pipeline}
          </span>
        )}
        {item.status && <span className="mr-signal pipe-warn">{item.status}</span>}
        {mr?.additions !== undefined && (
          <span className="mr-signal mr-diff" title={`${mr.files ?? 0} files`}>
            <b className="add">+{mr.additions}</b> <b className="del">−{mr.deletions}</b>
          </span>
        )}
        {!!mr?.comments && <span className="mr-signal" title="Comments">{mr.comments} {mr.comments === 1 ? 'comment' : 'comments'}</span>}
        {!!mr?.approvals && !mr.approvedByMe && <span className="mr-signal pipe-ok">{mr.approvals} approved</span>}
      </div>
      <div className="mr-actions">
        {item.kind === 'review' ? (
          <>
            <ActionButton
              variant={run ? 'outline' : 'default'}
              size="sm"
              busyLabel="Starting…"
              onFailure={notify}
              action={async () => {
                const { reused } = await api.reviewMergeRequest({ itemId: item.id });
                notify(reused
                  ? `Reviewing ${item.project}!${mr?.iid} again in its existing session`
                  : `Started a code review session for ${item.project}!${mr?.iid}`);
              }}
            >
              <RodeoIcon name="run" size={13} /> {run ? 'Review again' : 'Review'}
            </ActionButton>
            <ApproveButton item={item} notify={notify} />
          </>
        ) : (
          <>
            <Button variant="outline" size="sm" title="Open the inbox with a task to finish this merge request" onClick={() => ask(item)}>
              <RodeoIcon name="run" size={13} /> Continue
            </Button>
            <ActionButton
              variant="ghost"
              size="sm"
              busyLabel="Starting…"
              onFailure={notify}
              action={async () => {
                const { reused } = await api.reviewMergeRequest({ itemId: item.id });
                notify(reused
                  ? `Reviewing ${item.project}!${mr?.iid} again in its existing session`
                  : `Started a code review session for ${item.project}!${mr?.iid}`);
              }}
            >
              <RodeoIcon name="audit" size={13} /> Self-review
            </ActionButton>
          </>
        )}
        <DismissButton item={item} notify={notify} />
      </div>
      {!!item.reviewRuns?.length && <ReviewSessions runs={item.reviewRuns} openRun={openRun} />}
    </div>
  );
}

// Review runs started from this page, newest first. Open a session to read the review or continue it.
function ReviewSessions({ runs, openRun }: { runs: WorkItemRun[]; openRun: (runId: string, tab?: 'transcript' | 'tui') => void }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? runs : runs.slice(0, 1);
  return (
    <div className="mr-sessions">
      {shown.map((run, index) => (
        <div className="mr-session" key={run.runId}>
          <span className={`mr-session-status run-${run.status}`}><i />{runLabel[run.status] ?? run.status}</span>
          <span className="mr-session-meta">
            {index === 0 ? 'Latest review session' : 'Earlier review session'}
            {run.provider && <> · {run.provider}</>}
            {' · started '}<time title={formatMessageTimestamp(run.startedAt)}>{formatRelativeOnly(run.startedAt)}</time>
          </span>
          <span className="mr-session-links">
            <button type="button" onClick={() => openRun(run.runId, 'transcript')}>Open session <RodeoIcon name="arrowRight" size={11} /></button>
            <button type="button" onClick={() => openRun(run.runId, 'tui')}>Live TUI</button>
          </span>
        </div>
      ))}
      {runs.length > 1 && (
        <button type="button" className="mr-sessions-more" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show only the latest session' : `Show ${runs.length - 1} earlier ${runs.length === 2 ? 'session' : 'sessions'}`}
        </button>
      )}
    </div>
  );
}

function IssueRow({ item, ask, notify }: { item: WorkItem; ask: (item: WorkItem) => void; notify: (message: string) => void }) {
  return (
    <div className="mr-row">
      <span className="mr-avatar" style={{ ['--avatar-hue' as string]: hue(item.project) }}>{item.project.slice(0, 2)}</span>
      <div className="mr-main">
        <a className="mr-title" href={/^https?:\/\//i.test(item.url) ? item.url : undefined} target="_blank" rel="noreferrer" title={item.title}>{item.title}</a>
        <div className="mr-meta">
          <span className="mr-iid">{item.reference}</span>
          {item.author && <span>{item.author}</span>}
          <span title={formatMessageTimestamp(item.updatedAt)}>{formatRelativeOnly(item.updatedAt)}</span>
        </div>
      </div>
      <div className="mr-signals">{item.status && <span className="mr-signal">{item.status}</span>}</div>
      <div className="mr-actions">
        <Button variant="outline" size="sm" onClick={() => ask(item)}>
          <RodeoIcon name="run" size={13} /> Work on it
        </Button>
        <DismissButton item={item} notify={notify} />
      </div>
    </div>
  );
}

function slugifyCheckId(title: string, existing: MrReviewCheck[]) {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'check';
  const taken = new Set(existing.map(c => c.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function MrReviewChecksBar({
  settings,
  systemVersion,
  notify,
  refreshSnapshot,
  openUpgrade,
}: {
  settings: MrReviewSettings;
  systemVersion?: number;
  notify: (message: string) => void;
  refreshSnapshot?: () => Promise<void>;
  openUpgrade?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<MrReviewSettings>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings, systemVersion]);

  const activeCount = settings.checks.filter(c => c.enabled).length;
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const draftActive = draft.checks.filter(c => c.enabled).length;
  const valid =
    !!systemVersion &&
    draft.checks.length > 0 &&
    draftActive > 0 &&
    draft.checks.every(c => c.title.trim() && c.criteria.trim()) &&
    !!draft.replyFormat.trim();

  function updateCheck(index: number, patch: Partial<MrReviewCheck>) {
    setDraft(prev => ({
      ...prev,
      checks: prev.checks.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    }));
  }

  function addCheck() {
    setDraft(prev => {
      const id = slugifyCheckId('new-check', prev.checks);
      return {
        ...prev,
        checks: [
          ...prev.checks,
          {
            id,
            title: 'New check',
            criteria: 'Describe what the reviewer should verify and flag.',
            enabled: true,
          },
        ],
      };
    });
  }

  function removeCheck(index: number) {
    setDraft(prev => ({
      ...prev,
      checks: prev.checks.filter((_, i) => i !== index),
    }));
  }

  async function save() {
    if (!systemVersion || !valid || saving) return;
    setSaving(true);
    try {
      const cleaned: MrReviewSettings = {
        provider: draft.provider,
        replyFormat: draft.replyFormat.trim(),
        checks: draft.checks.map(c => ({
          id: c.id,
          title: c.title.trim(),
          criteria: c.criteria.trim(),
          enabled: c.enabled,
        })),
      };
      const res = await api.saveMrReview(cleaned, systemVersion);
      await refreshSnapshot?.();
      notify(`Saved MR review checks · v${res.version}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save MR review checks.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card mr-checks-bar">
      <div className="mr-checks-head">
        <div className="mr-checks-summary">
          <span className="mr-checks-label">
            <RodeoIcon name="audit" size={14} style={{ color: 'var(--accent-bright)' }} />
            <strong>Review checks</strong>
            <span className="tag-soft">
              {activeCount === settings.checks.length
                ? `${activeCount} active`
                : `${activeCount} of ${settings.checks.length} active`}
            </span>
            {settings.provider && (
              <span className="tag-soft">Via {agentNames[settings.provider]}</span>
            )}
          </span>
          <div className="mr-check-pills">
            {settings.checks.map(check => (
              <button
                key={check.id}
                type="button"
                className={`mr-check-pill${check.enabled ? '' : ' is-off'}`}
                title={`${check.title}: ${check.criteria}`}
                onClick={() => setExpanded(v => !v)}
              >
                <span className="mr-check-dot" />
                <span>{check.title}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="mr-checks-actions">
          <Button variant="ghost" size="sm" onClick={() => setExpanded(v => !v)}>
            {expanded ? 'Hide checks' : 'Edit checks'}
          </Button>
          {openUpgrade && (
            <Button
              variant="outline"
              size="sm"
              title="Evolve MR review checks with natural language in System Upgrades"
              onClick={openUpgrade}
            >
              <RodeoIcon name="spark" size={13} /> Upgrade checks
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mr-checks-editor">
          <div className="mr-checks-list">
            {draft.checks.map((check, index) => (
              <div key={check.id} className={`mr-check-card${check.enabled ? '' : ' is-off'}`}>
                <div className="mr-check-card-top">
                  <label className="mr-check-toggle">
                    <input
                      type="checkbox"
                      checked={check.enabled}
                      onChange={e => updateCheck(index, { enabled: e.target.checked })}
                    />
                    <span>#{index + 1}</span>
                  </label>
                  <Input
                    value={check.title}
                    onChange={e => updateCheck(index, { title: e.target.value })}
                    placeholder="Check title (e.g. Naming & Scope Fit)"
                    aria-label={`Check ${index + 1} title`}
                  />
                  {draft.checks.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      title="Remove check"
                      aria-label={`Remove ${check.title}`}
                      onClick={() => removeCheck(index)}
                    >
                      <RodeoIcon name="close" size={13} />
                    </Button>
                  )}
                </div>
                <Textarea
                  rows={2}
                  value={check.criteria}
                  onChange={e => updateCheck(index, { criteria: e.target.value })}
                  placeholder="What to check and flag during MR review"
                  aria-label={`Check ${index + 1} criteria`}
                />
              </div>
            ))}
          </div>

          <div className="mr-checks-meta-row">
            <Button variant="outline" size="sm" onClick={addCheck}>
              <RodeoIcon name="plus" size={13} /> Add check
            </Button>
            <label className="mr-checks-provider">
              <span>Review agent</span>
              <select
                value={draft.provider}
                onChange={e =>
                  setDraft(prev => ({ ...prev, provider: e.target.value as ProviderId | '' }))
                }
              >
                <option value="">Workspace default</option>
                {(Object.keys(agentNames) as ProviderId[]).map(id => (
                  <option key={id} value={id}>
                    {agentNames[id]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <details className="mr-checks-reply">
            <summary>Reply format template</summary>
            <Textarea
              rows={6}
              value={draft.replyFormat}
              onChange={e => setDraft(prev => ({ ...prev, replyFormat: e.target.value }))}
              aria-label="MR review reply format"
            />
          </details>

          <div className="mr-checks-foot">
            <span className="mr-checks-hint">
              {systemVersion ? `Versioned in System Upgrades (v${systemVersion})` : 'Saved in system history'}
              {draftActive === 0 && ' · Enable at least one check'}
            </span>
            <div className="mr-checks-actions">
              {dirty && (
                <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(settings)}>
                  Reset
                </Button>
              )}
              <Button
                variant="default"
                size="sm"
                disabled={!dirty || !valid || saving}
                busyLabel={saving && 'Saving…'}
                onClick={() => void save()}
              >
                Save checks
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkItemsPage({
  source,
  queue,
  mrReview,
  systemVersion,
  ask,
  notify,
  openSettings,
  openRun,
  openUpgrade,
  refreshSnapshot,
}: {
  source: IntegrationId;
  queue?: WorkQueue;
  mrReview?: MrReviewSettings;
  systemVersion?: number;
  ask: (item: WorkItem) => void;
  notify: (message: string) => void;
  openSettings: () => void;
  openRun: (runId: string, tab?: 'transcript' | 'tui') => void;
  openUpgrade?: () => void;
  refreshSnapshot?: () => Promise<void>;
}) {
  const page = pages[source];
  const [tab, setTab] = useState<Tab>(page.tabs[0].id);
  const [search, setSearch] = useState('');
  const [hideStale, setHideStale] = useState(true);
  const [showDismissed, setShowDismissed] = useState(false);
  const all = (queue?.items ?? []).filter(i => i.source === source);
  const cutoff = Date.now() - staleDays * dayMs;
  const term = search.trim().toLowerCase();
  const dismissedCount = all.filter(i => i.kind === tab && i.dismissed).length;
  const inTab = all.filter(i => i.kind === tab && !!i.dismissed === showDismissed);
  const items = inTab
    .filter(i => showDismissed || !hideStale || Date.parse(i.updatedAt) >= cutoff)
    .filter(i => !term || [i.reference, i.title, i.author, i.status, i.project].some(v => v?.toLowerCase().includes(term)));
  const hidden = inTab.length - items.length;
  const error = queue?.errors[source];
  const enabled = queue?.enabled.includes(source);

  return (
    <div className="view-container work-page">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name={source === 'gitlab' ? 'branch' : 'check'} size={19} style={{ color: 'var(--accent-bright)' }} />
            <span>{page.title}</span>
          </h2>
          <p className="page-sub">{page.sub}</p>
        </div>
        <div className="work-page-refresh">
          {queue?.fetchedAt && <span title={formatMessageTimestamp(queue.fetchedAt)}>Refreshed {formatRelativeOnly(queue.fetchedAt)}</span>}
          <ActionButton
            variant="outline"
            size="sm"
            busyLabel="Refreshing…"
            onFailure={notify}
            action={async () => {
              await api.refreshWorkQueue();
            }}
          >
            <RodeoIcon name="refresh" size={14} /> Refresh
          </ActionButton>
        </div>
      </div>

      {source === 'gitlab' && (
        <MrReviewChecksBar
          settings={mrReview ?? initialMrReview}
          systemVersion={systemVersion}
          notify={notify}
          refreshSnapshot={refreshSnapshot}
          openUpgrade={openUpgrade}
        />
      )}

      {!enabled ? (
        <div className="card work-page-off">
          <span>This integration is off.</span>
          <Button variant="outline" size="sm" onClick={openSettings}>Open Integrations settings</Button>
        </div>
      ) : (
        <>
          {error && <p className="work-queue-error" role="alert">Last refresh failed: {error}. Rodeo tries again in 1 minute.</p>}
          <div className="work-page-tools">
            {page.tabs.length > 1 && (
              <Segments
                label={page.title}
                value={tab}
                onChange={setTab}
                options={page.tabs.map(t => ({ value: t.id, label: `${t.label} · ${all.filter(i => i.kind === t.id && !i.dismissed).length}` }))}
              />
            )}
            <Input
              className="work-page-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Filter by title, project, author or status"
              aria-label="Filter items"
            />
            <label className="work-page-stale">
              <input type="checkbox" checked={hideStale} onChange={e => setHideStale(e.target.checked)} />
              Hide idle &gt; {staleDays} days
            </label>
            {(dismissedCount > 0 || showDismissed) && (
              <label className="work-page-stale">
                <input type="checkbox" checked={showDismissed} onChange={e => setShowDismissed(e.target.checked)} />
                Show dismissed ({dismissedCount})
              </label>
            )}
          </div>
          <div className="mr-list" role="list">
            {!items.length && (
              <p className="work-queue-empty">
                {!queue?.fetchedAt ? 'Loading…' : showDismissed ? 'No dismissed items.' : hidden ? `Nothing to show. ${hidden} hidden by the filters.` : page.tabs.find(t => t.id === tab)!.empty}
              </p>
            )}
            {items.map(item => item.source === 'gitlab'
              ? <MergeRequestRow key={item.id} item={item} notify={notify} ask={ask} openRun={openRun} />
              : <IssueRow key={item.id} item={item} ask={ask} notify={notify} />)}
          </div>
          {hidden > 0 && items.length > 0 && (
            <button type="button" className="work-page-hidden" onClick={() => { setHideStale(false); setSearch(''); }}>
              {hidden} more hidden by the filters · Show all
            </button>
          )}
        </>
      )}
    </div>
  );
}
