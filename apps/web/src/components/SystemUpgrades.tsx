import { uiText } from '../workspaceText';
import { agentNames, initialAgents } from '@rodeo/protocol';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { MetricsReport } from './MetricsReport';
import { UpgradeTimeline } from './UpgradeTimeline';
import { useEffect, useRef, useState } from 'react';
import type {
  DashboardSnapshot,
  DefinitionChange,
  DefinitionKind,
  DefinitionRef,
  SystemVersion,
  UpgradePreview,
  UpgradeActivity,
} from '@rodeo/protocol';
import { api } from '../api';
import { ProjectEmblemIcon, RodeoIcon } from './Icons';

import {
  UpgradeMentions,
  definitionNames as names,
  mentionChoices,
  refKey,
  resolveMentions,
} from './UpgradeMentions';

const examples: Record<DefinitionKind, string> = {
  agent: 'Use Codex by default with high reasoning effort.',
  mr_review: 'Include naming and abstraction-scope fit checks, and flag portions with potential side effects.',
  project: 'Rename this project to Atlas and keep the existing repositories.',
  goal: 'Raise the target to 2,500 and add a weekly activity metric.',
  routine: 'Move this routine to 9 AM on weekdays and catch up after sleep.',
  rule: 'Require regression tests for fixes and keep the rule under three sentences.',
};
const display = (v: unknown, kind?: DefinitionKind, fieldName?: string) => {
  if (v === undefined) return 'Unset';
  if (kind === 'mr_review' && fieldName === 'checks' && Array.isArray(v)) {
    return v
      .map(
        (c: { title?: string; criteria?: string; enabled?: boolean }) =>
          `[${c.enabled === false ? 'off' : 'on'}] ${c.title ?? 'Check'}: ${c.criteria ?? ''}`
      )
      .join('\n\n');
  }
  if (kind === 'routine' && fieldName === 'steps' && Array.isArray(v)) {
    return v
      .map(
        (s: { provider?: string; role?: string; instruction?: string }, i) =>
          `[${i + 1}] ${s.role ?? 'Step'} (${s.provider ?? 'agent'}): ${s.instruction ?? ''}`
      )
      .join('\n\n');
  }
  if (kind === 'goal' && fieldName === 'additionalMetrics' && Array.isArray(v)) {
    return v
      .map(
        (m: {
          metricLabel?: string;
          baselineValue?: string;
          targetValue?: string;
          direction?: string;
        }) =>
          `${m.metricLabel ?? 'Metric'}: ${m.baselineValue || '—'} → ${m.targetValue ?? ''} (${m.direction ?? 'higher'})`
      )
      .join('\n');
  }
  return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
};
const message = (err: unknown) => (err instanceof Error ? err.message : 'Could not load changes.');

function ChangeDiff({
  changes,
  onRestore,
}: {
  changes: DefinitionChange[];
  onRestore?: (scope: DefinitionRef) => void;
}) {
  return (
    <div className="upgrade-diff">
      {changes.map((change) => (
        <section key={refKey(change)}>
          <div className="upgrade-line">
            <strong>
              <span className="tag-soft">
                {change.action === 'added'
                  ? uiText('New') + ' '
                  : change.action === 'removed'
                    ? 'Removed '
                    : ''}
                {names[change.kind]}
              </span>{' '}
              {change.label}
            </strong>
            {onRestore && (
              <Button
                variant="outline" size="sm"
                onClick={() => onRestore({ kind: change.kind, id: change.id })}
              >
                {change.action === 'added'
                  ? uiText('Undo creation')
                  : change.action === 'removed'
                    ? 'Restore ' + names[change.kind].toLowerCase()
                    : 'Restore previous ' + names[change.kind].toLowerCase()}
              </Button>
            )}
          </div>
          {change.fields.map((field) => (
            <div key={field.name} className="upgrade-field">
              <div>{field.name.replace(/([A-Z])/g, ' $1')}</div>
              {field.before !== undefined && (
                <pre className="upgrade-before">
                  <span>−</span>
                  {display(field.before, change.kind, field.name)}
                </pre>
              )}
              {field.after !== undefined && (
                <pre className="upgrade-after">
                  <span>+</span>
                  {display(field.after, change.kind, field.name)}
                </pre>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function UpgradeReview({
  preview,
  routines,
}: {
  preview: UpgradePreview;
  routines: DashboardSnapshot['routines'];
}) {
  const projects = preview.projects ?? [];
  const included = new Set(projects.flatMap((p) => p.targets.map(refKey)));
  const other = preview.changes.filter((c) => !included.has(refKey(c)));
  return (
    <>
      {projects.map((p) => {
        const targets = new Set(p.targets.map(refKey));
        const changes = preview.changes.filter((c) => targets.has(refKey(c)));
        return (
          <div className="project-review" key={p.projectId}>
            <div className="upgrade-line">
              <strong>{p.name}</strong>
              <span className="tag-soft">
                {changes.length === 0
                  ? uiText('Unchanged')
                  : changes.length === 1
                    ? uiText('1 change')
                    : changes.length + ' changes'}
              </span>
            </div>
            {p.matchReason && (
              <p className="upgrade-match">{uiText('Matched automatically ·')} {p.matchReason}</p>
            )}
            {p.summary && <p className="page-sub">{p.summary}</p>}
            <details>
              <summary>
                {p.repos.length} {p.repos.length === 1 ? uiText('repository') : uiText('repositories')} ·{' '}
                {p.repos.reduce((n, r) => n + r.files.length, 0)} {uiText('file excerpts')}</summary>
              {p.repos.map((repo) => (
                <div key={repo.root}>
                  <code>{repo.root}</code>
                  <p>
                    {repo.available
                      ? repo.files.join(' · ') || uiText('No matching files')
                      : uiText('Repository unavailable')}
                  </p>
                </div>
              ))}
            </details>
            {changes.map((change) => {
              if (
                change.kind !== 'routine' ||
                change.fields.some((f) => f.name === 'reportSources' || f.name === 'reportPeriod')
              )
                return null;
              const field = change.fields.find((f) => f.name === 'reportView');
              const routine = routines.find((r) => r.id === change.id);
              if (!field || !routine?.readings[0]?.report) return null;
              const view = field.after;
              if (
                view !== undefined &&
                view !== 'line' &&
                view !== 'bar' &&
                view !== 'table' &&
                view !== 'summary'
              )
                return null;
              return (
                <div className="report-preview" key={change.id}>
                  <h3>{uiText('Layout preview ·')} {routine.title}</h3>
                  <MetricsReport routine={{ ...routine, reportView: view }} />
                </div>
              );
            })}
            <ChangeDiff changes={changes} />
          </div>
        );
      })}
      {!!other.length && <ChangeDiff changes={other} />}
    </>
  );
}

export function SystemUpgrades({
  snapshot,
  scope,
  setScope,
  onApplied,
  initialPrompt = '',
}: {
  initialPrompt?: string;
  snapshot: DashboardSnapshot;
  scope?: DefinitionRef;
  setScope: (ref?: DefinitionRef) => void;
  onApplied: (version: number) => void;
}) {
  const [versions, setVersions] = useState<SystemVersion[]>([]);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [activity, setActivity] = useState<UpgradeActivity[]>([]);
  const startedAt = useRef(0);
  const stream = useRef<AbortController | null>(null);
  useEffect(() => () => stream.current?.abort(), []);
  function record(event: UpgradeActivity) {
    setActivity((previous) => {
      if (event.key && previous.at(-1)?.key === event.key) return [...previous.slice(0, -1), event];
      return [...previous, event];
    });
  }
  function localStep(title: string, kind: UpgradeActivity['kind'] = 'step') {
    record({ title, kind, elapsedMs: Date.now() - startedAt.current });
  }
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const visibleProjects = snapshot.projects.filter((p) =>
    p.name.toLowerCase().includes(filter.trim().toLowerCase())
  );
  function selectProjects(ids: string[]) {
    setProjectIds(ids);
    setActivity([]);
    setPreview(undefined);
    setError('');
  }
  const [preview, setPreview] = useState<UpgradePreview>();
  const [busy, setBusy] = useState<'planning' | 'applying'>();
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const review = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const agent = agentNames[(snapshot.agentDefaults ?? initialAgents).provider];
  const choices = mentionChoices(snapshot);
  const { selected, unresolved, hasRequest } = resolveMentions(prompt, choices, scope);
  const canPreview = !!versions.length && !busy && hasRequest && !unresolved && !loadError;
  useEffect(() => {
    let active = true;
    api
      .getUpgrades()
      .then((res) => {
        if (active) {
          setVersions(res.versions);
          setLoadError('');
        }
      })
      .catch((err) => {
        if (active)
          setLoadError(
            snapshot.systemVersion
              ? message(err)
              : 'Restart the Rodeo server to enable version history.'
          );
      });
    return () => {
      active = false;
    };
  }, [snapshot.systemVersion, reload]);

  const current = versions[0]?.version;
  const stale =
    preview &&
    (preview.baseVersion !== current || (snapshot.systemVersion ?? 0) > preview.baseVersion);
  async function plan(restoreVersion?: number, item?: DefinitionRef) {
    if (!current || busy || (!restoreVersion && !canPreview)) return;
    const controller = new AbortController();
    stream.current = controller;
    startedAt.current = Date.now();
    setActivity([
      {
        kind: 'step',
        title: restoreVersion ? uiText('Preparing restore preview') : uiText('Starting upgrade preview'),
        elapsedMs: 0,
      },
    ]);
    setBusy('planning');
    requestAnimationFrame(() => review.current?.scrollIntoView({ block: 'nearest' }));
    setError('');
    setPreview(undefined);
    try {
      const draft = await api.previewUpgrade(
        restoreVersion
          ? { baseVersion: current, restoreVersion, scope: item }
          : {
              baseVersion: current,
              prompt: prompt.trim(),
              projectIds: projectIds.length ? projectIds : undefined,
              mentions: selected.length
                ? selected.map(({ kind, id }) => ({ kind, id }))
                : undefined,
            },
        record,
        controller.signal
      );
      setPreview(draft);
    } catch (err) {
      if (controller.signal.aborted) return;
      localStep('Preview stopped · no changes saved', 'error');
      setError(message(err));
      setReload((n) => n + 1);
    } finally {
      setBusy(undefined);
      requestAnimationFrame(() => review.current?.scrollIntoView({ block: 'nearest' }));
    }
  }
  async function apply() {
    if (!preview || busy || stale) return;
    setBusy('applying');
    localStep('Applying reviewed changes');
    setError('');
    try {
      const { version } = await api.applyUpgrade(preview.token);
      setPrompt('');
      setProjectIds([]);
      setFilter('');
      setPreview(undefined);
      setScope(undefined);
      localStep('Saved system configuration v' + version, 'complete');
      onApplied(version);
      top.current?.scrollIntoView();
    } catch (err) {
      localStep('Could not apply changes', 'error');
      setError(message(err));
    } finally {
      setBusy(undefined);
      setReload((n) => n + 1);
    }
  }

  const example = scope
    ? scope.kind === 'routine' && snapshot.routines.some((r) => r.id === scope.id && r.shape === 'metrics')
      ? 'Show daily traffic as a line chart, every Monday at 9 AM.'
      : examples[scope.kind]
    : 'Add separate code review routines for each service, create a release goal, or schedule weekly metrics.';
  return (
    <div className="view-container upgrades" ref={top}>
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="spark" size={19} /> {uiText('System Upgrades')}</h2>
          <p className="page-sub">
            {uiText('Add a project or routine, or update your projects, goals, routines, code reviews and shared rules.')}</p>
        </div>
        {current && (
          <span className="current-version">
            <span className="live-dot" /> {uiText('Current version')} <b>v{current}</b>
          </span>
        )}
      </div>
      {loadError && (
        <div role="alert">
          {loadError}{' '}
          <Button variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>
            {uiText('Retry')}</Button>
        </div>
      )}
      <div className="card upgrade-compose">
        <UpgradeMentions
          choices={choices}
          selected={selected}
          scope={scope}
          value={prompt}
          disabled={!!busy}
          placeholder={example}
          onChange={(text, ref) => {
            setPrompt(text);
            setActivity([]);
            setScope(ref);
            setPreview(undefined);
            setError('');
          }}
          onPreview={() => void plan()}
        />
        <details className="scope-picker">
          <summary>
            {projectIds.length
              ? 'Projects · ' +
                snapshot.projects
                  .filter((p) => projectIds.includes(p.id))
                  .map((p) => p.name)
                  .join(', ')
              : selected.length
                ? uiText('Mentioned items + automatic project matching')
                : uiText('Projects · Detect automatically')}
          </summary>
          <div className="upgrade-projects" role="group" aria-label={uiText('Project scope')}>
            <div className="upgrade-line">
              <b>{uiText('Limit to projects')}</b>
              {snapshot.projects.length > 7 && (
                <Input
                  type="search"
                  placeholder={uiText('Find a project')}
                  aria-label={uiText('Find a project')}
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
              <Button
                variant="ghost" size="sm"
                disabled={!!busy}
                onClick={() =>
                  selectProjects(projectIds.length ? [] : snapshot.projects.map((p) => p.id))
                }
              >
                {projectIds.length ? uiText('Use automatic matching') : uiText('Select all')}
              </Button>
            </div>
            <div className="project-options">
              {visibleProjects.map((p) => (
                <Button
                  key={p.id}
                  variant="outline" size="sm"
                  aria-pressed={projectIds.includes(p.id)}
                  disabled={!!busy}
                  onClick={() =>
                    selectProjects(
                      projectIds.includes(p.id)
                        ? projectIds.filter((id) => id !== p.id)
                        : [...projectIds, p.id]
                    )
                  }
                >
                  <ProjectEmblemIcon emblem={p.emblem} icon={p.icon} size={14} />
                  {p.name}
                  {projectIds.includes(p.id) && <RodeoIcon name="checkCircle" size={13} />}
                </Button>
              ))}
            </div>
            <p className="page-sub">
              {projectIds.length
                ? projectIds.length +
                  ' selected · Includes their goals, routines and rules. @ mentions add individual items.'
                : uiText('Optional. Pick projects to override automatic matching. Mentioned items are always included.')}
            </p>
          </div>
        </details>
        <div className="upgrade-line">
          <span className="upgrade-note">
            {unresolved
              ? uiText('Select a matching item for each @ mention or remove the unfinished mention.')
              : projectIds.length
                ? agent + ' reviews the selected items and relevant repository excerpts. Only Apply saves changes.'
                : agent + ' includes mentions and finds related projects from your request. Only Apply saves changes.'}
          </span>
          <Button variant="default" busyLabel={busy === 'planning' && 'Reviewing projects…'} disabled={!canPreview} onClick={() => void plan()}>
            <RodeoIcon name="spark" size={14} /> {uiText('Preview changes')}</Button>
        </div>
      </div>
      <div ref={review}>
        {activity.length > 0 && (
          <UpgradeTimeline
            key={startedAt.current}
            events={activity}
            startedAt={startedAt.current}
            busy={!!busy}
          />
        )}
        {error && <div role="alert">{error}</div>}
        {preview && (
          <div className="card upgrade-review">
            <div className="upgrade-line">
              <strong>{uiText('Review changes')}</strong>
              <span className="mono">
                v{preview.baseVersion} → v{preview.baseVersion + 1}
              </span>
            </div>
            <p className="page-sub">{preview.summary}</p>
            {preview.notices?.map((notice, i) => (
              <p className="report-setup" key={i}>
                {notice}
              </p>
            ))}
            <UpgradeReview key={preview.token} preview={preview} routines={snapshot.routines} />
            {stale && (
              <div role="alert">{uiText('A newer version exists. Preview again before applying.')}</div>
            )}
            <div className="upgrade-line">
              <span className="upgrade-note">
                {uiText('Schedules and commands can run on future triggers. Rule files sync separately.')}</span>
              <div className="upgrade-buttons">
                <Button
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => {
                    setPreview(undefined);
                    setActivity([]);
                    setError('');
                  }}
                >
                  {uiText('Discard')}</Button>
                <Button
                  variant="default"
                  disabled={!!busy || stale}
                  busyLabel={busy === 'applying' && 'Applying…'}
                  onClick={() => void apply()}
                >
                  {uiText('Apply as v')}{preview.baseVersion + 1}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      <h3>{uiText('Version history')}</h3>
      <p className="page-sub">
        {uiText('Restore creates a new version. Runs, metrics, repository files and earlier versions stay intact.')}</p>
      <div className="version-list">
        {versions.map((v) => (
          <div className="version-row" key={v.version}>
            <span className="version-chip">v{v.version}</span>
            <div>
              <div className="upgrade-line">
                <strong>{v.summary}</strong>
                {v.version !== current && (
                  <Button
                    variant="outline" size="sm"
                    disabled={!!busy}
                    onClick={() => void plan(v.version)}
                  >
                    {uiText('Restore v')}{v.version}
                  </Button>
                )}
              </div>
              <div className="version-meta">
                <time dateTime={v.createdAt}>{new Date(v.createdAt).toLocaleString()}</time>
                {v.version === current && <span>{uiText('Current')}</span>}
              </div>
              {!!v.changes.length && (
                <details>
                  <summary>
                    {v.changes.length === 1
                      ? `${names[v.changes[0].kind]} ${v.changes[0].action} · ${v.changes[0].label}`
                      : `${v.changes.length} definitions changed`}
                  </summary>
                  <ChangeDiff
                    changes={v.changes}
                    onRestore={
                      !busy && v.version > 1 ? (item) => void plan(v.version - 1, item) : undefined
                    }
                  />
                </details>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
