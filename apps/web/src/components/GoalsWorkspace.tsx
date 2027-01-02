import { uiText } from '../workspaceText';
import { useEffect, useRef, useState } from 'react';
import {
  History,
  Compass,
  ArrowLeft,
  PanelRight,
  Pencil,
  ChevronRight,
  Plus,
} from 'lucide-react';
import {
  goalMetrics,
  type DashboardSnapshot,
  type Goal,
  type Project,
} from '@rodeo/protocol';
import { api } from '../api';
import { shouldInterceptNavigation, type RunView } from '../routing';
import { Button } from './ui/button';
import { DeleteItem } from './DeleteItem';
import { ProjectEmblemIcon, RodeoIcon } from './Icons';
import { GoalMetricsPanel } from './GoalMetricsPanel';
import { WorkMark } from './ActivityMotion';
import {
  PartsButtons,
  PartsPage,
  PartsProgress,
  PartsStats,
  statusText,
  statusTone,
  useGoalParts,
} from '../goals/parts';
import './goals.css';

type Navigation = {
  snapshot: DashboardSnapshot;
  project: string;
  goalId?: string;
  openGoal: (id?: string) => void;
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
  openRun: (id: string, tab?: 'transcript' | 'diff') => void;
};

type Group = {
  goal: Goal;
  id: string;
  title: string;
  projectId: string;
  project?: Project;
  signal?: import('@rodeo/protocol').WorkSignal;
};

function groups({ snapshot, project }: Pick<Navigation, 'snapshot' | 'project'>): Group[] {
  const projects = snapshot.projects.filter((p) => project === 'all' || p.id === project);
  const goals = snapshot.goals.filter((g) => project === 'all' || g.projectId === project);
  return goals.map((goal) => ({
    goal,
    id: goal.id,
    title: goal.title,
    projectId: goal.projectId,
    project: projects.find((p) => p.id === goal.projectId),
    signal: snapshot.workSignals?.[goal.id],
  }));
}

export function GoalTree(props: Navigation) {
  const entries = groups(props);
  if (!entries.length) return null;
  return (
    <nav className="goal-tree" aria-label={uiText('Goals')}>
      {entries.map((g) => {
        const active = g.id === props.goalId;
        const parts = props.snapshot.goalParts?.[g.id];
        return (
          <div key={g.id}>
            <div className="gt-line" data-active={active}>
              <button onClick={() => props.openGoal(g.id)} title={g.title}>
                {g.title}
              </button>
              {g.signal && <WorkMark signal={g.signal} size={13} />}
              {!!parts?.asks && <b title={uiText('Waiting on you')}>{parts.asks}</b>}
            </div>
          </div>
        );
      })}
    </nav>
  );
}

export function GoalsWorkspace(props: Props) {
  const { snapshot, goalId, openGoal } = props;
  if (goalId) {
    const group = groups({ snapshot, project: 'all' }).find((g) => g.id === goalId);
    if (group) return <GoalPage key={group.id} group={group} {...props} />;
    return (
      <div className="view-container problems">
        <Button variant="ghost" onClick={() => openGoal()}>
          <ArrowLeft /> {uiText('Goals')}
        </Button>
        <h2>{uiText('Goal unavailable')}</h2>
        <p>{uiText('This goal may have been removed or moved to another project.')}</p>
      </div>
    );
  }
  const all = groups(props);
  return (
    <div className="view-container problems goal-space goal-index">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="goal" size={19} /> {uiText('Goals')}
          </h2>
        </div>
        <div className="problem-tools">
          {props.projectFilter}
          <Button onClick={props.createGoal}>
            <Plus />
            {uiText('New Goal')}
          </Button>
        </div>
      </div>
      {!all.length ? (
        <p>{uiText('Create a goal to break long-horizon work into verified claims and parallel builds.')}</p>
      ) : (
        <div className="goal-list">
          <div className="goal-list-row goal-labels" aria-hidden="true">
            <span>{uiText('Goal')}</span>
            <span>{uiText('Progress')}</span>
            <span>{uiText('Claims')}</span>
            <span>{uiText('Status')}</span>
          </div>
          {all.map((group) => (
            <GoalRow key={group.id} group={group} snapshot={snapshot} openGoal={openGoal} />
          ))}
        </div>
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
  const metric = goalMetrics(g.goal)[0];
  const parts = snapshot.goalParts?.[g.id];
  const waiting = parts?.asks ?? 0;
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
        {g.goal.status !== 'active' && <small>{g.goal.status}</small>}
      </span>
      <span>
        {parts && parts.status !== 'accepted' ? (
          <PartsProgress summary={parts} />
        ) : metric ? (
          <>
            {metric.currentValue ? metric.currentValue + ' → ' : uiText('Target') + ' '}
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
        {parts ? `${parts.done} / ${parts.total} ${uiText('parts')}` : uiText('Ready to plan')}
        {!!waiting && (
          <small className="goal-waiting">
            {waiting} {uiText('waiting on you')}
          </small>
        )}
      </span>
      <span className="goal-last-run">
        {g.signal && <WorkMark signal={g.signal} />}
        {parts ? statusText(parts, g.goal.status) : uiText('Not started')}
      </span>
      <ChevronRight size={16} />
    </a>
  );
}

function GoalPage({ group: g, ...props }: Props & { group: Group }) {
  const { snapshot, refresh, openGoal } = props;
  const { id, goal } = g;
  const divided = snapshot.goalParts?.[id];
  const parts = useGoalParts(id, divided, refresh);
  const inParts = !!divided && divided.status !== 'accepted' && divided.status !== 'refuted';
  const page: 'Structure' | 'Activity' = props.goalSection === 'activity' && divided ? 'Activity' : 'Structure';
  const linked = snapshot.routines.filter((r) => r.goalId === id).length;

  const [details, showDetails] = useState<boolean>();
  const layout = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!layout.current) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width > 880));
    observer.observe(layout.current);
    return () => observer.disconnect();
  }, []);
  const panelOpen = details ?? wide;

  return (
    <section className="problems goal-page" id={'goals-' + id} tabIndex={-1} aria-labelledby="goal-title">
      <header className="goal-header">
        <div className="problem-line">
          <div className="goal-breadcrumb">
            <button onClick={() => openGoal()}>
              <ArrowLeft size={14} /> {uiText('Goals')}
            </button>
            <ChevronRight size={13} />
            <ProjectName group={g} />
            <span
              className="goal-status"
              data-tone={statusTone(divided, goal.status)}
              data-parts={divided?.status}
            >
              {divided
                ? statusText(divided, goal.status)
                : goal.status === 'achieved'
                  ? uiText('Achieved')
                  : goal.status === 'paused'
                    ? uiText('Paused')
                    : uiText('Not started')}
            </span>
          </div>
          <div className="problem-tools">
            <Button size="sm" variant="ghost" onClick={() => props.editGoal(id)}>
              <Pencil /> {uiText('Edit')}
            </Button>
            <DeleteItem
              compact
              kind="goal"
              title={g.title}
              description={
                (inParts ? uiText('The parts being built are deleted.') + ' ' : '') +
                (linked ? linked + ' linked routines will continue without this goal. ' : '') +
                'Past runs stay in Runs. You can restore this goal in System Upgrades.'
              }
              remove={async () => {
                await api.deleteGoal(id, snapshot.systemVersion);
                await refresh();
                openGoal();
              }}
            />
          </div>
        </div>
        <div className="problem-line goal-title-line">
          <h1 id="goal-title">{g.title}</h1>
          {inParts && (
            <div className="problem-tools">
              <PartsButtons status={divided.status} send={parts.send} sending={parts.sending} />
            </div>
          )}
        </div>
        {divided && (
          <div className="gc-drive">
            <PartsStats summary={divided} />
          </div>
        )}
        <div className="gr-stages" role="group" aria-label={uiText('Goal views')}>
          <button aria-pressed={page === 'Structure'} onClick={() => props.onGoalSection('parts')}>
            <Compass size={15} /> {uiText('Overview')}
          </button>
          {divided && (
            <button aria-pressed={page === 'Activity'} onClick={() => props.onGoalSection('activity')}>
              <History size={15} /> {uiText('Activity')}
            </button>
          )}
          {wide && divided && (
            <button
              className="gr-engine"
              aria-expanded={panelOpen}
              aria-controls="goal-details"
              onClick={() => showDetails(!panelOpen)}
            >
              <PanelRight size={15} /> {uiText('Goal details')}
              {!!divided.asks && (
                <b className="gr-count" title={uiText('Waiting on you')}>
                  {divided.asks}
                </b>
              )}
            </button>
          )}
        </div>
      </header>
      <div className="goal-layout" ref={layout}>
        <PartsPage
          goal={goal}
          parts={parts}
          exists={!!divided}
          tab={page}
          panel={panelOpen || !wide}
          metricsPanel={goal.metricLabel ? <GoalMetricsPanel goal={goal} refresh={refresh} /> : undefined}
          openRun={props.openRun}
        />
      </div>
    </section>
  );
}
