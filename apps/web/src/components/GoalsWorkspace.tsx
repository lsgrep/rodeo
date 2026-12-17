import { ActionAlternatives } from './ActionAlternatives';
import { GoalRunView, NextSteps } from './GoalRunView';
import { goalNextSteps } from './goalNextSteps';
import { GoalBreakdown } from './GoalBreakdown';
import type { Selection } from './goalMap';
import { goalStages, type GoalStage } from './goalStages';
import { ResultRows, resultGroups } from './GoalResults';
import { useEffect, useRef, useState } from 'react';
import {
  GitBranch,
  ChartNoAxesCombined,
  ScanSearch,
  CalendarClock,
  Network,
  Layers,
  ArrowLeft,
  PanelRight,
  Pencil,
  RotateCw,
  ChevronRight,
  ArrowUp,
  ArrowRight,
  Circle,
  CircleCheck,
  CircleDashed,
  Ellipsis,
  Sparkles,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  agentNames,
  initialAgents,
  defaultGoalBudget,
  maxGoalBudget,
  defaultGoalId,
  goalProblems,
  goalMetrics,
  goalWorkflows,
  allowsExperiments,
  goalEffects,
  canCheckProblem,
  type GoalCheckCommand,
  type GoalCadence,
  type DashboardSnapshot,
  type ProblemSuggestion,
  type SuggestionChoice,
  type ProblemAdjustment,
} from '@rodeo/protocol';
import { api } from '../api';
import { runSection, shouldInterceptNavigation, type RunView } from '../routing';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Picker } from './Controls';
import { DeleteItem } from './DeleteItem';
import { DeleteProblem, RestoreProblem } from './ProblemDeletion';
import { GoalMetricsPanel } from './GoalMetricsPanel';
import { ProblemComposer, useSupervisor } from './Problems';
import { ProjectEmblemIcon, RodeoIcon } from './Icons';
import { WorkMark } from './ActivityMotion';
import './goals.css';

type Navigation = {
  snapshot: DashboardSnapshot;
  project: string;
  goalId?: string;
  openGoal: (id?: string) => void;
  openProblem: (id: string) => void;
};
type Props = Navigation & {
  engineRun?: string;
  runView: RunView;
  goalSection?: string;
  onGoalSection: (section?: string) => void;
  projectFilter?: React.ReactNode;
  refresh: () => Promise<void>;
  createGoal: () => void;
  editGoal: (id: string) => void;
  openRun: (id: string) => void;
};
function groups({ snapshot, project }: Navigation) {
  const projects = snapshot.projects.filter((p) => project === 'all' || p.id === project);
  const goals = snapshot.goals.filter((g) => project === 'all' || g.projectId === project);
  // The fallback ID keeps old links and one-off work accessible. It isn't a goal.
  const standalone = new Set([
    ...(snapshot.goalResults ?? []).map((r) => r.goalId),
    ...(snapshot.goalActions ?? []).map((a) => a.goalId),
    ...(snapshot.problems ?? []).map((p) => p.goalId),
    ...(snapshot.suggestions ?? []).map((s) => s.goalId),
  ]);
  const entries = [
    ...goals.map((goal) => ({ goal, id: goal.id, title: goal.title, projectId: goal.projectId })),
    ...projects
      .filter((p) => standalone.has(defaultGoalId(p.id)))
      .map((p) => ({
        goal: undefined,
        id: defaultGoalId(p.id),
        title: 'Standalone problems',
        projectId: p.id,
      })),
  ];
  return entries.map((e) => {
    const problems = goalProblems(snapshot.problems ?? [], e.id);
    const suggestions = snapshot.suggestions?.filter((s) => s.goalId === e.id) ?? [];
    const open = problems.filter((p) => p.state === 'Open').length;
    const working = problems.filter((p) => p.state === 'Working').length;
    const signal = snapshot.workSignals?.[e.id];
    const solved = problems.filter((p) => p.state === 'Solved').length;
    const actions = (snapshot.goalActions ?? []).filter((a) => a.goalId === e.id);
    const results = (snapshot.goalResults ?? []).filter(
      (r) => r.goalId === e.id && r.projectId === e.projectId
    );
    const observations = resultGroups(actions, results);
    return {
      ...e,
      project: projects.find((p) => p.id === e.projectId),
      problems,
      actions,
      results,
      observations,
      suggestions,
      open,
      working,
      signal,
      solved,
    };
  });
}
type Group = ReturnType<typeof groups>[number];
type Row = Group['problems'][number];

function checkedDate(at: string) {
  return new Date(at).toLocaleString(undefined, {
    year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function section(row: Row, signals: DashboardSnapshot['workSignals']) {
  const signal = signals?.[row.id];
  if (row.state === 'Dropped') return 'Dropped';
  if (signal?.state === 'live') return 'In progress';
  if (row.state === 'Solved') return row.investigation === 'Answered' ? 'Answered' : 'Completed';
  if (row.investigation === 'Partial answer') return 'Partial findings';
  if (signal?.state === 'review') return 'Needs review';
  if (row.investigation === 'Paused' || signal?.state === 'error') return 'Paused';
  return 'Ready';
}

export function GoalTree(props: Navigation & { selected?: string; resultAction?: string }) {
  const [expanded, toggle] = useState<Record<string, boolean>>({});
  const entries = groups(props);
  if (!entries.length) return null;
  return (
    <nav className="goal-tree" aria-label="Goal problems">
      {entries.map((g) => {
        const label = g.goal ? g.title : (g.project?.name ?? g.projectId) + ' · Standalone';
        const active = g.id === props.goalId;
        const entries = [...g.problems, ...g.actions];
        const expandable = !!(entries.length || g.observations.length);
        const visible = expanded[g.id] ?? (active && !!(props.selected || props.resultAction));
        return (
          <div key={g.id}>
            <div className="gt-line" data-active={active}>
              <button
                disabled={!expandable}
                aria-label={'Expand ' + label}
                aria-expanded={expandable && visible}
                onClick={() => toggle({ ...expanded, [g.id]: !visible })}
              >
                <ChevronRight size={13} />
              </button>
              <button onClick={() => props.openGoal(g.id)} title={label}>
                {label}
              </button>
              {g.signal && (!visible || !entries.some((p) => props.snapshot.workSignals?.[p.id])) && (
                <WorkMark signal={g.signal} size={13} />
              )}
              <span title={g.open + g.working + ' unresolved'}>{g.open + g.working}</span>
              {!!g.suggestions.length && <b title="Suggested">+{g.suggestions.length}</b>}
            </div>
            {visible &&
              entries.map((p) => (
                <div key={p.id}>
                  {g.actions.length > 0 && (p === g.actions[0] || p === g.problems[0]) && (
                    <div className="gt-section">{p.actionOrigin ? 'Actions' : 'Problems'}</div>
                  )}
                  <button
                    title={p.title}
                    className="gt-child"
                    data-active={props.selected === p.id}
                    onClick={() => props.openProblem(p.id)}
                  >
                    {props.snapshot.workSignals?.[p.id] && (
                      <WorkMark signal={props.snapshot.workSignals[p.id]} size={13} />
                    )}
                    <span>{p.title}</span>
                  </button>
                </div>
              ))}
            {visible && g.observations.length > 0 && (
              <>
                <div className="gt-section">Results</div>
                {g.observations.map((row) => (
                  <button
                    className="gt-child"
                    data-active={props.resultAction === row.id}
                    key={row.id}
                    title={row.question}
                    onClick={() => {
                      location.hash = '#results/' + row.id;
                    }}
                  >
                    <ChartNoAxesCombined size={13} />
                    <span>{row.latest?.measure?.label ?? row.question}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function GoalsWorkspace(props: Props) {
  const { snapshot, project, goalId, openGoal, openProblem, refresh } = props;
  const [mode, change] = useState<'new' | 'trash'>();
  if (goalId) {
    const group = groups({ ...props, project: 'all' }).find((g) => g.id === goalId);
    if (group) return <GoalPage key={group.id} group={group} {...props} />;
    return (
      <div className="view-container problems">
        <Button variant="ghost" onClick={() => openGoal()}>
          <ArrowLeft /> Goals
        </Button>
        <h2>Goal unavailable</h2>
        <p>This goal may have been removed or moved to another project.</p>
      </div>
    );
  }
  const trash = (snapshot.problemTrash ?? []).filter((p) => project === 'all' || p.projectId === project);
  const all = groups(props);
  return (
    <div className="view-container problems goal-space goal-index">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="goal" size={19} /> Goals
          </h2>
        </div>
        <div className="problem-tools">
          {props.projectFilter}
          {(!!trash.length || mode === 'trash') && (
            <Button variant="ghost" onClick={() => change(mode === 'trash' ? undefined : 'trash')}>
              <Trash2 />
              {mode === 'trash' ? 'Back to goals' : 'Trash · ' + trash.length}
            </Button>
          )}
          <Button variant="outline" onClick={() => change(mode === 'new' ? undefined : 'new')}>
            {mode === 'new' ? 'Close' : 'New problem'}
          </Button>
          <Button onClick={props.createGoal}>
            <Plus />
            New Goal
          </Button>
        </div>
      </div>
      {mode === 'trash' ? (
        <section className="problem-panel problem-list">
          <h3>Trash</h3>
          {trash.map((item) => (
            <RestoreProblem
              key={item.id}
              item={item}
              projectName={snapshot.projects.find((p) => p.id === item.projectId)?.name ?? item.projectId}
              refresh={async () => {
                if (trash.length === 1) change(undefined);
                await refresh();
              }}
            />
          ))}
        </section>
      ) : (
        <>
          {mode === 'new' && (
            <ProblemComposer
              snapshot={snapshot}
              project={project}
              refresh={refresh}
              select={(id) => id && openProblem(id)}
            />
          )}
          {!all.length && !mode && (
            <p>Create a goal to track an outcome, or choose New problem to work without a goal.</p>
          )}
          {!!all.length && (
            <div className="goal-list">
              <div className="goal-list-row goal-labels" aria-hidden="true">
                <span>Goal</span>
                <span>Progress</span>
                <span>Work</span>
                <span>Last run</span>
              </div>
              {all.map((group) => (
                <GoalRow key={group.id} group={group} snapshot={snapshot} openGoal={openGoal} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ProjectName({ group }: { group: Group }) {
  return (
    <span className="goal-project">
      {group.project && (
        <ProjectEmblemIcon emblem={group.project.emblem} icon={group.project.icon} size={14} />
      )}
      {group.project?.name ?? group.projectId}
    </span>
  );
}

function GoalRow({ group: g, snapshot, openGoal }: Pick<Props, 'snapshot' | 'openGoal'> & { group: Group }) {
  const check = snapshot.goalChecks?.[g.id];
  const cycle = check?.cycles?.[0];
  const metric = g.goal && goalMetrics(g.goal)[0];
  const { steps, other } = goalNextSteps(cycle, g.problems, g.actions, g.results);
  const waiting = steps.length + other.length;
  return (
    <a
      className="goal-list-row"
      href={'#goals/' + g.id}
      onClick={(event) => {
        if (!shouldInterceptNavigation(event)) return;
        event.preventDefault();
        openGoal(g.id);
      }}
    >
      <span>
        <ProjectName group={g} />
        <strong>{g.title}</strong>
        {g.goal && g.goal.status !== 'active' && <small>{g.goal.status}</small>}
      </span>
      <span>
        {metric ? (
          <>
            {metric.currentValue ? metric.currentValue + ' → ' : 'Target '}
            {metric.targetValue} {metric.metricLabel}
            {metric.progress !== undefined && (
              <span className="progress-track" aria-label={metric.progress + '%'}>
                <span className="progress-fill" style={{ width: metric.progress + '%' }} />
              </span>
            )}
          </>
        ) : (
          '—'
        )}
      </span>
      <span>
        {g.problems.length} {g.problems.length === 1 ? 'problem' : 'problems'} · {g.actions.length}{' '}
        {g.actions.length === 1 ? 'action' : 'actions'}
        {!!waiting && <small className="goal-waiting">{waiting} waiting on you</small>}
        {!!g.suggestions.length && <small>{g.suggestions.length} suggested</small>}
      </span>
      <span className="goal-last-run">
        {g.signal && <WorkMark signal={g.signal} />}
        {check?.running ? 'Running' : cycle ? checkedDate(cycle.at) : g.goal ? 'No runs yet' : '—'}
      </span>
      <ChevronRight size={16} />
    </a>
  );
}

function GoalPage({ group: g, ...props }: Props & { group: Group }) {
  const { snapshot, refresh, openProblem, openGoal } = props;
  const { id, goal, problems, actions, suggestions, results, observations } = g;
  const check = snapshot.goalChecks?.[id];
  const workflow = check?.workflow ?? goalWorkflows.Solutions;
  const cycles = check?.cycles ?? [];
  const path = goalStages(check, problems, actions, results);
  const [creatingAction, setCreatingAction] = useState(false);
  const stages = [
    { name: 'Problems', count: problems.length, icon: ScanSearch },
    { name: 'Actions', count: actions.length, icon: GitBranch },
    { name: 'Results', count: results.length, icon: ChartNoAxesCombined },
  ] as const;
  const page: GoalStage | 'Runs' =
    stages.find(({ name }) => name.toLowerCase() === props.goalSection)?.name ??
    (goal ? 'Runs' : path.follow);
  const selectRun = (run?: string, view?: RunView) => props.onGoalSection(runSection(run, view));
  const allWork = page !== 'Runs';
  const lastRunSection = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (page === 'Runs')
      lastRunSection.current =
        props.goalSection === 'engine' ? runSection(props.engineRun, props.runView) : undefined;
  }, [page, props.engineRun, props.runView, props.goalSection]);
  const latest = goalNextSteps(cycles[0], problems, actions, results);
  const pending = [...latest.steps, ...latest.other];
  const tabs = !!(goal || actions.length || results.length);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [page, props.engineRun]);
  const [composer, compose] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState('');
  const [status, message] = useState('');
  const supervisor = useSupervisor();
  const recent = cycles[0]?.events.findLast((e) => e.actionId || e.problemId);
  const target =
    actions.find((a) => a.id === recent?.actionId) ??
    problems.find((p) => p.id === recent?.problemId && !p.dropReason);
  const [sending, setSending] = useState(false);
  async function command(input: GoalCheckCommand) {
    setSending(true);
    warn('');
    message('');
    try {
      await api.checkGoal(id, input);
      if (input.action === 'run') {
        select(undefined);
        selectRun();
      }
      await refresh();
    } catch (err) {
      warn((err as Error).message);
    } finally {
      setSending(false);
    }
  }
  const sections = [
    'In progress',
    'Needs review',
    'Paused',
    'Ready',
    'Partial findings',
    'Answered',
    'Completed',
    'Dropped',
  ]
    .map((label) => ({ label, items: problems.filter((p) => section(p, snapshot.workSignals) === label) }))
    .filter((s) => s.items.length);
  const eligible = problems.filter(canCheckProblem);
  const findings = eligible.filter(
    (p) => p.lastCheck && ['Partial answer', 'Answered', 'Answer ready'].includes(p.investigation!)
  );
  const active = goal?.status === 'active';
  const checking = !!check?.running;
  const blocked = !snapshot.goalChecks || busy || sending || (!!g.signal && g.signal.state === 'live');
  const current = problems.find((p) => p.id === check?.currentId);
  const stage = current?.lastCheck?.stage;
  const action = stage === 'verify' ? 'Verifying' : stage === 'collect' ? 'Reading evidence' : 'Planning';
  const directed = workflow.verified === 'design' || workflow.partial === 'design';
  const canStart =
    (directed &&
      (workflow.discover || actions.some((a) => !a.dropReason && a.actionState.phase !== 'complete'))) ||
    observations.some((row) => row.released) ||
    eligible.length > 0 ||
    (workflow.discover && workflow.entry === 'fresh') ||
    (workflow.discover && problems.every((p) => p.state === 'Solved' || p.state === 'Dropped'));

  const defaults = snapshot.agentDefaults ?? initialAgents;
  const agent = agentNames[defaults.provider];
  const { model, effort } = defaults[defaults.provider];
  const discoveryLabel = [
    agent,
    model || 'CLI default model',
    effort ? effort + ' effort' : 'CLI default effort',
  ].join(' · ');
  const runs = snapshot.runs.filter((r) => r.goalId === id);
  const history = [
    ...(goal?.ledger ?? []).map((l) => ({
      id: l.runId || l.sessionId,
      title: l.title,
      value: l.measuredValue,
      summary: l.summary,
      at: l.createdAt,
    })),
    ...runs
      .filter((r) => !goal?.ledger.some((l) => l.runId === r.id))
      .map((r) => ({ id: r.id, title: r.title, value: r.measuredValue, summary: '', at: r.updatedAt })),
  ];
  const linked = snapshot.routines.filter((r) => r.goalId === id).length;
  const initial = !canStart
    ? 'Open All work and add a problem to begin.'
    : allowsExperiments(workflow)
      ? 'Run this goal to investigate what could move the target and prepare a reversible test.'
      : 'Run this goal to investigate the most promising questions and gather evidence.';
  // Follow the available space until the user explicitly chooses a panel state.
  const [details, showDetails] = useState<boolean>();
  const layout = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!layout.current) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width > 880));
    observer.observe(layout.current);
    return () => observer.disconnect();
  }, []);
  const [selection, select] = useState<Selection>();
  const panelOpen = details ?? wide;
  const inspecting = page === 'Runs' && !!selection;
  useEffect(() => {
    select(undefined);
  }, [page]);
  const options = [
    { value: defaultGoalId(g.projectId), label: 'No goal' },
    ...snapshot.goals
      .filter((o) => o.projectId === g.projectId)
      .map((o) => ({ value: o.id, label: o.title })),
  ];
  async function find() {
    setBusy(true);
    warn('');
    message('');
    try {
      const count = await api.findProblems(id, supervisor.begin('Finding problems · ' + g.title));
      await refresh();
      if (!count) message('No new problems surfaced. Add a problem or revisit after new evidence arrives.');
    } catch (e) {
      warn((e as Error).message);
      supervisor.stop((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="problems goal-page" id={'goals-' + id} tabIndex={-1} aria-labelledby="goal-title">
      <header className="goal-header">
        <div className="problem-line">
          <div className="goal-breadcrumb">
            <button onClick={() => openGoal()}>
              <ArrowLeft size={14} /> Goals
            </button>
            <ChevronRight size={13} />
            <ProjectName group={g} />
            {goal && (
              <span className="goal-status" data-active={active}>
                {checking ? 'Running' : goal.status}
              </span>
            )}
          </div>
          {goal && (
            <div className="problem-tools">
              <Button size="sm" variant="ghost" onClick={() => props.editGoal(id)}>
                <Pencil /> Edit
              </Button>
              <DeleteItem
                compact
                kind="goal"
                title={g.title}
                description={
                  (linked ? linked + ' linked routines will continue without this goal. ' : '') +
                  'Linked problems and actions will stay in this project. Past runs stay in Runs. You can restore this goal in System Upgrades.'
                }
                remove={async () => {
                  await api.deleteGoal(id, snapshot.systemVersion);
                  await refresh();
                  openGoal();
                }}
              />
            </div>
          )}
        </div>
        <div className="problem-line goal-title-line">
          <h1 id="goal-title">{g.title}</h1>
          {goal && (
            <div className="problem-tools" role="group" aria-label="Goal checks">
              {active && check?.nextAt && <small>Next check · {checkedDate(check.nextAt)}</small>}
              {directed && !checking && (
                <Picker
                  className="compact-select"
                  label="Moves per goal run"
                  title="Each move discovers options, investigates a question, or advances one action. A move can use several agent calls."
                  value={String(workflow.workBudget ?? defaultGoalBudget)}
                  disabled={!snapshot.goalChecks || sending || !active}
                  options={Array.from({ length: maxGoalBudget }, (_, i) => ({
                    value: String(i + 1),
                    label: i === 0 ? '1 move' : i + 1 + ' moves',
                  }))}
                  onChange={(value) =>
                    command({ action: 'workflow', workflow: { ...workflow, workBudget: Number(value) } })
                  }
                />
              )}
              <Picker<GoalCadence>
                className="compact-select"
                icon={<CalendarClock size={14} />}
                label="Goal check schedule"
                disabled={!snapshot.goalChecks || checking || sending || (!active && !check?.nextAt)}
                options={[
                  { value: 'manual', label: 'Manual' },
                  { value: 'daily', label: 'Daily' },
                  { value: 'weekly', label: 'Weekly' },
                ]}
                value={check?.cadence ?? 'manual'}
                onChange={(cadence) => command({ action: 'schedule', cadence })}
              />
              {checking ? (
                <Button
                  variant="outline"
                  disabled={sending || check?.stopping}
                  onClick={() => command({ action: 'stop' })}
                >
                  {check?.stopping ? 'Stopping…' : 'Stop'}
                </Button>
              ) : (
                <Button disabled={!active || blocked || !canStart} onClick={() => command({ action: 'run' })}>
                  Run goal <ArrowRight />
                </Button>
              )}
            </div>
          )}
        </div>
        {goal && (
          <div className="gc-drive">
            {snapshot.runtimes[defaults.provider]?.vmAuthConfigured === false && (
              <small>Configure {agent} for Apple VM in System → Agents.</small>
            )}
            {!check?.nextAt && !check?.finishedAt && !checking && (
              <small>Via {agent} · Uses agent quota</small>
            )}
            {(!snapshot.goalChecks || !active || checking) && (
              <div className="problem-line" role="status">
                {!snapshot.goalChecks ? (
                  'Goal checks will be available after the server restarts.'
                ) : !active ? (
                  'Automatic checks are off while this goal is ' + goal.status + '.'
                ) : (
                  <span className="gc-working">
                    <WorkMark signal={{ state: 'live', label: 'Running' }} />
                    {check?.cycles?.[0]?.budget && (
                      <span>
                        {check.cycles[0].budget.used} / {check.cycles[0].budget.limit} moves ·{' '}
                      </span>
                    )}
                    {current && stage && !check?.stopping
                      ? action + ' · ' + current.title
                      : check?.message || 'Checking goal'}
                  </span>
                )}
                {checking && check?.currentId && target && !path.discovering && (
                  <Button size="sm" variant="ghost" onClick={() => openProblem(target.id)}>
                    View live <ArrowRight />
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {goal && (
          <div className="gr-stages" role="group" aria-label="Goal views">
            <button
              aria-pressed={page === 'Runs'}
              onClick={() => props.onGoalSection(lastRunSection.current)}
            >
              <Network size={16} /> Orchestration
            </button>
            <button
              aria-pressed={allWork}
              onClick={() => props.onGoalSection(allWork ? page.toLowerCase() : 'problems')}
            >
              <Layers size={15} /> All work
            </button>
            <button
              className="gr-engine"
              aria-expanded={panelOpen && !inspecting}
              aria-controls="goal-details"
              onClick={() => {
                select(undefined);
                showDetails(inspecting || !panelOpen);
              }}
            >
              <PanelRight size={15} /> Goal details
              {!!pending.length && (
                <b className="gr-count" title="Waiting on you">
                  {pending.length}
                </b>
              )}
            </button>
          </div>
        )}
      </header>
      <div className="goal-layout" ref={layout}>
        {page === 'Runs' && goal && (
          <GoalRunView
            goal={goal}
            check={check}
            problems={problems}
            actions={actions}
            results={results}
            suggestions={suggestions}
            overview={props.goalSection !== 'engine'}
            showOverview={() => props.onGoalSection()}
            selection={selection}
            select={select}
            detailsOpen={panelOpen}
            showDetails={showDetails}
            runId={props.engineRun}
            view={props.runView}
            selectRun={selectRun}
            openProblem={openProblem}
            initial={initial}
          />
        )}
        {allWork && (
          <div className="gc-body problem-panel" ref={body}>
            {tabs && (
              <div className="problem-line">
                <div className="or-nav" role="group" aria-label="All work">
                  {stages.map(({ name, icon: Icon, count }) => (
                    <button
                      key={name}
                      aria-pressed={page === name}
                      onClick={() => props.onGoalSection(name.toLowerCase())}
                    >
                      <Icon size={14} /> {name} {count}
                    </button>
                  ))}
                </div>
                {goal && <small>Across all runs</small>}
              </div>
            )}
            {tabs && (
              <div className="gr-phases">
                {path.phases[page].map((phase, index) => (
                  <span
                    key={phase.name}
                    data-tone={phase.tone}
                    aria-current={phase.tone === 'running' ? 'step' : undefined}
                  >
                    {index > 0 && <ChevronRight size={11} aria-hidden="true" />}
                    {phase.name}
                  </span>
                ))}
              </div>
            )}
            {page === 'Results' && <ResultRows rows={observations} />}
            {page === 'Actions' && (
              <section className="gc-actions gc-interventions" aria-label="Actions">
                <div className="problem-line">
                  <small>Changes to try based on problem findings</small>
                  {active && findings.length > 0 && !creatingAction && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={blocked}
                      onClick={() => setCreatingAction(true)}
                    >
                      <Plus /> New action
                    </Button>
                  )}
                </div>
                {creatingAction && (
                  <NewGoalAction
                    findings={findings}
                    actions={actions}
                    disabled={blocked || !active}
                    refresh={refresh}
                    openProblem={openProblem}
                    close={() => setCreatingAction(false)}
                  />
                )}
                {!actions.length && !creatingAction && (
                  <p>Actions are changes to try. Run the goal or create one from a finding.</p>
                )}
                {actions.map((a) => {
                  const { actionOrigin: source, actionState: state } = a;
                  const linked = problems.some((p) => p.id === source.problemId);
                  return (
                    <article key={a.id} data-status={state.status}>
                      <div>
                        <div className="ga-status">
                          <b>{state.label}</b>
                          {state.total > 0 && (
                            <span>
                              {state.completed} of {state.total} steps complete
                              {state.inconclusive ? ' · ' + state.inconclusive + ' inconclusive' : ''}
                            </span>
                          )}
                        </div>
                        <button className="ga-title" onClick={() => openProblem(a.id)}>
                          {a.title}
                        </button>
                        <div className="ga-source">
                          <span>
                            {source.verified ? 'Verified' : 'Partial'} finding ·{' '}
                            {checkedDate(source.checkedAt)}
                          </span>
                          {linked ? (
                            <button title={source.title} onClick={() => openProblem(source.problemId)}>
                              {source.title} ↗
                            </button>
                          ) : (
                            <span>{source.title}</span>
                          )}
                        </div>
                        <ActionAlternatives
                          options={state.alternatives}
                          selected={state.selectedAlternative}
                        />
                      </div>
                      <Button size="sm" variant="outline" onClick={() => openProblem(a.id)}>
                        Open action <ArrowRight />
                      </Button>
                    </article>
                  );
                })}
              </section>
            )}
            <div className="gr-problems" hidden={tabs && page !== 'Problems'}>
              <div className="problem-line gc-actions">
                <div>
                  {goal ? (
                    <small>Questions and findings for this goal</small>
                  ) : (
                    <small>These problems are tracked independently of a goal.</small>
                  )}
                </div>
                <div className="problem-tools">
                  <Button variant="outline" onClick={() => compose(composer !== undefined ? undefined : '')}>
                    {composer !== undefined ? (
                      'Cancel'
                    ) : (
                      <>
                        <Plus />
                        Add problem
                      </>
                    )}
                  </Button>
                  {goal && (
                    <Button
                      variant="outline"
                      disabled={checking || g.signal?.label === 'Finding problems'}
                      title={discoveryLabel}
                      busyLabel={busy && 'Finding problems…'}
                      onClick={find}
                    >
                      <Sparkles />
                      Find problems
                    </Button>
                  )}
                </div>
              </div>
              {composer !== undefined && (
                <ProblemComposer
                  key={composer}
                  initial={composer}
                  project={g.projectId}
                  goalId={id}
                  snapshot={snapshot}
                  refresh={refresh}
                  select={(id) => id && openProblem(id)}
                />
              )}
              {supervisor.timeline(busy)}
              {status && <small role="status">{status}</small>}
              {!problems.length && !suggestions.length && goal && (
                <small>
                  {checking
                    ? 'Rodeo is checking project evidence for a question to investigate…'
                    : workflow.discover
                      ? 'Run this goal to find and investigate its first problem.'
                      : 'Add a problem or enable discovery in Workflow.'}
                </small>
              )}
              {sections.map(({ label, items }) => (
                <div className="gc-group" key={label}>
                  <h4 className="gc-state">
                    {label} <span>{items.length}</span>
                  </h4>
                  {items.map((p) => (
                    <ProblemRow
                      key={p.id + '-' + p.revision}
                      p={p}
                      signals={snapshot.workSignals}
                      options={options}
                      refresh={refresh}
                      openProblem={openProblem}
                      openGoal={openGoal}
                      check={
                        snapshot.goalChecks && active && canCheckProblem(p)
                          ? () => command({ action: 'run', problemId: p.id })
                          : undefined
                      }
                      disabled={checking || blocked}
                    />
                  ))}
                </div>
              ))}
              {!!suggestions.length && (
                <details className="gc-group" open={!problems.length}>
                  <summary>Other suggested problems · {suggestions.length}</summary>
                  <div className="gc-suggestions">
                    {suggestions.map((s) => (
                      <Suggestion key={s.id + '-' + s.revision} s={s} refresh={refresh} />
                    ))}
                  </div>
                </details>
              )}
              {goal?.checklist
                .filter((c) => !c.done && !problems.some((p) => p.title === c.text))
                .map((c) => (
                  <div className="problem-line" key={c.id}>
                    <small>{c.text}</small>
                    <Button variant="outline" size="sm" onClick={() => compose(c.text)}>
                      Turn into a problem
                    </Button>
                  </div>
                ))}
            </div>
          </div>
        )}
        {goal && (
          <aside
            className="goal-details"
            id="goal-details"
            aria-label="Goal details"
            hidden={!panelOpen || inspecting}
          >
            <GoalBreakdown
              goal={goal}
              check={check}
              problems={problems}
              actions={actions}
              results={results}
            />
            {goal.metricLabel && <GoalMetricsPanel goal={goal} refresh={refresh} />}
            {!!pending.length && <NextSteps steps={pending} openProblem={openProblem} />}
            {goal.brief && goal.brief !== g.title && (
              <section className="goal-brief">
                <h3>Goal brief</h3>
                <p>{goal.brief}</p>
              </section>
            )}
            {!!history.length && (
              <details className="gc-group">
                <summary>Linked runs · {history.length}</summary>
                {history.map((h, i) => (
                  <button
                    className="gc-history"
                    key={i}
                    onClick={() => h.id && props.openRun(h.id)}
                    title={h.summary}
                  >
                    <span>{h.title}</span>
                    <small>
                      {h.value && h.value + ' · '}
                      {new Date(h.at).toLocaleDateString()}
                    </small>
                  </button>
                ))}
              </details>
            )}
            <small>
              {agent} · Apple VM · Public HTTPS access · Changes return to a separate worktree for review.
            </small>
          </aside>
        )}
      </div>
    </section>
  );
}

function NewGoalAction({
  findings,
  actions,
  disabled,
  refresh,
  openProblem,
  close,
}: Pick<Props, 'refresh' | 'openProblem'> & {
  findings: Row[];
  actions: Group['actions'];
  disabled: boolean;
  close: () => void;
}) {
  const [sourceId, choose] = useState(
    () => (findings.find((p) => !actions.some((a) => a.actionOrigin.problemId === p.id)) ?? findings[0])?.id
  );
  const source = findings.find((p) => p.id === sourceId);
  const [focus, write] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState('');
  async function create() {
    if (!source || busy || disabled) return;
    setBusy(true);
    warn('');
    try {
      const action = await api.investigate(source.id, {
        action: 'planActions',
        revision: source.revision,
        automatic: true,
        focus: focus.trim(),
      });
      await refresh();
      openProblem(action.id);
    } catch (e) {
      warn((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <section className="gc-suggestion ga-new" aria-label="New action">
      <strong>Start from a finding</strong>
      <Picker
        label="Source problem"
        value={sourceId}
        onChange={choose}
        options={findings.map((p) => ({
          value: p.id,
          label: p.title,
          detail: p.investigation + ' · ' + checkedDate(p.lastCheck!.at),
        }))}
      />
      {source?.lastCheck && (
        <p>
          {source.investigation} · {checkedDate(source.lastCheck.at)}
          <br />
          {source.lastCheck.summary}
        </p>
      )}
      {actions.some((a) => a.actionOrigin.problemId === sourceId) && (
        <small>There’s already an action for this problem. This will create another one.</small>
      )}
      <Input
        aria-label="Action focus"
        placeholder="What change should Rodeo explore? (optional)"
        value={focus}
        maxLength={800}
        onChange={(e) => write(e.target.value)}
      />
      <small>
        Rodeo will compare solutions using agent quota and wait for your decision before building.
      </small>
      {error && <p role="alert">{error}</p>}
      <div className="problem-tools">
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button size="sm" disabled={!source || disabled || busy} onClick={create}>
          {busy ? 'Creating…' : 'Create and compare'} <ArrowRight />
        </Button>
      </div>
    </section>
  );
}

function Suggestion({ s, refresh }: { s: ProblemSuggestion; refresh: Props['refresh'] }) {
  const [mode, set] = useState<'edit' | 'dismiss'>();
  const [title, name] = useState(s.title);
  const [brief, write] = useState(s.brief);
  const [reason, explain] = useState('');
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  async function decide(choice: SuggestionChoice) {
    wait(true);
    warn('');
    try {
      await api.chooseSuggestion(s, choice);
      await refresh();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <article className="gc-suggestion">
      <small>
        <CircleDashed size={13} /> Suggested · {s.kind}
      </small>
      {mode === 'edit' ? (
        <>
          <Input
            aria-label="Problem title"
            maxLength={160}
            value={title}
            onChange={(e) => name(e.target.value)}
          />
          <textarea
            aria-label="Problem statement"
            maxLength={3000}
            rows={3}
            value={brief}
            onChange={(e) => write(e.target.value)}
          />
        </>
      ) : (
        <>
          <strong>{s.title}</strong>
          <p>{s.brief}</p>
        </>
      )}
      <dl>
        <dt>Why</dt>
        <dd>{s.why}</dd>
        {s.driver && (
          <>
            <dt>Driver / Constraint</dt>
            <dd>{s.driver}</dd>
          </>
        )}
        {s.ceiling && (
          <>
            <dt>Goal ceiling</dt>
            <dd>{s.ceiling}</dd>
          </>
        )}
        <dt>Evidence</dt>
        <dd>{s.evidence}</dd>
        <dt>Disproof</dt>
        <dd>{s.disproof}</dd>
      </dl>
      {mode === 'dismiss' && (
        <Input
          autoFocus
          maxLength={600}
          value={reason}
          onChange={(e) => explain(e.target.value)}
          placeholder="Reason for dismissing (optional)"
          aria-label="Reason for dismissing"
        />
      )}
      <div className="problem-tools">
        {mode ? (
          <>
            <Button
              size="sm"
              disabled={busy || (mode === 'edit' && (!title.trim() || !brief.trim()))}
              onClick={() =>
                decide(mode === 'edit' ? { action: 'edit', title, brief } : { action: 'dismiss', reason })
              }
            >
              {mode === 'edit' ? 'Save changes' : 'Confirm dismissal'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => set(undefined)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" disabled={busy} onClick={() => decide({ action: 'accept' })}>
              Accept
            </Button>
            <Button size="sm" disabled={busy} variant="outline" onClick={() => set('edit')}>
              Edit
            </Button>
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => set('dismiss')}>
              Dismiss
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

function CheckHistory({ id }: { id: string }) {
  const [entries, setEntries] = useState<{ at: string; text: string; label: string }[]>();
  const [error, warn] = useState('');
  async function load() {
    if (entries) return;
    warn('');
    try {
      const { passes = [] } = await api.investigation(id);
      const results = passes.filter(
        (pass, i) => pass.recorded || !pass.loop || pass.loop.id !== passes[i + 1]?.loop?.id
      );
      setEntries(
        results.reverse().map((pass) => ({
          at: pass.at,
          label: pass.recorded?.resolved
            ? 'Answered'
            : pass.status === 'failed'
              ? 'Failed'
              : pass.loop?.outcome === 'blocked'
                ? 'Paused'
                : 'Finding',
          text:
            pass.verification?.assessment?.answer ||
            pass.verification?.conclusion ||
            pass.loop?.reason ||
            pass.activity.at(-1)?.title ||
            'No result recorded.',
        }))
      );
    } catch (e) {
      warn((e as Error).message);
    }
  }
  return (
    <details
      className="gc-comparison"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>Compare checks</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : !entries ? (
        <small>Loading checks…</small>
      ) : (
        entries.map((entry, i) => (
          <div key={i}>
            <small>
              {checkedDate(entry.at)} · {entry.label}
            </small>
            <p>{entry.text}</p>
          </div>
        ))
      )}
    </details>
  );
}

function ProblemRow({
  check,
  disabled,
  p,
  signals = {},
  options,
  refresh,
  openProblem,
  openGoal,
}: Pick<Props, 'refresh' | 'openProblem' | 'openGoal'> & {
  check?: () => void;
  disabled: boolean;
  p: Row;
  signals?: DashboardSnapshot['workSignals'];
  options: { value: string; label: string }[];
}) {
  const signal = signals[p.id];
  const livePlan = p.plans.find((plan) => signals[plan.id]?.state === 'live');
  const [mode, set] = useState<'actions' | 'move' | 'drop' | 'edit'>();
  const [title, name] = useState(p.title);
  const [brief, write] = useState('');
  const [reason, explain] = useState('');
  const [error, warn] = useState('');
  const [busy, wait] = useState(false);
  async function apply(adjust: ProblemAdjustment) {
    wait(true);
    warn('');
    try {
      await api.adjustProblem(p, adjust);
      await refresh();
      set(undefined);
      if (adjust.action === 'move') openGoal(adjust.goalId);
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="gc-row" data-work={signal?.state}>
      <div className="problem-line">
        <button className="gc-link" onClick={() => openProblem(p.id)}>
          {signal ? (
            <WorkMark signal={signal} size={17} />
          ) : p.acceptedAt ? (
            <CircleCheck size={15} />
          ) : (
            <Circle size={13} />
          )}
          <span className="gc-copy">
            <strong>{p.title}</strong>
            {p.lastCheck?.summary && signal?.state !== 'live' && !p.dropReason && (
              <span className="gc-result">{p.lastCheck.summary}</span>
            )}
            <small>
              {[
                p.kind,
                p.dropReason || (signal && p.investigation !== 'Paused' ? signal.label : p.effect),
                p.lastCheck && checkedDate(p.lastCheck.at),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
        </button>
        <div className="problem-tools">
          {check && (
            <Button size="sm" disabled={disabled} variant="ghost" onClick={check}>
              {p.lastCheck ? (
                <>
                  <RotateCw /> Check again
                </>
              ) : (
                'Investigate'
              )}
            </Button>
          )}
          {p.dropReason ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => apply({ action: 'reopen' })}>
              Reopen
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                openProblem(
                  p.actionPlanId
                    ? p.id
                    : (livePlan?.id ?? p.plans.find((plan) => plan.acceptedAt)?.id ?? p.id)
                )
              }
            >
              {signal?.state === 'live'
                ? 'View live'
                : p.actionPlanId
                  ? 'Actions'
                  : p.acceptedAt
                    ? 'View finding'
                    : check
                      ? 'Details'
                      : p.state === 'Open'
                        ? 'Investigate'
                        : p.investigation === 'Review' && !p.plans.length
                          ? 'Review'
                          : 'Continue'}
              <ArrowRight />
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={'Manage ' + p.title}
            aria-expanded={!!mode}
            onClick={() => set(mode ? undefined : 'actions')}
          >
            <Ellipsis />
          </Button>
        </div>
      </div>
      {p.lastCheck && p.lastCheck.hasEarlier && signal?.state !== 'live' && (
        <CheckHistory key={p.revision} id={p.id} />
      )}
      {p.plans.map((plan) => (
        <button className="gc-history" key={plan.id} onClick={() => openProblem(plan.id)}>
          <span>↳ {plan.title}</span>
          <small>
            {signals[plan.id] && <WorkMark signal={signals[plan.id]} size={14} />} {plan.attemptCount}{' '}
            attempts · {signals[plan.id]?.label ?? (plan.acceptedAt ? 'Accepted' : 'Work plan')}
          </small>
        </button>
      ))}
      {mode && (
        <div className="problem-tools gc-manage">
          {mode === 'actions' && (
            <>
              {p.acceptedAt && p.goalId !== defaultGoalId(p.projectId) && (
                <Picker
                  className="compact-select"
                  label="Effect on goal"
                  disabled={busy}
                  value={p.effect ?? ''}
                  options={[
                    { value: '', label: 'Record effect' },
                    ...goalEffects.map((v) => ({ value: v, label: v })),
                  ]}
                  onChange={(v) => {
                    if (v) void apply({ action: 'effect', effect: v });
                  }}
                />
              )}
              {p.state === 'Open' && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      const item = await api.investigation(p.id);
                      write(item.prompt);
                      set('edit');
                    } catch (e) {
                      warn((e as Error).message);
                    }
                  }}
                >
                  Edit brief
                </Button>
              )}
              <Button
                disabled={busy}
                variant="ghost"
                size="sm"
                onClick={() => apply({ action: 'prioritize' })}
              >
                <ArrowUp />
                Move to top
              </Button>
              {options.length > 1 && (
                <Button variant="ghost" size="sm" onClick={() => set('move')}>
                  Move to goal
                </Button>
              )}
              {!p.acceptedAt && !p.dropReason && (
                <Button variant="ghost" size="sm" onClick={() => set('drop')}>
                  Drop
                </Button>
              )}
              <DeleteProblem item={p} refresh={refresh} disabled={busy} />
            </>
          )}
          {mode === 'edit' && (
            <>
              <Input
                aria-label="Problem title"
                value={title}
                maxLength={160}
                onChange={(e) => name(e.target.value)}
              />
              <textarea
                rows={4}
                aria-label="Problem brief"
                maxLength={8000}
                value={brief}
                onChange={(e) => write(e.target.value)}
              />
              <Button
                size="sm"
                disabled={busy || !brief.trim() || !title.trim()}
                onClick={() => apply({ action: 'edit', title, brief })}
              >
                Save changes
              </Button>
            </>
          )}
          {mode === 'move' && (
            <Picker
              label="Destination goal"
              value={p.goalId!}
              options={options}
              disabled={busy}
              onChange={(goalId) => apply({ action: 'move', goalId })}
            />
          )}
          {mode === 'drop' && (
            <>
              <Input
                autoFocus
                aria-label="Reason for dropping"
                maxLength={600}
                placeholder="Why stop working on this?"
                value={reason}
                onChange={(e) => explain(e.target.value)}
              />
              <Button
                disabled={busy || !reason.trim()}
                size="sm"
                onClick={() => apply({ action: 'drop', reason })}
              >
                Drop problem
              </Button>
            </>
          )}
          {mode !== 'actions' && (
            <Button variant="ghost" size="sm" onClick={() => set(undefined)}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
