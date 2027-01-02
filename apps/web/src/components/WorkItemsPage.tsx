import { uiText } from '../workspaceText';
import React, { useEffect, useState } from 'react';
import { ArrowDownUp, ChevronDown, CircleCheck, CircleDot, ExternalLink, Tag, UserRound } from 'lucide-react';
import {
  agentName,
  agentNames,
  initialMrReview,
  isClosedGithubIssue,
  isGithubProgressLabel,
  isReviewSource,
  type GithubUser,
  type IntegrationId,
  type IssueRun,
  type MrReviewCheck,
  type MrReviewSettings,
  type Project,
  type ProviderId,
  type WorkItem,
  type WorkItemRun,
  type WorkQueue,
} from '@rodeo/protocol';
import { api } from '../api';
import { formatMessageTimestamp, formatRelativeOnly } from '../utils/time';
import { defaultGithubFilters, githubIssueView, type GithubFilters } from '../githubIssues';
import { activeCount, githubTabs, workApps, workPageId } from '../workQueue';
import { Picker, projectOptions, Segments, TickBox } from './Controls';
import { ProjectEmblemIcon, ProviderGlyph, RodeoIcon } from './Icons';
import { ActionButton, Button, buttonVariants } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

type Tab = WorkItem['kind'];

const workItemPages: Record<IntegrationId, {
  title: string;
  sub: string;
  tabs: { id: Tab; label: string; empty: string }[];
}> = {
  gitlab: {
    get title() { return uiText('Merge Requests'); },
    sub: 'Open GitLab merge requests that wait for your review or are assigned to you.',
    tabs: [
      { id: 'review', get label() { return uiText('To review'); }, empty: 'No merge requests wait for your review.' },
      { id: 'assigned', get label() { return uiText('Assigned to me'); }, empty: 'No open merge requests are assigned to you.' },
    ],
  },
  'github-pr': {
    get title() { return uiText('Pull Requests'); },
    sub: 'Open GitHub pull requests you need to review, are assigned to, or authored.',
    tabs: [
      { id: 'review', get label() { return uiText('To review'); }, empty: 'No pull requests are waiting for your review.' },
      { id: 'assigned', get label() { return uiText('Assigned to me'); }, empty: 'No open pull requests are assigned to you.' },
      { id: 'authored', get label() { return uiText('Created by me'); }, empty: 'You have no open pull requests.' },
    ],
  },
  github: {
    title: workApps.github.title,
    sub: 'Issues from linked repositories and your saved search in System → Integrations.',
    tabs: [{ id: 'issue', get label() { return uiText('Issues'); }, empty: 'No open GitHub issues in your projects or saved search.' }],
  },
  jira: {
    title: workApps.jira.title,
    sub: 'Jira issues that match the filter in System → Integrations.',
    tabs: [{ id: 'issue', get label() { return uiText('Issues'); }, empty: 'No Jira issues match your filter.' }],
  },
};

const staleDays = 90;
const dayMs = 24 * 60 * 60 * 1000;

export function workItemPrompt(item: WorkItem) {
  if (item.source === 'github-pr') return item.kind === 'review'
    ? `Review this GitHub pull request and list the problems you find: ${item.url}`
    : `Continue this GitHub pull request: check CI and review comments, then fix outstanding issues: ${item.url}`;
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
  const source = item.source;
  if (!isReviewSource(source)) return null;
  if (item.mr?.approvedByMe)
    return <span className="mr-approved"><RodeoIcon name="checkCircle" size={13} /> {uiText('Approved')}</span>;
  if (source === 'github-pr' && (item.draft || item.mr?.github?.viewerDidAuthor)) return null;
  if (!confirming)
    return (
      <Button variant="outline" size="sm" className="mr-approve" onClick={() => setConfirming(true)}>
        <RodeoIcon name="checkCircle" size={13} /> {uiText('Approve')}</Button>
    );
  return (
    <ActionButton
      variant="success"
      size="sm"
      busyLabel="Approving…"
      onFailure={notify}
      action={async () => {
        await api.approveRequest(source, item.id, item.mr?.github?.headOid);
        notify(`Approved ${item.reference} on ${source === 'github-pr' ? 'GitHub' : 'GitLab'}`);
      }}
    >
      {uiText('Confirm approve')}</ActionButton>
  );
}

function DismissButton({ item, notify }: { item: WorkItem; notify: (message: string) => void }) {
  return (
    <ActionButton
      variant="ghost"
      size="sm"
      className="mr-dismiss"
      title={item.dismissed ? uiText('Show this item again') : uiText('Dismiss. It comes back if it changes.')}
      aria-label={item.dismissed ? `Restore ${item.title}` : `Dismiss ${item.title}`}
      busyLabel="…"
      onFailure={notify}
      action={async () => {
        await api.dismissWorkItem(item.id, !item.dismissed);
      }}
    >
      {item.dismissed ? uiText('Restore') : <RodeoIcon name="close" size={13} />}
    </ActionButton>
  );
}

function ReviewRequestRow({ item, notify, ask, openRun }: {
  item: WorkItem;
  notify: (message: string) => void;
  ask: (item: WorkItem) => void;
  openRun: (runId: string, tab?: 'transcript' | 'tui') => void;
}) {
  const { source, mr } = item;
  if (!isReviewSource(source)) return null;
  const github = source === 'github-pr';
  const requested = item.kind === 'review';
  const stale = Date.parse(item.updatedAt) < Date.now() - staleDays * dayMs;
  const run = item.reviewRun;
  const tone = mr?.pipeline ? pipelineTone[mr.pipeline] ?? 'muted' : undefined;
  return (
    <div className={`mr-row review-request${stale ? ' is-stale' : ''}`} role="listitem">
      {github && item.author ? (
        <GithubAvatar user={{ login: item.author, avatarUrl: item.authorAvatarUrl }} />
      ) : (
        <span className="mr-avatar" style={{ ['--avatar-hue' as string]: hue(item.author) }} title={item.author}>
          {initials(item.author)}
        </span>
      )}
      <div className="mr-main">
        <a className="mr-title" href={/^https?:\/\//i.test(item.url) ? item.url : undefined} target="_blank" rel="noreferrer" title={item.title}>
          {item.draft && <span className="mr-pill">{uiText('Draft')}</span>}
          <span>{item.title}</span>
        </a>
        <div className="mr-meta">
          {github ? <span className="mr-iid" title={item.reference}>{item.reference}</span> : (
            <>
              <span className="mr-project" title={mr?.projectPath ?? item.reference}>{item.project}</span>
              <span className="mr-iid">!{mr?.iid ?? item.reference}</span>
            </>
          )}
          {item.author && <span>{item.author}</span>}
          <span className={stale ? 'mr-old' : ''} title={formatMessageTimestamp(item.updatedAt)}>{formatRelativeOnly(item.updatedAt)}</span>
          {mr && <span className="mr-branch" title={`${mr.sourceBranch} → ${mr.targetBranch}`}>{mr.sourceBranch} → {mr.targetBranch}</span>}
          {mr?.github && <span className="mr-commit" title={mr.github.headOid}>{mr.github.headOid.slice(0, 7)}</span>}
        </div>
      </div>
      <div className="mr-signals">
        {tone && (
          <span className={`mr-signal pipe-${tone}`} title={`${github ? 'Checks' : 'Pipeline'} ${mr!.pipeline}`}>
            <i /> {mr!.pipeline}
          </span>
        )}
        {item.status && <span className="mr-signal pipe-warn">{item.status}</span>}
        {mr?.additions !== undefined && (
          <span className="mr-signal mr-diff" title={`${mr.files ?? 0} files`}>
            <b className="add">+{mr.additions}</b> <b className="del">−{mr.deletions}</b>
          </span>
        )}
        {!!mr?.comments && <span className="mr-signal" title={uiText('Comments')}>{mr.comments} {mr.comments === 1 ? uiText('comment') : uiText('comments')}</span>}
        {!!mr?.approvals && !mr.approvedByMe && <span className="mr-signal pipe-ok">{mr.approvals} {uiText('approved')}</span>}
      </div>
      <div className="mr-actions">
        {!requested && (
          <Button variant="outline" size="sm" title={`Open the inbox to continue this ${github ? 'pull' : 'merge'} request`} onClick={() => ask(item)}>
            <RodeoIcon name="run" size={13} /> {uiText('Continue')}</Button>
        )}
        <ActionButton
          variant={requested ? run ? 'outline' : 'default' : 'ghost'}
          size="sm"
          busyLabel="Starting…"
          onFailure={notify}
          action={async () => {
            const { reused } = await api.reviewRequest(source, { itemId: item.id });
            notify(reused
              ? `Reviewing ${item.reference} again in its existing session`
              : `Started a code review session for ${item.reference}`);
          }}
        >
          <RodeoIcon name={requested ? 'run' : 'audit'} size={13} /> {run ? uiText('Review again') : requested ? uiText('Review') : uiText('Self-review')}
        </ActionButton>
        {requested && <ApproveButton key={mr?.github?.headOid} item={item} notify={notify} />}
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
            {index === 0 ? uiText('Latest review session') : uiText('Earlier review session')}
            {run.provider && <> · {run.provider}</>}
            {(' ' + uiText('· started') + ' ')}<time title={formatMessageTimestamp(run.startedAt)}>{formatRelativeOnly(run.startedAt)}</time>
          </span>
          <span className="mr-session-links">
            <button type="button" onClick={() => openRun(run.runId, 'transcript')}>{uiText('Open session')} <RodeoIcon name="arrowRight" size={11} /></button>
            <button type="button" onClick={() => openRun(run.runId, 'tui')}>{uiText('Live TUI')}</button>
          </span>
        </div>
      ))}
      {runs.length > 1 && (
        <button type="button" className="mr-sessions-more" onClick={() => setExpanded(!expanded)}>
          {expanded ? uiText('Show only the latest session') : `Show ${runs.length - 1} earlier ${runs.length === 2 ? 'session' : 'sessions'}`}
        </button>
      )}
    </div>
  );
}

export function GithubAvatar({ user, size = 32, label = '@' + user.login }: { user: GithubUser; size?: number; label?: string }) {
  const [failed, setFailed] = useState<string>();
  const src = user.avatarUrl;
  return (
    <span className="mr-avatar github-avatar" title={label}
      style={{ ['--avatar-hue' as string]: hue(user.login), width: size, height: size }}>
      {src && src !== failed && src.startsWith('https://avatars.githubusercontent.com/')
        ? <img src={src} alt={label} referrerPolicy="no-referrer" loading="lazy" onError={() => setFailed(src)} />
        : initials(user.login)}
    </span>
  );
}

const issueRunLabel: Record<IssueRun['status'], string> = {
  running: 'Running', collaborating: 'Collaborating', awaiting_approval: 'Awaiting approval',
  completed: 'Completed', ready: 'Ready', idle: 'Idle', merged: 'Merged', error: 'Error', closed: 'Closed',
};

function IssueSessions({ runs }: { runs: IssueRun[] }) {
  return (
    <details className="github-sessions" open>
      <summary><ChevronDown size={13} aria-hidden />{runs.length} {runs.length === 1 ? uiText('session') : uiText('sessions')}</summary>
      {runs.map(run => {
        const pipeline = run.sessionKind === 'pipeline';
        const href = pipeline ? '#pipelines/' + encodeURIComponent(run.sessionId) : '#runs/' + encodeURIComponent(run.runId);
        return (
          <a className="github-session" key={run.runId} href={href} title={run.title}>
            <span className="github-session-agent">
              {pipeline
                ? <><RodeoIcon name="pipeline" size={13} /> {uiText('Pipeline')}</>
                : <><ProviderGlyph provider={run.provider} tinted /> {agentName(run.provider)}</>}
            </span>
            <span className="github-session-title">{run.title}</span>
            <span className="mr-session-meta">{run.sessionId.replace(/^(solo|pipe)-/, '')}</span>
            <span className={`mr-session-status run-${run.status}`}><i />{issueRunLabel[run.status]}</span>
            <time dateTime={run.startedAt} title={formatMessageTimestamp(run.startedAt)}>{formatRelativeOnly(run.startedAt)}</time>
            <RodeoIcon name="arrowRight" size={13} />
          </a>
        );
      })}
    </details>
  );
}

type IssueActions = {
  viewer?: GithubUser;
  ask: (item: WorkItem) => void;
  notify: (message: string) => void;
};

function IssueRow({ item, ask, notify, viewer }: IssueActions & { item: WorkItem }) {
  const assignees = item.assignees?.map(user => '@' + user.login).join(', ');
  const isViewer = (user: GithubUser) => user.login.toLowerCase() === viewer?.login.toLowerCase();
  const assignee = item.assignees?.find(isViewer) ?? item.assignees?.[0];
  const author = item.source === 'github' && item.author ? { login: item.author, avatarUrl: item.authorAvatarUrl } : undefined;
  const person = assignee ?? author;
  const inProgress = item.source === 'github' && item.status === 'In progress';
  const closed = isClosedGithubIssue(item);
  const href = /^https?:\/\//i.test(item.url) ? item.url : undefined;
  const labels = item.labels?.filter(name => !isGithubProgressLabel(name)) ?? [];
  return (
    <div className={item.source === 'github' ? 'mr-row github-issue' : 'mr-row'} role="listitem">
      {person ? (
        <GithubAvatar
          user={viewer?.avatarUrl && isViewer(person) ? viewer : person}
          label={`${assignee ? 'Assigned to' : 'Opened by'} @${person.login}`}
        />
      ) : (
        <span className="mr-avatar" style={{ ['--avatar-hue' as string]: hue(item.project) }}>{item.project.slice(0, 2)}</span>
      )}
      <div className="mr-main">
        <a className="mr-title" href={href} target="_blank" rel="noreferrer" title={item.title}><span>{item.title}</span></a>
        <div className="mr-meta">
          <span className="mr-iid">{item.reference}</span>
          {item.author && <span>{item.author}</span>}
          {assignees && <span className="mr-assignees" title={assignees}>{uiText('Assigned to')} {assignees}</span>}
          <span title={formatMessageTimestamp(item.updatedAt)}>{formatRelativeOnly(item.updatedAt)}</span>
          {labels.length > 0 && (
            <span className="github-labels" title={labels.join(', ')}>
              {labels.slice(0, 2).map(name => <span key={name}>{name}</span>)}
              {labels.length > 2 && `+${labels.length - 2}`}
            </span>
          )}
        </div>
      </div>
      <div className="mr-signals">
        {closed ? <span className="mr-signal github-closed"><CircleCheck size={13} /> {uiText('Closed')}</span>
          : item.status && <span className={inProgress ? 'mr-signal pipe-run' : 'mr-signal'}>{item.status}</span>}
      </div>
      <div className="mr-actions">
        {closed ? (
          <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={href} target="_blank" rel="noreferrer">
            <ExternalLink size={13} /> {uiText('View on GitHub')}</a>
        ) : (
          <Button variant="outline" size="sm" onClick={() => ask(item)}>
            <RodeoIcon name="run" size={13} /> {uiText('Work on it')}</Button>
        )}
        <DismissButton item={item} notify={notify} />
      </div>
      {!!item.issueRuns?.length && <IssueSessions runs={item.issueRuns} />}
    </div>
  );
}

function useIssueFilters() {
  const [filters, setFilters] = useState(defaultGithubFilters);
  const [otherOnly, setOtherOnly] = useState(false);
  return { filters, setFilters, otherOnly, setOtherOnly };
}

function GithubIssueList({ issues, projects, activeProject, onProjectChange, loading, filterState, ...actions }: IssueActions & {
  filterState: ReturnType<typeof useIssueFilters>;
  issues: WorkItem[];
  projects: Project[];
  activeProject: string;
  onProjectChange: (id: string) => void;
  loading: boolean;
}) {
  const { filters, setFilters, otherOnly, setOtherOnly } = filterState;
  const update = (changes: Partial<GithubFilters>) => setFilters(prev => ({ ...prev, ...changes }));
  const projectId = otherOnly ? '' : activeProject;
  const { counts, dismissed, groups, items, focused, selected, total } = githubIssueView(
    issues, projects, projectId, filters, actions.viewer, Date.now() - staleDays * dayMs,
  );
  const projectChoices = [
    { value: 'all', label: `All projects · ${total}`, icon: <ProjectEmblemIcon emblem="all" size={14} /> },
    ...projectOptions(projects).map((option, index) => ({
      ...option, label: `${option.label} · ${groups.get(projects[index])?.length ?? 0}`,
    })),
  ];
  if (groups.has(undefined) || otherOnly) {
    projectChoices.push({
      value: '', label: `Other repositories · ${groups.get(undefined)?.length ?? 0}`, icon: <RodeoIcon name="github" size={14} />,
    });
  }

  // Keep the choices stable as filters narrow the results, including during refreshes.
  const users = new Set(issues.flatMap(i => i.assignees?.map(u => u.login) ?? []));
  const labels = new Set(issues.flatMap(i => i.labels ?? []));
  if (filters.assignee.startsWith('@')) users.add(filters.assignee.slice(1));
  if (filters.label.startsWith('#')) labels.add(filters.label.slice(1));
  const narrowed = filters.search || filters.assignee || filters.label || filters.savedOnly || filters.hideStale || filters.dismissed;
  const stateText = filters.state === 'all' ? '' : filters.state + ' ';
  const scope = selected ? 'for ' + selected.name : otherOnly ? 'in other repositories' : 'in your projects or saved search';
  return (
    <div className="github-issue-list">
      <div className="github-filters">
        <div className="github-filter-row">
          <Segments<GithubFilters['state']>
            label={uiText('Issue state')} value={filters.state} onChange={state => update({ state })}
            options={[
              { value: 'open', label: `Open · ${counts.open}`, icon: <CircleDot size={14} className="github-open" /> },
              { value: 'closed', label: `Closed · ${counts.closed}`, icon: <CircleCheck size={14} className="github-closed" /> },
              { value: 'all', label: `All · ${counts.all}` },
            ]}
          />
          <Input
            type="search" className="github-search" value={filters.search}
            onChange={e => update({ search: e.target.value })}
            placeholder={uiText('Search issues…')} aria-label={uiText('Search GitHub issues')}
            title={uiText('Search by title, number, project, person, label or session')}
          />
          <Picker
            className="compact-select github-project-filter" label={uiText('Filter GitHub issues by project')}
            value={otherOnly ? '' : selected?.id ?? 'all'} options={projectChoices}
            onChange={id => {
              // Unlinked repositories are only a filter here, never a workspace project.
              setOtherOnly(id === '');
              onProjectChange(id || 'all');
            }}
          />
        </div>
        <div className="github-filter-row">
          <Picker
            className="compact-select" label={uiText('Filter by assignee')} icon={<UserRound size={14} />}
            value={filters.assignee} onChange={assignee => update({ assignee })}
            options={[
              { value: '', label: uiText('Any assignee') },
              { value: 'me', label: uiText('Assigned to me') },
              { value: 'none', label: uiText('Unassigned') },
              ...[...users].sort().map(login => ({ value: '@' + login, label: '@' + login })),
            ]}
          />
          <Picker
            className="compact-select" label={uiText('Filter by label')} icon={<Tag size={14} />}
            value={filters.label} onChange={label => update({ label })}
            options={[
              { value: '', label: uiText('Any label') },
              { value: 'none', label: uiText('Unlabeled') },
              ...[...labels].sort().map(name => ({ value: '#' + name, label: name })),
            ]}
          />
          <label className="work-page-stale">
            <input type="checkbox" checked={filters.savedOnly} onChange={e => update({ savedOnly: e.target.checked })} />
            {uiText('Saved search only')}</label>
          <label className="work-page-stale">
            <input type="checkbox" checked={filters.hideStale} onChange={e => update({ hideStale: e.target.checked })} />
            {uiText('Hide idle >')} {staleDays} {uiText('days')}</label>
          {(dismissed > 0 || filters.dismissed) && (
            <label className="work-page-stale">
              <input type="checkbox" checked={filters.dismissed} onChange={e => update({ dismissed: e.target.checked })} />
              {uiText('Show dismissed (')}{dismissed})
            </label>
          )}
          {narrowed && (
            <Button size="sm" variant="ghost" onClick={() => setFilters({ ...defaultGithubFilters, state: filters.state, sort: filters.sort })}>
              <RodeoIcon name="close" size={13} /> {uiText('Clear filters')}</Button>
          )}
          <Picker<GithubFilters['sort']>
            className="compact-select github-sort" label={uiText('Sort GitHub issues')} icon={<ArrowDownUp size={14} />}
            value={filters.sort} onChange={sort => update({ sort })}
            options={[
              { value: 'updated', label: uiText('Recently updated') }, { value: 'least-updated', label: uiText('Least recently updated') },
              { value: 'newest', label: uiText('Newest first') }, { value: 'oldest', label: uiText('Oldest first') },
            ]}
          />
        </div>
      </div>
      <div className="mr-list" role={focused ? 'list' : undefined}>
        {!items.length && (
          <p className="work-queue-empty" role="status">
            {loading ? uiText('Loading…') : narrowed ? uiText('No issues match these filters.') : `No ${stateText}GitHub issues ${scope}.`}
          </p>
        )}
        {focused ? items.map(item => <IssueRow key={item.id} item={item} {...actions} />) : [...projects, undefined].map(project => {
          const rows = groups.get(project);
          return rows && <GithubProjectGroup key={project?.id ?? ''} project={project} items={rows} {...actions} />;
        })}
      </div>
    </div>
  );
}

function GithubProjectGroup({ project, items, ...actions }: IssueActions & {
  project?: Project;
  items: WorkItem[];
}) {
  return (
    <details className="github-project" open>
      <summary>
        <ChevronDown size={14} aria-hidden />
        {project
          ? <ProjectEmblemIcon emblem={project.emblem} icon={project.icon} size={16} />
          : <RodeoIcon name="github" size={16} />}
        <strong>{project?.name ?? uiText('Other repositories')}</strong>
        <span className="tag-soft">{items.length} {items.length === 1 ? uiText('issue') : uiText('issues')}</span>
      </summary>
      <div className="mr-list" role="list">
        {items.map(item => <IssueRow key={item.id} item={item} {...actions} />)}
      </div>
    </details>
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
            title: uiText('New check'),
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
      notify(`Saved code review checks · v${res.version}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : uiText('Could not save code review checks.'));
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
            <strong title={uiText('Shared by GitHub pull requests and GitLab merge requests')}>{uiText('Review checks')}</strong>
            <span className="tag-soft">
              {activeCount === settings.checks.length
                ? `${activeCount} active`
                : `${activeCount} of ${settings.checks.length} active`}
            </span>
            {settings.provider && (
              <span className="tag-soft">{uiText('Via')} {agentNames[settings.provider]}</span>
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
            {expanded ? uiText('Hide checks') : uiText('Edit checks')}
          </Button>
          {openUpgrade && (
            <Button
              variant="outline"
              size="sm"
              title={uiText('Update code review checks with natural language in System Upgrades')}
              onClick={openUpgrade}
            >
              <RodeoIcon name="spark" size={13} /> {uiText('Upgrade checks')}</Button>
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
                    <TickBox
                      label={`Enable check ${index + 1}`}
                      checked={check.enabled}
                      onChange={checked => updateCheck(index, { enabled: checked })}
                    />
                    <span>#{index + 1}</span>
                  </label>
                  <Input
                    value={check.title}
                    onChange={e => updateCheck(index, { title: e.target.value })}
                    placeholder={uiText('Check title (e.g. Naming & Scope Fit)')}
                    aria-label={`Check ${index + 1} title`}
                  />
                  {draft.checks.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      title={uiText('Remove check')}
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
                  placeholder={uiText('What to check and flag during code review')}
                  aria-label={`Check ${index + 1} criteria`}
                />
              </div>
            ))}
          </div>

          <div className="mr-checks-meta-row">
            <Button variant="outline" size="sm" onClick={addCheck}>
              <RodeoIcon name="plus" size={13} /> {uiText('Add check')}</Button>
            <div className="mr-checks-provider">
              <span>{uiText('Review agent')}</span>
              <Picker<ProviderId | ''>
                className="compact-select"
                label={uiText('Review agent')}
                value={draft.provider}
                onChange={value => setDraft(prev => ({ ...prev, provider: value }))}
                options={[
                  { value: '', label: uiText('Workspace default') },
                  ...(Object.keys(agentNames) as ProviderId[]).map(id => ({
                    value: id,
                    label: agentNames[id],
                  })),
                ]}
              />
            </div>
          </div>

          <details className="mr-checks-reply">
            <summary>{uiText('Reply format template')}</summary>
            <Textarea
              rows={6}
              value={draft.replyFormat}
              onChange={e => setDraft(prev => ({ ...prev, replyFormat: e.target.value }))}
              aria-label={uiText('Code review reply format')}
            />
          </details>

          <div className="mr-checks-foot">
            <span className="mr-checks-hint">
              {uiText('Shared by GitHub and GitLab ·')} {systemVersion ? `Versioned in System Upgrades (v${systemVersion})` : uiText('Saved in system history')}
              {draftActive === 0 && (' ' + uiText('· Enable at least one check'))}
            </span>
            <div className="mr-checks-actions">
              {dirty && (
                <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(settings)}>
                  {uiText('Reset')}</Button>
              )}
              <Button
                variant="default"
                size="sm"
                disabled={!dirty || !valid || saving}
                busyLabel={saving && 'Saving…'}
                onClick={() => void save()}
              >
                {uiText('Save checks')}</Button>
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
  projects = [],
  activeProject = 'all',
  onProjectChange,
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
  projects?: Project[];
  activeProject?: string;
  onProjectChange: (id: string) => void;
  mrReview?: MrReviewSettings;
  systemVersion?: number;
  ask: (item: WorkItem) => void;
  notify: (message: string) => void;
  openSettings: () => void;
  openRun: (runId: string, tab?: 'transcript' | 'tui') => void;
  openUpgrade?: () => void;
  refreshSnapshot?: () => Promise<void>;
}) {
  const page = workItemPages[source];
  const app = workPageId(source);
  const github = app === 'github';
  const tabs = github ? githubTabs.filter(tab => tab.source === source || queue?.enabled.includes(tab.source)) : [];
  // Keep each tab's filters when navigating, but unmount row actions such as approval confirmations.
  const issueFilters = useIssueFilters();
  const listFilters = useWorkListFilters();
  const all = (queue?.items ?? []).filter(i => i.source === source);
  const error = queue?.errors[source];
  const enabled = queue?.enabled.includes(source);
  const viewer = github && enabled ? queue?.githubViewer : undefined;

  return (
    <div className="view-container work-page">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name={workApps[app].icon} size={19} style={{ color: 'var(--accent-bright)' }} />
            <span>{tabs.length === 1 ? `GitHub ${tabs[0].label}` : workItemPages[app].title}</span>
          </h2>
          {tabs.length > 1 ? (
            <nav aria-label="GitHub" className="github-tabs">
              {tabs.map(tab => (
                <a key={tab.source} href={`#${tab.source}`} aria-current={source === tab.source ? 'page' : undefined}>
                  {tab.source === 'github' ? <CircleDot size={14} /> : <RodeoIcon name="pullRequest" size={14} />}
                  {tab.label}
                  <span className={`nav-count ${queue?.errors[tab.source] ? 'urgent' : ''}`}
                    title={queue?.errors[tab.source] ?? uiText('Open items')}>
                    {activeCount(queue?.items ?? [], tab.source)}
                  </span>
                </a>
              ))}
            </nav>
          ) : <p className="page-sub">{page.sub}</p>}
        </div>
        <div className="work-page-refresh">
          {viewer && (
            <span className="github-viewer" title={uiText('Signed in with GitHub CLI')}>
              <GithubAvatar user={viewer} size={22} /> @{viewer.login}
            </span>
          )}
          {queue?.fetchedAt && <span title={formatMessageTimestamp(queue.fetchedAt)}>{uiText('Refreshed')} {formatRelativeOnly(queue.fetchedAt)}</span>}
          <ActionButton
            variant="outline"
            size="sm"
            busyLabel="Refreshing…"
            onFailure={notify}
            action={async () => {
              await api.refreshWorkQueue();
            }}
          >
            <RodeoIcon name="refresh" size={14} /> {uiText('Refresh')}</ActionButton>
        </div>
      </div>

      {isReviewSource(source) && (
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
          <span>{uiText('This integration is off.')}</span>
          <Button variant="outline" size="sm" onClick={openSettings}>{uiText('Open Integrations settings')}</Button>
        </div>
      ) : (
        <>
          {error && <p className="work-queue-error" role="alert">{uiText('Last refresh failed:')} {error}{uiText('. Rodeo tries again in 1 minute.')}</p>}
          {source === 'github' ? (
            <GithubIssueList
              filterState={issueFilters}
              issues={all} projects={projects} activeProject={activeProject} onProjectChange={onProjectChange}
              ask={ask} notify={notify} viewer={viewer} loading={!queue?.fetchedAt}
            />
          ) : (
            <WorkItemList filterState={listFilters} page={page} all={all} loading={!queue?.fetchedAt} ask={ask} notify={notify} openRun={openRun} />
          )}
        </>
      )}
    </div>
  );
}

function useWorkListFilters() {
  const [role, setTab] = useState<Tab>();
  const [search, setSearch] = useState('');
  const [hideStale, setHideStale] = useState(true);
  const [showDismissed, setShowDismissed] = useState(false);
  return { role, setTab, search, setSearch, hideStale, setHideStale, showDismissed, setShowDismissed };
}

function WorkItemList({ page, all, loading, ask, notify, openRun, filterState }: IssueActions & {
  filterState: ReturnType<typeof useWorkListFilters>;
  page: typeof workItemPages[IntegrationId];
  all: WorkItem[];
  loading: boolean;
  openRun: (runId: string, tab?: 'transcript' | 'tui') => void;
}) {
  const { role, setTab, search, setSearch, hideStale, setHideStale, showDismissed, setShowDismissed } = filterState;
  const tab = role ?? page.tabs[0].id;
  const cutoff = Date.now() - staleDays * dayMs;
  const term = search.trim().toLowerCase();
  const dismissedCount = all.filter(i => i.kind === tab && i.dismissed).length;
  const inTab = all.filter(i => i.kind === tab && !!i.dismissed === showDismissed);
  const items = inTab
    .filter(i => showDismissed || !hideStale || Date.parse(i.updatedAt) >= cutoff)
    .filter(i => !term || [i.reference, i.title, i.author, i.status, i.project, i.mr?.sourceBranch, i.mr?.targetBranch, i.mr?.pipeline]
      .some(v => v?.toLowerCase().includes(term)) ||
      i.issueRuns?.some(run => (run.title + ' ' + run.sessionId).toLowerCase().includes(term)));
  const hidden = inTab.length - items.length;
  const empty = page.tabs.find(t => t.id === tab)!.empty;
  return (
    <>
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
          placeholder={uiText('Filter by title, project, author or status')}
          aria-label={uiText('Filter items')}
        />
        <label className="work-page-stale">
          <input type="checkbox" checked={hideStale} onChange={e => setHideStale(e.target.checked)} />
          {uiText('Hide idle >')} {staleDays} {uiText('days')}</label>
        {(dismissedCount > 0 || showDismissed) && (
          <label className="work-page-stale">
            <input type="checkbox" checked={showDismissed} onChange={e => setShowDismissed(e.target.checked)} />
            {uiText('Show dismissed (')}{dismissedCount})
          </label>
        )}
      </div>
      <div className="mr-list" role="list">
        {!items.length && (
          <p className="work-queue-empty">
            {loading ? uiText('Loading…') : hidden ? uiText('No items match these filters.') : showDismissed ? uiText('No dismissed items.') : empty}
          </p>
        )}
        {items.map(item => isReviewSource(item.source)
          ? <ReviewRequestRow key={item.id} item={item} notify={notify} ask={ask} openRun={openRun} />
          : <IssueRow key={item.id} item={item} ask={ask} notify={notify} />)}
      </div>
      {hidden > 0 && (
        <button type="button" className="work-page-hidden" onClick={() => { setHideStale(false); setSearch(''); }}>
          {hidden} {uiText('hidden by the filters · Show all')}</button>
      )}
    </>
  );
}
