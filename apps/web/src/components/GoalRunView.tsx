import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  FileText,
  MessageSquare,
  Rocket,
  X,
} from 'lucide-react';
import type {
  Goal,
  GoalActionSummary,
  GoalCheck,
  GoalCycle,
  GoalGraph,
  GoalResult,
  ProblemSuggestion,
  WorkSummary,
} from '@rodeo/protocol';
import { runViews, type RunView } from '../routing';
import { Picker } from './Controls';
import { GoalRunTimeline } from './GoalRunTimeline';
import { Button } from './ui/button';
import { GoalRunCanvas } from './GoalRunCanvas';
import { goalOverview, runMap, type Selection } from './goalMap';
import { DecisionLog, VertexDetail } from './GoalBreakdown';
import { Activity, MoveDetail, RunSettings } from './GoalMoveDetail';
import type { NextStep } from './goalNextSteps';
import {
  itemHistory,
  runRail,
  runStory,
  runWork,
  type RailEntry,
  type RunRef,
  type RunStory,
  type StoryMove,
} from './goalRunStory';
import { elapsed, stopLabel } from './goalTrace';
import { graphRevision, useGoalGraph } from './useGoalGraph';
import './goalRun.css';

type Props = {
  goal: Goal;
  check?: GoalCheck;
  problems: (WorkSummary & { state: string })[];
  actions: GoalActionSummary[];
  results: GoalResult[];
  suggestions: ProblemSuggestion[];
  runId?: string;
  view: RunView;
  selectRun: (id?: string, view?: RunView) => void;
  openProblem: (id: string) => void;
  initial: string;
  overview: boolean;
  showOverview: () => void;
  selection?: Selection;
  select: (next?: Selection) => void;
  detailsOpen: boolean;
  showDetails: (open: boolean) => void;
};

function date(at: string) {
  const day = new Date(at);
  const today = day.toDateString() === new Date().toDateString();
  const time = day.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (today) return 'Today ' + time;
  return day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + time;
}

const stepIcons = {
  draft: FileText,
  release: Rocket,
  issue: CircleAlert,
  input: MessageSquare,
  review: ClipboardCheck,
  result: ChartNoAxesCombined,
};
function go(destination: string, openProblem: Props['openProblem']) {
  if (destination.startsWith('#results/')) location.hash = destination;
  else openProblem(destination);
}

export function NextSteps({ steps, openProblem }: { steps: NextStep[]; openProblem: Props['openProblem'] }) {
  return (
    <details className="rv-next" open>
      <summary>Waiting on you · {steps.length}</summary>
      {steps.map((step) => {
        const Icon = stepIcons[step.kind];
        return (
          <div key={step.id + step.kind} data-kind={step.kind}>
            <Icon size={16} />
            <span>
              <strong>{step.title}</strong>
              {step.subject}
              {step.instruction && <small>{step.instruction}</small>}
            </span>
            <Button size="sm" variant="link" onClick={() => go(step.destination, openProblem)}>
              {step.button} <ArrowRight />
            </Button>
          </div>
        );
      })}
    </details>
  );
}

function runOptions(rail: RailEntry[]) {
  return rail
    .map((run, i) => {
      const title = `#${i + 1} · ${date(run.at)}`;
      return {
        value: run.id,
        label: `Run ${title}${run.live ? ' · Live' : i === rail.length - 1 ? ' · Latest' : ''}`,
        detail: [
          run.recheck ? 'Recheck' : run.moves + (run.moves === 1 ? ' move' : ' moves'),
          run.findings && run.findings + (run.findings === 1 ? ' finding' : ' findings'),
          run.discovered && 'Discovery',
          run.actionSteps && run.actionSteps + (run.actionSteps === 1 ? ' action step' : ' action steps'),
          run.results && run.results + (run.results === 1 ? ' result' : ' results'),
          run.quiet && !run.live && 'Nothing new',
        ]
          .filter(Boolean)
          .join(' · '),
      };
    })
    .reverse();
}

function Rail({
  options,
  current,
  select,
}: {
  options: ReturnType<typeof runOptions>;
  current?: string;
  select: (id: string) => void;
}) {
  const at = options.findIndex((r) => r.value === current);

  return (
    <div className="rv-rail" role="group" aria-label="Runs">
      <button
        className="rv-arrow"
        aria-label={at < 0 ? 'Latest run' : 'Earlier run'}
        disabled={at >= options.length - 1}
        onClick={() => select(options[at + 1].value)}
      >
        <ChevronLeft size={16} />
      </button>
      <Picker
        label="Run history"
        className="compact-select"
        value={current ?? ''}
        options={[
          { value: '', label: 'All runs', detail: 'Goal, evidence, actions and results' },
          ...options,
        ]}
        onChange={select}
      />
      <button
        className="rv-arrow"
        aria-label="Later run"
        disabled={at <= 0}
        onClick={() => select(options[at - 1].value)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

function ItemPanel({
  id,
  graph,
  story,
  jump,
  openProblem,
  close,
}: {
  id: string;
  graph: GoalGraph;
  story: RunStory;
  jump: (run: RunRef, item: string) => void;
  openProblem: Props['openProblem'];
  close: () => void;
}) {
  const item = [...story.after, ...story.moves.flatMap((m) => m.produced), ...story.before].find(
    (i) => i.id === id
  );
  const history = itemHistory(id, graph);
  const from = story.before.find((i) => i.id === id)?.from;
  const next = story.after.find((i) => i.id === id)?.next;
  const runs = graph.runs ?? [];
  const finding = graph.findings.find((f) => f.id === id);
  const result = graph.results.find((r) => r.id === id);
  const target =
    finding?.problemId ??
    (graph.problems.some((p) => p.id === id) || graph.actions.some((a) => a.id === id) ? id : undefined);
  return (
    <aside className="rv-panel" aria-label="Selected item">
      <header>
        <small>{item?.lane ?? 'Item'}</small>
        <button aria-label="Close" onClick={close}>
          <X size={15} />
        </button>
      </header>
      <h3>{item?.title}</h3>
      {item?.note && <p>{item.note}</p>}
      {from && (
        <Button variant="link" size="sm" onClick={() => jump(from, id)}>
          From {date(from.at)}
        </Button>
      )}
      {next && (
        <Button variant="link" size="sm" onClick={() => jump(next, id)}>
          Used {date(next.at)}
        </Button>
      )}
      {!!history.length && (
        <>
          <h5>Across runs</h5>
          <ol className="rv-history">
            {history.map((h, i) => {
              const run = runs.find((r) => r.id === h.runId);
              return (
                <li key={i}>
                  <button disabled={!run} onClick={() => run && jump(run, id)}>
                    <strong>
                      {date(h.at)} · {h.verb}
                    </strong>
                    {h.note !== item?.title && <span>{h.note}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {finding && !!finding.evidence.length && (
        <details>
          <summary>Evidence · {finding.evidence.length} sources</summary>
          {finding.evidence.map((e) => (
            <p key={e.id}>
              {e.label}
              {e.caution && ' · ' + e.caution}
            </p>
          ))}
        </details>
      )}
      <footer>
        {target && (
          <Button size="sm" variant="outline" onClick={() => openProblem(target)}>
            Open {finding ? 'problem' : item?.lane} <ArrowUpRight />
          </Button>
        )}
        {result && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => (location.hash = '#results/' + result.actionId + '/' + result.id)}
          >
            Open result <ArrowUpRight />
          </Button>
        )}
      </footer>
    </aside>
  );
}

function RunHead({
  cycle,
  story,
  live,
  goalId,
}: {
  cycle: GoalCycle;
  story: RunStory;
  live: boolean;
  goalId: string;
}) {
  const finish = cycle.events.findLast((e) => e.stage === 'finish');
  const budget = cycle.budget;
  const status = stopLabel(cycle);
  const reason = story.stop?.decision.reason;
  const detail =
    cycle.stoppedBy === 'budget' ? finish?.detail.replace(/^Run limit reached\.\s*/, '') : finish?.detail;
  const summary = detail || reason;
  const repeated = story.moves.some(
    (move) => move.trace?.decision.subject === summary || move.produced.some((item) => item.title === summary)
  );
  const took = !live && elapsed(cycle.at, finish?.at);
  return (
    <header className="rv-head">
      {!live && (
        <>
          <h3 data-stop={cycle.stoppedBy}>{status}</h3>
          <span>
            {budget
              ? `${budget.used} of ${budget.limit} moves`
              : cycle.problemId
                ? 'Single recheck'
                : 'Goal check'}
            {took && ' · ' + took}
          </span>
        </>
      )}
      {live && !story.moves.length && <span>Preparing the first move…</span>}
      <RunSettings cycle={cycle} goalId={goalId} />
      {!live && reason && !summary?.includes(reason) && <p>{reason}</p>}
      {!live && summary && !repeated && summary !== status && <p>{summary}</p>}
    </header>
  );
}

// While a run is live, show where the next move will appear.
function ghostFor(cycle: GoalCycle, live: boolean) {
  if (!live) return;
  const choosing = cycle.rankings?.find((r) => r.decisionIndex === undefined && !r.superseded);
  if (choosing) return { title: 'Choosing the next move', detail: choosing.options.length + ' options' };
  const left = cycle.budget ? cycle.budget.limit - cycle.budget.used : 0;
  if (left > 0)
    return {
      title: left + (left === 1 ? ' move left' : ' moves left'),
      detail: 'Rodeo picks the next move when this one finishes.',
    };
}

function MovePanel({
  move,
  cycle,
  graph,
  openProblem,
  close,
}: {
  move: StoryMove;
  cycle: GoalCycle;
  graph: GoalGraph;
  openProblem: Props['openProblem'];
  close: () => void;
}) {
  return (
    <aside className="rv-panel rv-move-panel" aria-label="Selected move">
      <header>
        <small>
          Move {move.index + 1} · {move.title}
        </small>
        <button aria-label="Close" onClick={close}>
          <X size={15} />
        </button>
      </header>
      {move.trace ? (
        <MoveDetail
          key={move.trace.decision.at}
          move={move.trace}
          history={graph}
          openProblem={openProblem}
        />
      ) : (
        <Activity events={cycle.events.filter((e) => e.stage !== 'finish')} />
      )}
    </aside>
  );
}

export function GoalRunView(props: Props) {
  const { goal, check, problems, actions, results, suggestions, runId, selectRun, openProblem } = props;
  const revision = graphRevision(goal, check, [...problems, ...actions], results);
  const { graph, error, retry } = useGoalGraph(goal.id, runId, revision);
  const { selection, select } = props;
  const overview = props.overview || (!runId && !!graph && !graph.run && !graph.runs?.length);
  const [allChecks, setAllChecks] = useState(false);
  const [log, showLog] = useState(false);
  const { view } = props;
  useEffect(() => {
    if (!selection) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') select(undefined);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [selection]);
  const latest = check?.cycles?.[0];
  const liveId = check?.running && latest ? (latest.id ?? latest.at) : undefined;
  const cycle = overview ? undefined : graph?.run;
  const cycleId = cycle && (cycle.id ?? cycle.at);
  const live = !!cycleId && cycleId === liveId;
  const rail = useMemo(() => (graph ? runRail(graph, liveId) : []), [graph, liveId]);
  const story = useMemo(
    () =>
      cycle &&
      graph &&
      runStory(cycle, graph, { live, goalTitle: goal.title, problems, actions, suggestions }),
    [cycle, graph, live, goal.title, problems, actions, suggestions]
  );
  const work = useMemo(() => cycle && graph && runWork(cycle, graph), [cycle, graph]);
  const overviewMap = useMemo(
    () =>
      graph && overview
        ? goalOverview({
            goal,
            check,
            history: graph,
            problems,
            suggestions,
            actions,
            results,
            showHistory: allChecks,
          })
        : undefined,
    [graph, overview, goal, check, problems, suggestions, actions, results, allChecks]
  );
  const map = useMemo(
    () => overviewMap ?? (story && runMap(goal.title, story)),
    [overviewMap, story, goal.title]
  );
  const show = (id: string) => {
    showLog(false);
    select(undefined);
    if (!id) props.showOverview();
    else selectRun(id === rail.at(-1)?.id ? undefined : id, view);
  };
  const jump = (run: RunRef, item: string) => {
    show(run.id);
    select({ item });
  };
  if (error)
    return (
      <p className="rv-empty" role="alert">
        Couldn’t load the goal’s runs. <button onClick={retry}>Retry</button>
      </p>
    );
  if (!graph) return <p className="rv-empty">Loading runs…</p>;
  if (!overview && !cycle)
    return (
      <p className="rv-empty" role="alert">
        This run is unavailable. <button onClick={props.showOverview}>View all runs</button>
      </p>
    );
  const options = runOptions(rail);
  const browsingWork = view !== 'Timeline' && view !== 'Map';
  const move = selection && 'move' in selection ? story?.moves[selection.move] : undefined;
  const item = selection && 'item' in selection ? selection.item : undefined;
  const vertex =
    selection && 'vertex' in selection
      ? overviewMap?.vertices.find((v) => v.id === selection.vertex)
      : undefined;
  const showingLog = overview && log;
  const showingMap = (overview || view === 'Map') && !showingLog;
  const chooseCard = (next?: Selection) => {
    if (next && 'vertex' in next && next.vertex === 'goal') {
      select(undefined);
      props.showDetails(true);
    } else select(next);
  };
  return (
    <>
      <section className="gc-body problem-panel rv" aria-label="Goal orchestration">
        <div className="rv-report" key={cycleId ?? 'overview'} data-map={showingMap}>
          <div className="or-toolbar">
            {rail.length ? (
              <Rail options={options} current={cycleId} select={show} />
            ) : (
              <span className="rv-empty">
                <strong>No runs yet</strong> · {props.initial}
              </span>
            )}
            {overview ? (
              <div className="or-links">
                {!log &&
                  graph.investigations.length >
                    graph.problems.filter((p) => p.investigationIds.length).length && (
                    <label className="ge-history">
                      <input
                        type="checkbox"
                        checked={allChecks}
                        onChange={(e) => {
                          select(undefined);
                          setAllChecks(e.target.checked);
                        }}
                      />
                      All checks
                    </label>
                  )}
                <div className="or-nav" role="group" aria-label="Across all runs">
                  {['Map', 'Decision log'].map((name) => (
                    <button
                      key={name}
                      aria-pressed={log === (name === 'Decision log')}
                      onClick={() => {
                        select(undefined);
                        showLog(name === 'Decision log');
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              work && (
                <nav className="or-nav" aria-label="Selected run">
                  {runViews.map((name) => (
                    <button
                      key={name}
                      aria-pressed={view === name}
                      onClick={() => {
                        select(undefined);
                        selectRun(runId, name);
                      }}
                    >
                      {name}
                      {name !== 'Timeline' && name !== 'Map' && <span>{work[name].length}</span>}
                    </button>
                  ))}
                </nav>
              )
            )}
          </div>
          {cycle &&
            story &&
            (showingMap ? (
              <details className="rv-summary" open={!story.moves.length}>
                <summary>
                  {live ? (ghostFor(cycle, live)?.title ?? 'Running') : stopLabel(cycle)} ·{' '}
                  {story.moves.length} {story.moves.length === 1 ? 'move' : 'moves'} · Run details
                </summary>
                <RunHead cycle={cycle} story={story} live={live} goalId={goal.id} />
                {!story.moves.length && (
                  <Activity events={cycle.events.filter((e) => e.stage !== 'finish')} />
                )}
              </details>
            ) : (
              <RunHead cycle={cycle} story={story} live={live} goalId={goal.id} />
            ))}
          {showingLog && (
            <DecisionLog
              history={graph}
              problems={problems}
              actions={actions}
              openProblem={openProblem}
              inspect={show}
            />
          )}
          {showingMap && map && (
            <GoalRunCanvas
              map={map}
              selection={selection ?? (props.detailsOpen ? { vertex: 'goal' } : undefined)}
              select={chooseCard}
            />
          )}
          {work && browsingWork && (
            <section aria-label={view + ' in this run'} className="rv-work">
              {!work[view].length && <p>No {view.toLowerCase()} recorded in this run.</p>}
              {work[view].map(({ id, title, detail, destination }) => (
                <article key={id}>
                  <div>
                    <h3>{title}</h3>
                    {detail && <p>{detail}</p>}
                  </div>
                  {destination && (
                    <Button size="sm" variant="outline" onClick={() => go(destination, openProblem)}>
                      {view === 'Results'
                        ? 'Open result'
                        : view === 'Actions'
                          ? 'Open current action'
                          : 'Open current problem'}
                      <ArrowUpRight />
                    </Button>
                  )}
                </article>
              ))}
            </section>
          )}
          {view === 'Timeline' && cycle && story && story.moves.length > 0 && (
            <GoalRunTimeline
              story={story}
              ghost={ghostFor(cycle, live)}
              selection={selection}
              select={select}
            />
          )}
          {view === 'Timeline' && cycle && story && !story.moves.length && (
            <div className="rv-empty">
              <p>{live ? 'Preparing the first move…' : 'No moves were recorded for this run.'}</p>
              <Activity events={cycle.events.filter((e) => e.stage !== 'finish')} />
            </div>
          )}
        </div>
      </section>
      {vertex && (
        <aside className="rv-panel" key={vertex.id} aria-label="Selected work">
          <header>
            <small>Details</small>
            <button aria-label="Close" onClick={() => select(undefined)}>
              <X size={15} />
            </button>
          </header>
          <VertexDetail activeVertex={vertex} openProblem={openProblem} />
        </aside>
      )}
      {cycle && move && (
        <MovePanel
          key={move.index}
          move={move}
          cycle={cycle}
          graph={graph}
          openProblem={openProblem}
          close={() => select(undefined)}
        />
      )}
      {story && item && (
        <ItemPanel
          key={item}
          id={item}
          graph={graph}
          story={story}
          jump={jump}
          openProblem={openProblem}
          close={() => select(undefined)}
        />
      )}
    </>
  );
}
