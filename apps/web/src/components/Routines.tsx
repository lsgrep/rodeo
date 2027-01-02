import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Goal, Project, RoutineView } from '@rodeo/protocol';
import { api } from '../api';
import { formatRelativeAndDate, formatRelativeOnly } from '../utils/time';
import { uiText } from '../workspaceText';
import { Orbit } from './ActivityMotion';
import { Segments } from './Controls';
import { ProjectEmblemIcon, RodeoIcon } from './Icons';
import { RoutinePanel } from './RoutinePanel';
import { AutoSwitch, KindIcon, messageOf, Outcome, Recent, type RoutineContext } from './RoutineParts';
import { failText, kindOf, nextStep, routineStatus, subtitle, whenText, type RoutineKind } from './routineText';
import { ActionButton, Button } from './ui/button';

export type RoutineFilter = 'all' | RoutineKind;

interface PageProps extends RoutineContext {
  routines: RoutineView[];
  projects: Project[];
  goals: Goal[];
  /** 'all', or the project the list is limited to. */
  project: string;
  projectFilter: ReactNode;
  filter: RoutineFilter;
  setFilter: (filter: RoutineFilter) => void;
  clearFilters: () => void;
  open?: string;
  setOpen: (id: string | null) => void;
  /** What a link points at: a routine, or one of its results. */
  linked?: string;
  create: () => void;
  edit: (id: string) => void;
  remove: (routine: RoutineView) => Promise<void>;
  openRun: (id: string) => void;
}

export function Routines(props: PageProps) {
  const { routines, project, filter } = props;
  const inProject = routines.filter((r) => [r.projectId, project].includes('all') || r.projectId === project);
  const listed = inProject.filter((r) => filter === 'all' || kindOf(r) === filter);
  const failing = inProject.filter((r) => r.readings[0]?.status === 'warn').length;
  return (
    <div className="view-container rt-page">
      <Header {...props} failing={failing} count={listed.length} />
      {listed.length === 0 ? (
        <Empty {...props} />
      ) : (
        <ul className="card rt-list">
          <li className="rt-line rt-labels" aria-hidden>
            <span />
            <span>{uiText('Routine')}</span>
            <span>{uiText('Recent')}</span>
            <span>{uiText('Last result')}</span>
            <span>{uiText('When')}</span>
          </li>
          {listed.map((routine) => (
            <Row key={routine.id} {...props} routine={routine} expanded={props.open === routine.id} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Header({
  failing,
  count,
  filter,
  setFilter,
  project,
  projectFilter,
  create,
  refresh,
  notify,
}: PageProps & { failing: number; count: number }) {
  return (
    <div className="page-head">
      <h2 className="page-title">
        <RodeoIcon name="routine" size={19} style={{ color: 'var(--accent-bright)' }} />
        <span>{uiText('Routines')}</span>
        {failing > 0 && <span className="rt-failing">{uiText('%@ failing').replace('%@', String(failing))}</span>}
      </h2>
      <Segments
        className="rt-filter"
        label={uiText('Show')}
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: uiText('All') },
          { value: 'command', label: uiText('Commands') },
          { value: 'metrics', label: uiText('Metrics') },
          { value: 'agent', label: uiText('Agents') },
        ]}
      />
      <div className="page-actions">
        {projectFilter}
        {(filter === 'command' || filter === 'metrics') && count > 0 && (
          <ActionButton
            variant="outline"
            busyLabel={uiText('Starting…')}
            onFailure={notify}
            action={async () => {
              const { started } = await api.runRoutines(project, filter);
              await refresh();
              notify(uiText('Started %@').replace('%@', String(started)));
            }}
          >
            <RodeoIcon name="run" size={14} /> {uiText('Run all')}
          </ActionButton>
        )}
        <Button aria-label={uiText('New routine')} onClick={create}>
          <RodeoIcon name="plus" size={14} />
          <span className="rt-new">{uiText('New')}</span>
        </Button>
      </div>
    </div>
  );
}

function Empty({ routines, clearFilters, create }: PageProps) {
  return (
    <div className="card rt-empty">
      <RodeoIcon name="routine" size={20} />
      <div className="card-title">
        {routines.length === 0 ? uiText('No routines yet') : uiText('No matching routines')}
      </div>
      <p>{uiText('Run a command, read metrics or ask an agent. By hand, on a schedule or when CI fails.')}</p>
      <div>
        {routines.length > 0 && (
          <Button variant="outline" size="sm" onClick={clearFilters}>
            {uiText('Clear filters')}
          </Button>
        )}
        <Button size="sm" onClick={create}>
          <RodeoIcon name="plus" size={13} /> {uiText('New routine')}
        </Button>
      </div>
    </div>
  );
}

function Row({ routine, expanded, ...page }: PageProps & { routine: RoutineView; expanded: boolean }) {
  const { projects, goals, setOpen, linked, refresh, notify, openRun, edit, remove } = page;
  const [starting, setStarting] = useState(false);
  const running = starting || !!routine.running;
  const project = projects.find((p) => p.id === routine.projectId);
  const place = project?.name ?? uiText('All projects');
  const fail = failText(routine);

  async function start() {
    setStarting(true);
    try {
      const { run, solo } = await api.invokeRoutine(routine.id);
      await refresh();
      const id = run?.id ?? solo?.id;
      if (id) openRun(id);
    } catch (err) {
      notify(messageOf(err));
    } finally {
      setStarting(false);
    }
  }

  return (
    <li id={'routines-' + routine.id} tabIndex={-1} className={'rt-row' + (expanded ? ' open' : '')}>
      <div className="rt-line">
        <span className="rt-kind">
          <KindIcon routine={routine} />
        </span>
        <Button
          variant="ghost"
          className="rt-name"
          aria-expanded={expanded}
          aria-controls={expanded ? 'routine-panel-' + routine.id : undefined}
          onClick={() => setOpen(expanded ? null : routine.id)}
        >
          <strong title={routine.title}>
            <span>{routine.title}</span>
            {project ? (
              <ProjectEmblemIcon emblem={project.emblem} icon={project.icon} size={13} />
            ) : (
              !expanded && <em>{place}</em>
            )}
          </strong>
          <small>{expanded ? place : subtitle(routine)}</small>
        </Button>
        <span className="rt-recent">
          <Recent routine={routine} />
        </span>
        <Result routine={routine} running={running} {...page} />
        <span className="rt-when">
          <span className={routine.enabled || routine.triggerKind === 'manual' ? '' : 'off'}>{whenText(routine)}</span>
          {fail && (
            <small>
              {uiText('If it fails')} <ChevronRight size={11} /> {fail}
            </small>
          )}
        </span>
        <span className="rt-switch">
          <AutoSwitch routine={routine} refresh={refresh} notify={notify} />
        </span>
        <Button
          className="rt-run"
          variant="ghost"
          size="icon"
          aria-label={uiText('Run %@ now').replace('%@', () => routine.title)}
          title={uiText('Run now')}
          disabled={running}
          onClick={() => void start()}
        >
          <RodeoIcon name="run" size={16} />
        </Button>
      </div>
      {expanded && (
        <RoutinePanel
          {...page}
          routine={routine}
          project={project}
          goal={goals.find((g) => g.id === routine.goalId)}
          linked={routine.readings.find((r) => r.id === linked)?.id}
          edit={() => edit(routine.id)}
          remove={() => remove(routine)}
        />
      )}
    </li>
  );
}

function Result({
  routine,
  running,
  runs,
  inbox,
}: Pick<PageProps, 'runs' | 'inbox'> & { routine: RoutineView; running: boolean }) {
  const last = routine.readings[0];
  if (running)
    return (
      <span className="rt-result">
        <span className="rt-state">
          <Orbit /> {uiText('Running…')}
        </span>
      </span>
    );
  if (!last)
    return (
      <span className="rt-result">
        <span className="rt-state quiet">
          <span>{routineStatus(routine) || uiText('Not run yet')}</span>
        </span>
      </span>
    );
  const step = nextStep(routine, last, runs, inbox);
  return (
    <span className="rt-result">
      <Outcome routine={routine} reading={last} inbox={inbox} />
      {step ? (
        <small className="now">
          <a href={step.href}>{step.text}</a>
        </small>
      ) : (
        <small title={formatRelativeAndDate(last.createdAt)}>{formatRelativeOnly(last.createdAt)}</small>
      )}
    </span>
  );
}
