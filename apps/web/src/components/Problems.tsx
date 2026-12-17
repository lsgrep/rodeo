import { DeleteProblem, RestoreProblem } from './ProblemDeletion';
import { lazy, Suspense, useEffect, useState } from 'react';
import {
  defaultGoalId,
  agentNames,
  evaluationState,
  type EvaluationContract,
  type DashboardSnapshot,
  type UpgradeActivity,
  type LiveRunProgress,
  type ExecutionPlan,
  type ProblemAction,
  type ProviderId,
} from '@rodeo/protocol';
import { workPlanStatus } from './workPlanSummary';
import { WorkPlanReview } from './WorkPlanReview';
import { CheckResults, ObservationForm, ObservationRecord, RulePicker } from './ProblemEvidence';
import { UpgradeTimeline } from './UpgradeTimeline';
import { Transcript } from './Transcript';
import { api } from '../api';
import { Picker, Segments, agentOptions, projectOptions } from './Controls';
import { RodeoIcon } from './Icons';
import { ReadingText, ReadingToggle } from './ReadingView';
import { MarkdownView } from './MarkdownView';

import { Button } from './ui/button';
import { Orbit, WorkMark } from './ActivityMotion';
import './problems.css';

const InvestigationView = lazy(async () => ({
  default: (await import('./InvestigationView')).InvestigationView,
}));

type Props = {
  snapshot: DashboardSnapshot;
  progress: Record<string, LiveRunProgress>;
  project: string;
  selected?: string;
  select: (id?: string) => void;
  openRun: (id: string, tab?: 'transcript' | 'diff') => void;
  refresh: () => Promise<void>;
};

const tabs = [
  { value: 'result', label: 'Summary' },
  { value: 'plan', label: 'Work plan' },
  { value: 'history', label: 'Review history' },
] as const;
type Tab = (typeof tabs)[number]['value'];
const date = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function useSupervisor() {
  const [startedAt, setStartedAt] = useState(0);
  const [events, setEvents] = useState<UpgradeActivity[]>([]);
  function begin(title: string) {
    setStartedAt(Date.now());
    setEvents([{ kind: 'step', title, elapsedMs: 0 }]);
    return (event: UpgradeActivity) =>
      setEvents((previous) =>
        event.key ? [...previous.filter((item) => item.key !== event.key), event] : [...previous, event]
      );
  }
  function stop(message: string) {
    setEvents((previous) =>
      previous.at(-1)?.kind === 'error'
        ? previous
        : [...previous, { kind: 'error', title: message, elapsedMs: previous.at(-1)?.elapsedMs ?? 0 }]
    );
  }
  function timeline(busy: boolean) {
    if (!events.length) return null;
    return (
      <UpgradeTimeline
        key={startedAt}
        title="Rodeo activity"
        events={events}
        startedAt={startedAt}
        busy={busy}
      />
    );
  }
  return { begin, timeline, stop, clear: () => setEvents([]) };
}

function SavedActivity({ events, title }: { events?: UpgradeActivity[]; title: string }) {
  if (!events?.length) return null;
  return <UpgradeTimeline title={title} startedAt={0} busy={false} events={events} defaultExpanded={false} />;
}

export function ProblemComposer(
  props: Pick<Props, 'snapshot' | 'refresh' | 'select' | 'project'> & { goalId?: string; initial?: string }
) {
  const supervisor = useSupervisor();
  const { snapshot, project, select, refresh } = props;
  const [prompt, setPrompt] = useState(props.initial ?? '');
  const [mode, setMode] = useState<'explore' | 'single' | 'compare'>(
    snapshot.investigationsEnabled ? 'explore' : 'single'
  );
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const projects = snapshot.projects.filter((p) => project === 'all' || p.id === project);
  const projectId = projects.find((p) => p.id === target)?.id ?? projects[0]?.id;
  const projectName = (id: string) => snapshot.projects.find((p) => p.id === id)?.name ?? id;
  const [chosen, choose] = useState('');
  const goals = snapshot.goals.filter((g) => g.projectId === projectId);
  const goalId = props.goalId ?? (goals.find((g) => g.id === chosen)?.id || defaultGoalId(projectId));
  async function plan() {
    setBusy(true);
    setError('');
    try {
      const created =
        mode === 'explore'
          ? await api.newInvestigation(projectId, prompt, goalId)
          : await api.planProblem(
              projectId,
              prompt,
              supervisor.begin('Requesting a plan · ' + projectName(projectId)),
              mode === 'compare',
              goalId
            );
      await refresh();
      supervisor.clear();

      select(created.id);
      setPrompt('');
    } catch (e) {
      supervisor.stop((e as Error).message);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="problem-panel problem-composer">
        <div className="problem-line">
          <label htmlFor={'problem-prompt-' + goalId}>What needs solving?</label>
          <svg
            viewBox="0 0 152 36"
            width="152"
            height="36"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="M5 18H28C44 18 42 6 58 6H88C104 6 102 18 118 18H147M28 18C44 18 42 30 58 30H88C104 30 102 18 118 18" />
            {[
              [5, 18],
              [63, 6],
              [81, 30],
              [147, 18],
            ].map(([x, y]) => (
              <circle key={x} cx={x} cy={y} r="3" fill="var(--bg-panel)" strokeWidth="2" />
            ))}
          </svg>
        </div>
        <textarea
          id={'problem-prompt-' + goalId}
          maxLength={8000}
          rows={4}
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="What would you like to make better? A hunch is enough to start…"
        />
        <div className="problem-line">
          <div className="problem-tools">
            {!props.goalId &&
              (projectId ? (
                <Picker
                  label="Project"
                  value={projectId}
                  options={projectOptions(projects)}
                  onChange={setTarget}
                  disabled={busy}
                />
              ) : (
                'Add a project in Projects & Rules to begin.'
              ))}
            {!props.goalId && projectId && (
              <Picker
                label="Goal"
                value={goalId}
                options={[
                  { value: defaultGoalId(projectId), label: 'No goal' },
                  ...goals.map((g) => ({ value: g.id, label: g.title })),
                ]}
                onChange={choose}
                disabled={busy}
              />
            )}
            <fieldset disabled={busy} className="problem-planners">
              <Segments<'explore' | 'single' | 'compare'>
                label="Workflow"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'explore', label: 'Investigate' },
                  { value: 'single', label: 'Quick plan' },
                  {
                    value: 'compare',
                    label: 'Compare plans',
                    icon: <RodeoIcon name="branch" size={14} />,
                  },
                ]}
              />
            </fieldset>
          </div>
          <Button
            disabled={!prompt.trim() || !projectId || (mode === 'explore' && !snapshot.investigationsEnabled)}
            onClick={plan}
            busyLabel={busy && (mode === 'explore' ? 'Opening…' : 'Designing a plan…')}
          >
            <RodeoIcon name="spark" /> {mode === 'explore' ? 'Add problem' : 'Create plan'}
          </Button>
        </div>
        <p>
          {mode === 'explore'
            ? snapshot.investigationsEnabled
              ? 'Collect evidence and compare explanations over multiple rounds. You decide when agents start.'
              : 'Restart the server after active sessions finish to enable investigations.'
            : mode === 'compare'
              ? 'Both agents receive project excerpts and design independently. A fresh Claude session compares the anonymous proposals and can combine them.'
              : 'Rodeo uses Claude to review project context and repository excerpts. You choose when work begins.'}
        </p>
        {error && <p role="alert">{error}</p>}
      </section>
      {supervisor.timeline(busy)}
    </>
  );
}

export function Problems(props: Props) {
  const { snapshot, project, selected, select, refresh } = props;
  const actions = snapshot.goalActions ?? [];
  const items = [...(snapshot.problems ?? []), ...actions, ...actions.flatMap((a) => a.plans)].filter(
    (p) => project === 'all' || p.projectId === project
  );
  const openNext = selected?.endsWith('/next');
  const [problemId, run] = (openNext ? selected?.slice(0, -5) : selected)?.split('/runs/') ?? [];
  const current = items.find((p) => p.id === problemId);
  const trash = (snapshot.problemTrash ?? []).filter((p) => project === 'all' || p.projectId === project);
  const deleted = trash.find((p) => p.id === problemId);
  const projectName = (id: string) => snapshot.projects.find((p) => p.id === id)?.name ?? id;

  const goalName = snapshot.goals.find((g) => g.id === current?.goalId)?.title ?? 'Standalone problems';
  if (!snapshot.problems)
    return (
      <div className="view-container problems">
        <h2>Problems</h2>
        <p>Restart the Rodeo server to enable Problems after active sessions finish.</p>
      </div>
    );
  if (deleted)
    return (
      <div className="view-container problems">
        <Button variant="ghost" onClick={() => select()}>
          ← Goals
        </Button>
        <h2>This {deleted.collection === 'investigations' ? 'investigation' : 'plan'} is in Trash</h2>
        <RestoreProblem item={deleted} projectName={projectName(deleted.projectId)} refresh={refresh} />
      </div>
    );
  if (current?.investigation)
    return (
      <Suspense
        fallback={
          <div className="view-container">
            <Orbit />
          </div>
        }
      >
        <InvestigationView
          runNumber={run === undefined ? undefined : Number(run)}
          key={current.id + (openNext ? '/next' : '')}
          openNext={openNext}
          id={current.id}
          version={current.revision}
          results={snapshot.goalResults?.filter((r) => r.actionId === current.id)}
          linkedActions={actions.filter(
            (a) =>
              a.actionOrigin.problemId === current.id ||
              a.actionState.supporting?.some((f) => f.problemId === current.id)
          )}
          sourceAvailable={items.some((p) => p.id === current.actionOrigin?.problemId)}
          actionState={current.actionState}
          name={projectName(current.projectId) + ' / ' + goalName}
          runtimes={snapshot.runtimes}
          independentSteps={!!snapshot.independentInvestigationSteps}
          deleteAction={
            snapshot.problemTrash && <DeleteProblem item={current} refresh={refresh} back={() => select()} />
          }
          agentDefaults={snapshot.agentDefaults}
          checks={snapshot.savedChecks}
          select={select}
          refresh={refresh}
        />
      </Suspense>
    );
  if (current)
    return (
      <ProblemDetail
        key={current.id}
        {...props}
        id={current.id}
        version={current.revision}
        name={projectName(current.projectId) + ' / ' + goalName}
      />
    );

  return (
    <div className="view-container problems">
      <Button variant="ghost" onClick={() => select()}>
        ← Goals
      </Button>
      <p>Problem unavailable in this project.</p>
    </div>
  );
}

function ProblemDetail({
  id,
  version,
  progress,
  name,
  snapshot,
  openRun,
  select,
  refresh,
}: Props & { id: string; version: number; name: string }) {
  const supervisor = useSupervisor();
  const [data, setData] = useState<ExecutionPlan>();
  const [reading, setReading] = useState(false);
  const [tab, setTab] = useState<Tab>();
  const [index, setIndex] = useState<number>();
  const [provider, setProvider] = useState<ProviderId>(snapshot.agentDefaults?.provider ?? 'claude');
  const missingAuth = snapshot.runtimes[provider]?.vmAuthConfigured === false;
  const [approach, setApproach] = useState<number>();
  const [draft, setDraft] = useState<EvaluationContract>();
  const [direction, setDirection] = useState('');
  const [busy, setBusy] = useState<ProblemAction['action']>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const session = data?.attempts.at(-1)?.sessionId;
  const live = session ? progress[session] : undefined;
  const liveStatus = snapshot.solos.find((s) => s.id === session)?.status;
  const originDeleted = !!snapshot.problemTrash?.some((p) => p.id === data?.origin?.id);
  const running = data?.status === 'running' || data?.status === 'collaborating';
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    if (busy) return;
    api
      .problem(id)
      .then((next) => {
        if (disposed) return;
        setData(next);
        if (next.status === 'running' || next.status === 'collaborating')
          timer = setTimeout(() => setReload((n) => n + 1), 4000);
      })
      .catch((e) => {
        if (!disposed) setError(e.message);
      });
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, version, liveStatus, reload, busy, originDeleted]);
  async function act(input: ProblemAction) {
    setBusy(input.action);
    setError('');
    try {
      const updated = await api.problemAction(
        id,
        input,
        supervisor.begin(
          input.action === 'verify'
            ? 'Running independent checks'
            : input.action === 'observe'
              ? 'Recording observation'
              : input.action === 'compare'
                ? 'Requesting independent designs'
                : input.action === 'review'
                  ? 'Requesting independent review'
                  : input.action === 'start'
                    ? 'Preparing agent handoff'
                    : 'Checking acceptance'
        )
      );
      if (input.action !== 'accept') supervisor.clear();
      setData(updated);
      setIndex(undefined);
      setTab(input.action === 'compare' ? 'plan' : 'result');
      if (input.action === 'compare') setApproach(undefined);
      if (input.action === 'start') setDirection('');
      await refresh();
    } catch (e) {
      supervisor.stop((e as Error).message);
      setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }
  const back = (
    <Button variant="ghost" disabled={!!busy} onClick={() => select()}>
      ← Goals
    </Button>
  );
  const warning = error && (
    <p role="alert">
      {error}{' '}
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setError('');
          setReload((n) => n + 1);
        }}
      >
        Refresh
      </Button>
    </p>
  );
  if (!data)
    return (
      <div className="view-container problems">
        {back}
        {warning || <Orbit />}
      </div>
    );
  const { plan, attempts, revision, acceptedAt } = data;
  const selected = index ?? attempts.length - 1;
  const current = selected === attempts.length - 1;
  const attempt = attempts[selected];
  const review = attempt?.review;
  const contract =
    !attempt && draft && draft.baseCommit === data.contract?.baseCommit ? draft : data.contract;
  const stale = current && data.evidenceStale;
  const evidence = evaluationState(contract, attempt, stale);
  const { commands, evaluation, verified, ready, grades, passed, complete } = evidence;
  const action = snapshot.goalActions?.find((a) => a.id === data.origin?.id);
  const status = workPlanStatus(data, selected, evidence, originDeleted);
  const needsRevision = status === 'Needs revision';
  const failed = grades.filter((g) => g.status === 'fail').length;
  const unknown = grades.length - passed - failed;
  const needsReview = contract?.rules.every((r) => r.stage === 'observe');
  const observationCount = contract?.rules.filter((r) => r.stage === 'observe').length ?? 0;
  const view = tab ?? (attempt ? 'result' : 'plan');
  const comparison = plan.comparison;
  const recommended =
    comparison?.recommendation === 'combined' ? 2 : comparison?.recommendation === 'B' ? 1 : 0;
  const chosen = data.approach ?? approach ?? recommended;
  const count = comparison?.synthesis ? 3 : 2;
  const labels = comparison
    ? ['A · ' + agentNames[comparison.authors.A], 'B · ' + agentNames[comparison.authors.B], 'Combined']
    : [];
  const choices = plan.approaches.map((option, i) => (
    <button key={i} disabled={!!attempt || !!busy} aria-pressed={chosen === i} onClick={() => setApproach(i)}>
      <span>
        {comparison
          ? i < count
            ? labels[i] + (i === recommended ? ' · Recommended' : '')
            : 'Original ' + (i - count + 1)
          : data.origin
            ? 'Chosen direction'
            : i === 0
              ? 'Recommended'
              : 'Alternative'}
      </span>
      <strong>{option.name}</strong>
      {option.tradeoff}
    </button>
  ));
  const retry = status === 'Retry needed';
  const blocked = data.status === 'closed' || data.status === 'awaiting_approval' || data.status === 'merged';
  function inspect(i: number) {
    supervisor.clear();
    setIndex(i);
    setTab('result');
    setError('');
  }
  const launch = (
    <div className="problem-stack work-launch">
      <textarea
        aria-label="Additional direction"
        maxLength={4000}
        value={direction}
        disabled={!!busy}
        rows={3}
        onChange={(e) => setDirection(e.target.value)}
        placeholder={
          attempt ? 'Add a decision or feedback (optional)…' : 'Add constraints or direction (optional)…'
        }
      />
      <div className="problem-line">
        <Picker
          className="compact-select"
          label="Implementation agent"
          value={provider}
          options={agentOptions}
          onChange={setProvider}
          disabled={!!busy}
        />
        <Button
          disabled={!!busy || needsReview || data.originSuperseded || originDeleted || missingAuth}
          busyLabel={busy === 'start' && 'Starting…'}
          onClick={() =>
            act({
              action: 'start',
              revision,
              provider,
              direction,
              approach: chosen,
              contract: attempt ? undefined : contract,
            })
          }
        >
          {attempt ? 'Start revision v' + (attempts.length + 1) : 'Start work'}{' '}
          <RodeoIcon name="arrowRight" />
        </Button>
      </div>
      <p>
        {missingAuth
          ? 'Configure ' + agentNames[provider] + ' for Apple VM in System → Agents.'
          : attempt
            ? 'A fresh Apple VM starts from the current worktree. Changes stay local for review.'
            : 'The agent works in an Apple VM. Successful changes return to a separate worktree.'}
      </p>
    </div>
  );
  const criteria = (
    <section className="problem-panel">
      <div className="problem-line">
        <h3>Acceptance criteria</h3>
        {!!grades.length && view !== 'plan' && (
          <strong>
            {passed} / {plan.criteria.length} passed
          </strong>
        )}
      </div>
      {contract && (
        <div className="evaluation-summary">
          <div className="problem-line">
            <strong>
              {commands.length
                ? commands.length + ' required ' + (commands.length === 1 ? 'check' : 'checks')
                : 'No automated checks configured'}
              {observationCount > 0 && ' · ' + observationCount + ' to observe'}
            </strong>
            <small title={contract.baseCommit}>
              {attempt ? 'Locked' : 'Base'} · {contract.baseCommit.slice(0, 8)}
            </small>
          </div>
          {!attempt && (
            <p>
              Choose how to verify each criterion. Starting work locks these choices for every revision.
              Project scripts run in a fresh Apple VM.
            </p>
          )}
          {needsReview && <p role="alert">Keep at least one criterion in review.</p>}
        </div>
      )}
      <ol className="problem-checks">
        {plan.criteria.map((criterion, i) => {
          const rule = contract?.rules[i];
          const check = view === 'plan' ? undefined : grades[i];
          const failed =
            view === 'result' &&
            rule?.checks.some((name) =>
              evaluation?.checks.some((c) => c.command === name && c.status === 'fail')
            );
          const assessment = view === 'plan' ? comparison?.assessments[i] : undefined;
          return (
            <li key={i}>
              <div className="problem-check" data-grade={failed ? 'fail' : check?.status}>
                <span>
                  {failed
                    ? 'Failed'
                    : check
                      ? { pass: 'Passed', fail: 'Failed', unknown: 'Unverified' }[check.status]
                      : String(i + 1).padStart(2, '0')}
                </span>
                <div>
                  {criterion}
                  {rule &&
                    contract &&
                    (!attempt ? (
                      <RulePicker
                        rule={rule}
                        options={data.availableChecks ?? []}
                        index={i}
                        disabled={!!busy}
                        update={(next) =>
                          setDraft({
                            ...contract,
                            rules: contract.rules.map((r, j) => (j === i ? next : r)),
                          })
                        }
                      />
                    ) : (
                      <div className="evaluation-method">
                        {rule.stage === 'observe'
                          ? 'Observed outcome'
                          : ['Review', ...rule.checks].join(' + ')}
                      </div>
                    ))}
                  {check &&
                    (check.observation ? (
                      <ObservationRecord record={check.observation} />
                    ) : (
                      <details className="work-evidence">
                        <summary>Review evidence</summary>
                        <ReadingText text={check.evidence} />
                      </details>
                    ))}
                  {rule?.stage === 'observe' &&
                    current &&
                    ready &&
                    !acceptedAt &&
                    view === 'result' &&
                    !running &&
                    !blocked && (
                      <ObservationForm key={revision} index={i} revision={revision} busy={!!busy} act={act} />
                    )}
                  {assessment && (
                    <p className="design-assessment">
                      <b>{assessment.preference === 'tie' ? 'Tie' : 'Favors ' + assessment.preference}</b> ·{' '}
                      {assessment.reason}
                    </p>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
  return (
    <div className="view-container problems problem-detail" data-reading={reading} id={'problems-' + id}>
      <div className="problem-tools work-crumb">
        {back}
        <span>/</span>
        {name}
        {data.origin?.actionPlanId && !originDeleted && (
          <Button className="work-back" size="sm" variant="ghost" onClick={() => select(data.origin!.id)}>
            ← Back to action
          </Button>
        )}
        {snapshot.problemTrash && (
          <DeleteProblem
            item={data}
            refresh={refresh}
            back={() => select()}
            disabled={!!busy || running || data.status === 'awaiting_approval'}
          />
        )}
      </div>
      {originDeleted ? (
        <p role="alert">The original record is in Trash. Restore it before starting new work.</p>
      ) : (
        data.originSuperseded && (
          <p role="alert">
            Newer evidence or another round superseded this plan. Return to the original record for the
            current direction.
          </p>
        )
      )}
      <h2>
        {snapshot.workSignals?.[id] && <WorkMark signal={snapshot.workSignals[id]} size={18} />} {data.title}
      </h2>
      {view === 'plan' || !attempt ? (
        <>
          <ReadingText text={plan.objective} />
          {data.origin && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => select(data.origin!.id + '/runs/' + data.origin!.round)}
            >
              ←{' '}
              {snapshot.goalActions?.some((a) => a.id === data.origin?.id)
                ? 'Action decision'
                : 'Investigation'}{' '}
              · Run {data.origin.round}
            </Button>
          )}
        </>
      ) : (
        action && <p className="work-purpose">Purpose · {action.actionOrigin.title}</p>
      )}
      <div className="problem-line problem-tabs">
        <Segments<Tab> label="Problem views" value={view} options={tabs} onChange={setTab} />
        {attempts.length > 0 && view === 'result' && (
          <Picker
            className="compact-select"
            label="Revision"
            value={String(selected)}
            onChange={(n) => inspect(Number(n))}
            options={attempts
              .map((a, i) => ({
                value: String(i),
                label: 'v' + (i + 1) + ' · ' + agentNames[a.provider],
              }))
              .reverse()}
          />
        )}
        <ReadingToggle reading={reading} onChange={setReading} />
      </div>
      {warning}
      {stale && view === 'result' && (
        <p role="alert">
          The worktree or report has changed since verification.{' '}
          {commands.length ? 'Rerun the checks and review this version.' : 'Review this version again.'}
        </p>
      )}
      {supervisor.timeline(!!busy)}
      {view === 'plan' && <SavedActivity title="Rodeo activity · Planning" events={data.planActivity} />}
      {view === 'plan' && (
        <SavedActivity title="Rodeo activity · Design review" events={comparison?.activity} />
      )}
      {view === 'plan' || !attempt ? (
        <div className="problem-grid">
          <div className="problem-stack">
            {!attempt && view !== 'plan' && (
              <p>Start work from this plan to see a result and review history.</p>
            )}
            <section className="problem-panel">
              <h3>Original request</h3>
              <p className="problem-request">{data.prompt}</p>
              {!data.origin && !comparison && !attempt && (
                <div className="design-invite">
                  <div>
                    <strong>Get a second perspective</strong>
                    <p>
                      Claude and Codex each draft a new design using the same criteria and project excerpts. A
                      fresh Claude session compares them and can combine them. Your original options stay
                      available.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    busyLabel={busy === 'compare' && 'Comparing designs…'}
                    onClick={() => act({ action: 'compare', revision })}
                  >
                    <RodeoIcon name="branch" /> Compare agent designs
                  </Button>
                </div>
              )}
              {comparison && (
                <div className="design-decision">
                  <div className="problem-line">
                    <strong>Reviewer recommends {labels[recommended]}</strong>
                    <small>Claude · blind review</small>
                  </div>
                  <ReadingText text={comparison.rationale} />
                </div>
              )}
              <h3>{attempt ? 'Design choice' : 'Choose a design'}</h3>
              <div className="problem-designs">{comparison ? choices.slice(0, count) : choices}</div>
              {comparison && choices.length > count && (
                <details className="original-designs" open={chosen >= count || undefined}>
                  <summary>Original designs · {choices.length - count}</summary>
                  <div className="problem-designs">{choices.slice(count)}</div>
                </details>
              )}
              {comparison?.synthesis && (
                <details className="design-merge" open={chosen === 2 || undefined}>
                  <summary>How the combined design works</summary>
                  <dl>
                    <dt>From {labels[0]}</dt>
                    <dd>{comparison.synthesis.fromA}</dd>
                    <dt>From {labels[1]}</dt>
                    <dd>{comparison.synthesis.fromB}</dd>
                    <dt>How conflicts are resolved</dt>
                    <dd>{comparison.synthesis.resolution}</dd>
                  </dl>
                </details>
              )}
            </section>
            <section className="problem-panel">
              <h3>Work plan</h3>
              {comparison && <p className="chosen-design">{plan.approaches[chosen].name}</p>}
              <ol className="problem-steps">
                {(plan.approaches[chosen].steps ?? plan.steps).map((step, i) => (
                  <li key={i}>
                    <strong>{step.title}</strong>
                    <ReadingText text={step.deliverable} />
                  </li>
                ))}
              </ol>
            </section>
          </div>
          <aside className="problem-stack">
            {criteria}
            {!attempt && <section className="problem-panel">{launch}</section>}
          </aside>
        </div>
      ) : view === 'history' ? (
        <section className="problem-panel">
          <h3>Review history</h3>
          {attempts
            .map((a, i) => (
              <article key={a.sessionId} className="problem-history">
                <div className="problem-line">
                  <strong>
                    v{i + 1} · {agentNames[a.provider]}
                  </strong>
                  <span>{date(a.startedAt)}</span>
                </div>
                {a.direction && <p>{a.direction}</p>}
                <p>
                  {i === attempts.length - 1 && running ? (
                    <>
                      <WorkMark signal={{ state: 'live', label: 'Implementing' }} /> Working
                    </>
                  ) : (
                    (a.review?.summary ??
                    (i === attempts.length - 1 ? 'Awaiting review' : 'No review recorded'))
                  )}
                </p>
                {a.evaluations?.map((run, n) => (
                  <details key={run.id}>
                    <summary>
                      Verification {n + 1} · {date(run.startedAt)}
                    </summary>
                    <CheckResults run={run} />
                  </details>
                ))}
                {a.observations?.map((record, n) => (
                  <ObservationRecord key={n} record={record} />
                ))}
                {a.earlierReviews?.map((past, n) => (
                  <details key={n}>
                    <summary>Earlier review · {date(past.reviewedAt)}</summary>
                    <ReadingText text={past.summary} />
                    <SavedActivity title="Rodeo activity · Earlier review" events={past.activity} />
                    {past.checks.map((check, j) => (
                      <p key={j}>
                        {plan.criteria[j]} · {check.status} — {check.evidence}
                      </p>
                    ))}
                  </details>
                ))}
                <div className="problem-line">
                  <span>
                    {a.review &&
                      evaluationState(contract, a).passed + ' / ' + plan.criteria.length + ' passed'}{' '}
                    {i === attempts.length - 1 && acceptedAt && '· Accepted'}
                  </span>
                  <Button variant="outline" onClick={() => inspect(i)}>
                    Inspect v{i + 1}
                  </Button>
                </div>
              </article>
            ))
            .reverse()}
        </section>
      ) : (
        <div className="problem-stack work-summary" key={attempt.sessionId}>
          <div className="problem-grid">
            <section className="problem-panel problem-stack work-verdict">
              <div className="problem-line">
                <strong
                  className="work-status"
                  data-tone={
                    !current ? 'past' : acceptedAt || complete ? 'done' : running ? 'running' : 'attention'
                  }
                >
                  {status}
                </strong>
                {!!grades.length && (
                  <div className="problem-tools work-scores">
                    <span>{passed} passed</span>
                    {failed > 0 && <span>{failed} failed</span>}
                    {unknown > 0 && <span>{unknown} unverified</span>}
                  </div>
                )}
              </div>
              {review ? (
                <WorkPlanReview
                  review={review}
                  current={current && !stale && !data.originSuperseded && !originDeleted && !!grades.length}
                  showNext={needsRevision}
                />
              ) : (
                <>
                  <h3>What this work is testing</h3>
                  <ReadingText text={plan.objective} />
                </>
              )}
            </section>
            <aside className="problem-stack work-controls">
              <section className="problem-panel problem-stack work-decision">
                {!current ? (
                  <>
                    <h3>Viewing v{selected + 1}</h3>
                    <p>Decisions apply to the latest revision.</p>
                    <Button variant="outline" onClick={() => inspect(attempts.length - 1)}>
                      Return to latest
                    </Button>
                  </>
                ) : acceptedAt ? (
                  <>
                    <h3>Accepted {date(acceptedAt)}</h3>
                    <p>Acceptance closes this review. Release is a separate step.</p>
                    {action && !data.originSuperseded && !originDeleted && (
                      <Button variant="outline" onClick={() => select(action.id + '/next')}>
                        View action <RodeoIcon name="arrowRight" />
                      </Button>
                    )}
                  </>
                ) : running ? (
                  <>
                    <h3>{agentNames[attempt.provider]} is working</h3>
                    <p>No action needed while the agent prepares its report.</p>
                    <Button variant="outline" onClick={() => openRun(attempt.runId)}>
                      View live run
                    </Button>
                  </>
                ) : data.origin && (data.originSuperseded || originDeleted) ? (
                  <>
                    <h3>Review the current plan</h3>
                    <p>
                      {originDeleted
                        ? 'Restore the original record from Trash to continue.'
                        : 'The original decision has changed. Check the latest direction before continuing.'}
                    </p>
                    <Button variant="outline" onClick={() => select(data.origin!.id)}>
                      View original record
                    </Button>
                  </>
                ) : blocked ? (
                  <>
                    <h3>Run status · {data.status}</h3>
                    <Button variant="outline" onClick={() => openRun(attempt.runId)}>
                      Inspect transcript
                    </Button>
                  </>
                ) : (
                  <>
                    {needsRevision ? (
                      <>
                        <h3>Request a revision</h3>
                        <p>
                          {agentNames[provider]} will use the report and review to address the gaps and
                          retest. Add direction only if needed.
                        </p>
                        {launch}
                      </>
                    ) : retry ? (
                      <>
                        <h3>Retry this work</h3>
                        <p>
                          The last run did not produce a usable result. Check the transcript before trying
                          again.
                        </p>
                        {launch}
                      </>
                    ) : !verified ? (
                      <>
                        <h3>Verify this version</h3>
                        <p>Run the required checks below. They must pass before review.</p>
                      </>
                    ) : complete ? (
                      <>
                        <h3>Accept this version</h3>
                        <p>All criteria passed. Accepting closes this review. Shipping stays separate.</p>
                        <Button
                          disabled={!!busy}
                          busyLabel={busy === 'accept' && 'Accepting…'}
                          onClick={() => act({ action: 'accept', revision })}
                        >
                          Accept v{selected + 1}
                        </Button>
                      </>
                    ) : ready ? (
                      <>
                        <h3>Record observations</h3>
                        <p>
                          Add the missing results under Acceptance criteria below. Each outcome needs passing
                          evidence.
                        </p>
                      </>
                    ) : (
                      <>
                        <h3>Request a review</h3>
                        <p>
                          A fresh agent session will check the report, worktree and test results against the
                          criteria.
                        </p>
                      </>
                    )}
                    {!retry && verified && (
                      <div className="work-repeat">
                        {review && !!grades.length && (
                          <p>
                            Only need a second opinion? Review the same version again without changing the
                            work.
                          </p>
                        )}
                        <Button
                          variant={review && grades.length ? 'outline' : 'default'}
                          disabled={!!busy}
                          busyLabel={busy === 'review' && 'Reviewing…'}
                          onClick={() => act({ action: 'review', revision })}
                        >
                          {review ? 'Review again' : 'Review result'}
                        </Button>
                      </div>
                    )}
                    {!needsRevision && !retry && (review || (evaluation && !verified)) && (
                      <details>
                        <summary>Revise this version</summary>
                        {launch}
                      </details>
                    )}
                  </>
                )}
              </section>
              {!!commands.length && (
                <section className="problem-panel problem-stack">
                  <div className="problem-line">
                    <h3>Independent checks</h3>
                    <small>{evaluation ? (verified ? 'Passed' : 'Needs attention') : 'Pending'}</small>
                  </div>
                  {evaluation ? (
                    <CheckResults run={evaluation} />
                  ) : (
                    <div className="evaluation-record">
                      {commands.map((c) => (
                        <p key={c}>{c}</p>
                      ))}
                    </div>
                  )}
                  {current && !acceptedAt && !running && !blocked && !retry && (
                    <>
                      <small>
                        Project checks run in a disposable Apple VM with public HTTPS access.
                        {review ? ' Rerunning requires a fresh review.' : ''}
                      </small>
                      <Button
                        disabled={!!busy}
                        variant={verified ? 'outline' : 'default'}
                        busyLabel={busy === 'verify' && 'Running checks…'}
                        onClick={() => act({ action: 'verify', revision })}
                      >
                        {evaluation ? 'Rerun checks' : 'Run checks'}
                      </Button>
                    </>
                  )}
                </section>
              )}
            </aside>
          </div>
          {!(current && running) && criteria}
          <section className="problem-panel work-report">
            <div className="problem-line">
              <h3>
                Agent report · v{selected + 1} · {agentNames[attempt.provider]}
              </h3>
              <div className="problem-tools">
                <Button size="sm" variant="ghost" onClick={() => openRun(attempt.runId)}>
                  Transcript
                </Button>
                {current && (
                  <Button size="sm" variant="outline" onClick={() => openRun(attempt.runId, 'diff')}>
                    Workspace diff
                  </Button>
                )}
              </div>
            </div>
            {attempt.direction && <p>Direction · {attempt.direction}</p>}
            {current && running && (
              <div className="problem-live">
                <div role="status" className="problem-tools">
                  <WorkMark signal={{ state: 'live', label: 'Implementing' }} />{' '}
                  {agentNames[attempt.provider]} is working {live?.model ? '· ' + live.model : ''}
                  {live?.outputTokens !== undefined && (
                    <span>{live.outputTokens.toLocaleString()} output tokens</span>
                  )}
                </div>
                {live && (
                  <Transcript
                    messages={[]}
                    mode="recent"
                    highlight=""
                    live={{
                      ...live,
                      recentSteps: live.recentSteps?.filter((step) => step.kind !== 'thinking'),
                    }}
                  />
                )}
                <small>
                  Rodeo is waiting for the agent report. You can request a review when the run finishes.
                </small>
              </div>
            )}
            <details key={attempt.sessionId} open={reading || !review || (current && running)}>
              <summary>Full report{review?.diffStat ? ' · ' + review.diffStat : ''}</summary>
              <MarkdownView
                content={
                  (current && data.latestResult) || attempt.result || (running ? '' : 'No report available.')
                }
              />
            </details>
            <SavedActivity title={'Rodeo activity · Handoff v' + (selected + 1)} events={attempt.activity} />
            <SavedActivity title={'Rodeo activity · Review v' + (selected + 1)} events={review?.activity} />
          </section>

          {current && running && criteria}
        </div>
      )}
    </div>
  );
}
