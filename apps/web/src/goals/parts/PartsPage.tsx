import { ExecutionLineage } from './ExecutionLineage';
import { ArrowLeft, ArrowRight, Check, GitBranch, Layers, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { agentNames, type Goal } from '@rodeo/protocol';
import {
  claimFlowFor,
  type GoalPartsLive,
  type GoalPartsView,
  type GoalPartView,
  type Investigator,
} from '@rodeo/protocol/pro';
import { ProviderGlyph } from '../../components/Icons';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import { Activity, Pace } from './Activity';
import { useChange } from './change';
import {
  formatGoalTarget,
  GoalDiffDialog,
  MisfitCard,
  PivotCard,
  StartCard,
  type Acting,
} from './Decision';
import { Checks, Delivered, Measures, Resting, Working } from './details';
import {
  flattenParts,
  hasNextDecision,
  joints,
  lastCheck,
  NextDecision,
  PartPanel,
  PlannedPanel,
  WholePanel,
} from './Panel';
import { partsIn, shapeOf, unrelated } from './shape';
import { Stones } from './Stones';
import type { GoalPartsState } from './useGoalParts';
import { fill, turnText } from './words';

interface Props {
  goal: Goal;
  parts: GoalPartsState;
  exists: boolean;
  tab: 'Structure' | 'Activity';
  panel: boolean;
  metricsPanel?: ReactNode;
  openRun?: (id: string, tab?: 'transcript' | 'diff') => void;
}

function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function usePicking(view?: GoalPartsView) {
  const [picked, pick] = useState<string>();
  const [marked, mark] = useState<string[]>([]);
  const allNodes = view ? [...flattenParts(view.parts), ...(view.plan?.parts ?? [])] : [];
  const titles = new Map(allNodes.map((part) => [part.id, part.title]));
  return {
    ...{ picked, marked, mark },
    name: (id: string) => titles.get(id) ?? uiText('Final integration'),
    pick(id?: string) {
      mark([]);
      pick(id && id !== picked && titles.has(id) ? id : undefined);
    },
  };
}
type Picking = ReturnType<typeof usePicking>;

type StepState = 'done' | 'active' | 'attention' | 'upcoming';

interface LifecycleStep {
  title: string;
  detail: string;
  state: StepState;
}

function buildLifecycle(view: GoalPartsView, goal: Goal): LifecycleStep[] {
  const { status, whole, parts, working, asks, flow, result } = view;
  const targetLabel = formatGoalTarget(goal);

  const planStep: LifecycleStep =
    status === 'planning'
      ? {
          title: uiText('Plan'),
          detail: whole.turn ? turnText(whole) : uiText('Waiting for a free agent'),
          state: asks ? 'attention' : 'active',
        }
      : status === 'plan'
        ? {
            title: uiText('Plan'),
            detail: uiText('Approve or change parts'),
            state: 'attention',
          }
        : {
            title: uiText('Plan'),
            detail: parts.length
              ? fill(uiText('%@ parts'), parts.length)
              : flow?.name ?? uiText('Direct scope'),
            state: 'done',
          };

  const buildStep: LifecycleStep =
    status === 'planning' || status === 'plan'
      ? {
          title: uiText('Build & verify'),
          detail: uiText('Isolated build & checks'),
          state: 'upcoming',
        }
      : status === 'building'
        ? {
            title: uiText('Build & verify'),
            detail: asks
              ? uiText('Needs your input')
              : goal.status === 'paused'
                ? uiText('Goal paused')
                : working
                  ? working === 1
                    ? uiText('1 agent working')
                    : fill(uiText('%@ agents working'), working)
                  : uiText('Queued'),
            state: asks ? 'attention' : 'active',
          }
        : status === 'observing'
          ? {
              title: uiText('Build & verify'),
              detail: uiText('Observing outcome window'),
              state: 'active',
            }
          : status === 'stopped'
            ? {
                title: uiText('Build & verify'),
                detail: uiText('Stopped'),
                state: 'attention',
              }
            : status === 'refuted'
              ? {
                  title: uiText('Build & verify'),
                  detail: uiText('Proved not real'),
                  state: 'done',
                }
              : {
                  title: uiText('Build & verify'),
                  detail: uiText('Checks passed'),
                  state: 'done',
                };

  const reviewStep: LifecycleStep =
    status === 'ready'
      ? {
          title: uiText('Review & accept'),
          detail: uiText('Waiting for your review'),
          state: 'attention',
        }
      : status === 'accepted'
        ? {
            title: uiText('Review & accept'),
            detail: result?.branch ? uiText('Saved to branch') : uiText('Saved to folder'),
            state: 'done',
          }
        : status === 'refuted'
          ? {
              title: uiText('Review & accept'),
              detail: uiText('No patch needed'),
              state: 'done',
            }
          : {
              title: uiText('Review & accept'),
              detail: uiText('Inspect diff & accept'),
              state: 'upcoming',
            };

  const outcomeStep: LifecycleStep =
    goal.status === 'achieved'
      ? {
          title: uiText('Outcome'),
          detail: uiText('Goal achieved'),
          state: 'done',
        }
      : status === 'accepted'
        ? {
            title: uiText('Outcome'),
            detail: targetLabel ?? uiText('Merge or run next cycle'),
            state: 'active',
          }
        : status === 'refuted'
          ? {
              title: uiText('Outcome'),
              detail: uiText('Closed with proof'),
              state: 'done',
            }
          : {
              title: uiText('Outcome'),
              detail: targetLabel ?? uiText('Merge to project'),
              state: 'upcoming',
            };

  return [planStep, buildStep, reviewStep, outcomeStep];
}

function CycleHorizonBar({
  view,
  selectRun,
}: {
  view: GoalPartsView;
  selectRun?: (runId?: string) => void;
}) {
  const past = view.pastRuns ?? [];
  if (!past.length || !selectRun) return null;
  const chronological = [...past].reverse();
  const currentNum = chronological.length + 1;

  return (
    <nav className="gp-horizon-bar" aria-label={uiText('Previous cycles')}>
      <span className="gp-horizon-label">
        <Layers size={12} aria-hidden="true" />
        {uiText('Campaign')}
      </span>
      <div className="gp-horizon-pills">
        {chronological.map((run, idx) => {
          const active = view.archived && view.runId === run.id;
          return (
            <button
              key={run.id}
              type="button"
              className="gp-horizon-pill"
              data-active={active || undefined}
              data-status={run.status}
              title={run.summary}
              onClick={() => selectRun(active ? undefined : run.id)}
            >
              <span className="gp-horizon-idx">#{idx + 1}</span>
              <span>{run.flowName ?? uiText('Cycle')}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="gp-horizon-pill"
          data-active={!view.archived || undefined}
          data-current="true"
          onClick={() => selectRun(undefined)}
        >
          <span className="gp-horizon-idx">#{currentNum}</span>
          <span>{uiText('Current')}</span>
        </button>
      </div>
    </nav>
  );
}

function GoalLifecycle({ view, goal }: { view: GoalPartsView; goal: Goal }) {
  const steps = useMemo(() => buildLifecycle(view, goal), [view, goal]);
  const pct = view.limit > 0 ? Math.min(100, Math.round((view.used / view.limit) * 100)) : 0;
  const highUsage = pct >= 85;

  return (
    <div className="gp-exec-header">
      <div className="gp-exec-telemetry">
        {view.flow && (
          <span className="gp-telemetry-chip">
            <ShieldCheck size={12} aria-hidden="true" />
            <b>{view.flow.name}</b>
            <em>{view.flow.gate === 'autonomous' ? uiText('Autonomous') : uiText('Supervised')}</em>
          </span>
        )}
        <span className="gp-telemetry-chip">
          <GitBranch size={12} aria-hidden="true" />
          <span>{view.delivers === 'branch' ? uiText('Isolated branch') : uiText('Isolated snapshot')}</span>
        </span>
        <span className="gp-budget-meter" data-warn={highUsage || undefined}>
          <span className="gp-budget-text">
            <b>{view.used}</b> / {view.limit} {uiText('turns')}
          </span>
          <span className="gp-budget-track" aria-hidden="true">
            <span className="gp-budget-fill" style={{ width: `${pct}%` }} />
          </span>
        </span>
      </div>

      <ol className="gp-lifecycle" aria-label={uiText('Goal progress')}>
        {steps.map((step, index) => (
          <li
            key={index}
            className="gp-step"
            data-state={step.state}
            aria-current={step.state === 'active' || step.state === 'attention' ? 'step' : undefined}
          >
            <span className="gp-step-num" aria-hidden="true">
              {step.state === 'done' ? <Check size={11} /> : `0${index + 1}`}
            </span>
            <div className="gp-step-copy">
              <strong>{step.title}</strong>
              <small>{step.detail}</small>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SingleClaimTrack({ view }: { view: GoalPartsView }) {
  const { whole, status, flow } = view;
  const flowSpec = flow ? claimFlowFor(flow.key) : undefined;
  const hasProbe =
    !!flowSpec?.probeFirst ||
    whole.turn?.kind === 'probe' ||
    status === 'refuted' ||
    whole.checks.some((c) => c.source === 'probe');

  const builder = whole.turn?.kind === 'work' ? whole.turn.agent : whole.builtBy;
  const verifierHit = whole.verdicts.find(
    (v) => v.by !== 'rodeo' && v.by !== 'owner' && v.by !== builder
  );
  const verifier =
    whole.turn?.kind === 'check'
      ? whole.turn.agent
      : verifierHit
        ? (verifierHit.by as Investigator)
        : undefined;

  const passedChecks = whole.checks.filter(
    (c) => whole.verdicts.find((v) => v.check === c.id)?.status === 'pass'
  ).length;
  const filesCount = whole.files?.length ?? 0;

  interface TrackNode {
    code: string;
    title: string;
    detail: string;
    agent?: Investigator;
    tone: 'done' | 'live' | 'warn' | 'muted';
  }

  const nodes: TrackNode[] = [
    {
      code: '01',
      title: uiText('Workspace snapshot'),
      detail: view.delivers === 'branch' ? uiText('Clean container checkout') : uiText('Isolated folder copy'),
      tone: 'done',
    },
  ];

  if (hasProbe) {
    const probing = whole.turn?.kind === 'probe';
    const probeDone = status === 'refuted' || whole.built || (!probing && status !== 'planning');
    nodes.push({
      code: '02',
      title: uiText('Premise probe'),
      detail:
        status === 'refuted'
          ? uiText('Proved not real')
          : probing
            ? uiText('Testing premise…')
            : probeDone
              ? uiText('Premise confirmed')
              : uiText('Pending'),
      agent: probing ? whole.turn?.agent : undefined,
      tone: probing ? 'live' : probeDone ? 'done' : 'muted',
    });
  }

  if (status !== 'refuted') {
    const building = whole.turn?.kind === 'work';
    const built = whole.built;
    const buildCode = hasProbe ? '03' : '02';
    const fanout =
      whole.candidateCount && whole.candidateCount > 1
        ? `${whole.candidateCount}× · `
        : '';
    nodes.push({
      code: buildCode,
      title: uiText('Isolated build'),
      detail: building
        ? turnText(whole)
        : built
          ? `${fanout}${filesCount === 1 ? uiText('1 file') : fill(uiText('%@ files'), filesCount)}`
          : uiText('Pending'),
      agent: builder,
      tone: building ? 'live' : built ? 'done' : 'muted',
    });

    const checking = whole.turn?.kind === 'check';
    const verified = status === 'ready' || status === 'accepted';
    const checkCode = hasProbe ? '04' : '03';
    nodes.push({
      code: checkCode,
      title: uiText('Cross-vendor check'),
      detail: checking
        ? turnText(whole)
        : verified || whole.verdicts.length > 0
          ? `${passedChecks}/${whole.checks.length} ${uiText('passed')}`
          : uiText('Independent verifier'),
      agent: verifier,
      tone: checking ? 'live' : verified ? 'done' : 'muted',
    });
  }

  return (
    <section className="gp-surface-card gp-track-card" aria-label={uiText('Execution pipeline')}>
      <div className="gp-track-nodes">
        {nodes.map((node, idx) => (
          <div key={node.code} className="gp-track-segment">
            {idx > 0 && (
              <span className="gp-track-connector" aria-hidden="true">
                <ArrowRight size={12} />
              </span>
            )}
            <div className="gp-track-node" data-tone={node.tone}>
              <div className="gp-track-top">
                <span className="gp-stage-code">{node.code}</span>
                <strong>{node.title}</strong>
                {node.agent && (
                  <span className="gp-track-agent" title={agentNames[node.agent]}>
                    <ProviderGlyph provider={node.agent} size={11} tinted />
                    {agentNames[node.agent]}
                  </span>
                )}
              </div>
              <small>{node.detail}</small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function LiveExecutionCard({
  view,
  goal,
  live,
  now,
  name,
  send,
  sending,
}: Acting & {
  view: GoalPartsView;
  goal: Goal;
  live: GoalPartsLive;
  now: number;
  name: (id: string) => string;
}) {
  const allNodes = [view.whole, ...flattenParts(view.parts)];
  const busy = allNodes.some((p) => p.turn);
  const pausedNotice =
    view.status !== 'accepted' && goal.status === 'paused'
      ? uiText('This goal is paused, so nothing new starts.')
      : view.status !== 'accepted' && goal.status === 'achieved'
        ? uiText('This goal is achieved, so nothing new starts.')
        : undefined;

  if (view.status === 'stopped') {
    return (
      <section className="gp-surface-card gp-live-card" role="status">
        <div className="gp-live-head">
          <div>
            <strong>{uiText('Stopped. Finished parts are kept.')}</strong>
            {pausedNotice && <p>{pausedNotice}</p>}
          </div>
          {!view.archived && (
            <Button
              size="sm"
              disabled={!!sending}
              busyLabel={sending === 'continue' && uiText('Continuing…')}
              onClick={() => send({ action: 'continue' })}
            >
              {uiText('Continue')}
            </Button>
          )}
        </div>
        <Resting resting={view.resting} />
      </section>
    );
  }

  return (
    <section className="gp-surface-card gp-live-card" role="status">
      {pausedNotice && <p className="gp-paused-note">{pausedNotice}</p>}
      <Working parts={allNodes} whole={view.whole.id} live={live} now={now} name={name} />
      {!busy && !pausedNotice && (
        <p className="gp-waiting-agent">
          {view.whole.turn ? turnText(view.whole) + '…' : uiText('Waiting for a free agent')}
        </p>
      )}
      <Resting resting={view.resting} />
    </section>
  );
}

function boardCaption(view: GoalPartsView, goal: Goal['status']) {
  const { status, done, total } = view;
  if (status !== 'accepted' && goal === 'paused') return uiText('This goal is paused, so nothing new starts.');
  if (status !== 'accepted' && goal === 'achieved') return uiText('This goal is achieved, so nothing new starts.');
  if (status === 'plan') return uiText('Proposed parts. Nothing has been built yet.');
  if (status === 'stopped') return uiText('Stopped. Finished parts are kept.');
  if (total > 0) return fill(uiText('%@ of %@ parts checked — click any part to inspect'), done, total);
  return '';
}

function Legend({ view }: { view: GoalPartsView }) {
  const all = [view.whole, ...flattenParts(view.parts)];
  const hasRefuted = all.some((p) => p.state === 'refuted' || p.state === 'pruned');
  const hasObserving = all.some((p) => p.state === 'observing');
  const hasOwner = all.some((p) => p.state === 'owner');
  return (
    <span className="gp-legend">
      <i data-state="done" /> {uiText('Checked')}
      <i data-state="working" /> {uiText('Being built')}
      <i data-state="waiting" /> {uiText('Waiting')}
      {hasOwner && (
        <>
          <i data-state="owner" /> {uiText('Needs you')}
        </>
      )}
      {hasRefuted && (
        <>
          <i data-state="refuted" /> {uiText('Refuted')}
        </>
      )}
      {hasObserving && (
        <>
          <i data-state="observing" /> {uiText('Observing')}
        </>
      )}
    </span>
  );
}

function findPartDeep(parts: GoalPartView[], id?: string): GoalPartView | undefined {
  if (!id) return undefined;
  for (const p of parts) {
    if (p.id === id) return p;
    if (p.children) {
      const sub = findPartDeep(p.children, id);
      if (sub) return sub;
    }
  }
  return undefined;
}

function OverviewCanvas({
  view,
  goal,
  live,
  now,
  picking,
  focused,
  onClearFocus,
  selectRun,
  openRun,
  onSelectFile,
  send,
  sending,
}: Acting & {
  view: GoalPartsView;
  goal: Goal;
  live: GoalPartsLive;
  now: number;
  picking: Picking;
  focused?: GoalPartView;
  onClearFocus: () => void;
  selectRun?: (runId?: string) => void;
  openRun?: (id: string, tab?: 'transcript' | 'diff') => void;
  onSelectFile: (path?: string) => void;
}) {
  const { picked, marked, pick, mark, name } = picking;
  const acting = { send, sending };
  const names = (ids: string[]) => ids.map(name).join(', ');
  const multiPart = view.parts.length > 0 || !!view.plan;
  const { rows, blocks, edges } = useMemo(
    () => (multiPart ? shapeOf(view, focused) : { rows: [], blocks: [], edges: [] }),
    [view, focused, multiPart]
  );
  const levelParts = focused?.children ?? partsIn(view);
  const far = useMemo(() => (marked.length ? undefined : unrelated(levelParts, picked)), [levelParts, picked, marked]);
  const wholeChange = useChange({ part: view.whole, whole: true, names, mark, ...acting });

  const decisionActive = hasNextDecision(view);
  const pausedOrAchieved =
    view.status !== 'accepted' && (goal.status === 'paused' || goal.status === 'achieved');
  const reportShownInDecision =
    view.status === 'ready' || view.status === 'accepted' || view.status === 'refuted';
  const hasSingleChecks =
    view.whole.checks.length > 1 || view.whole.verdicts.length > 0 || !!view.whole.measures?.length;
  const hasSingleDeliverable =
    !!view.whole.files?.length || !!view.whole.reopenIf || (!reportShownInDecision && !!view.whole.report);

  return (
    <section className="gp-main" aria-label={uiText('Overview')}>
      <CycleHorizonBar view={view} selectRun={selectRun} />
      <GoalLifecycle view={view} goal={goal} />

      {view.archived && selectRun && (
        <div className="gp-archived-bar">
          <span>{uiText('Viewing archived cycle')}</span>
          <Button size="sm" variant="outline" onClick={() => selectRun(undefined)}>
            <ArrowLeft size={13} /> {uiText('Back to current')}
          </Button>
        </div>
      )}

      {decisionActive && (
        <NextDecision
          view={view}
          goal={goal}
          name={name}
          openRun={openRun}
          onSelectFile={onSelectFile}
          {...acting}
        />
      )}

      {(!decisionActive || pausedOrAchieved || view.working > 0 || view.resting.length > 0) && (
        <LiveExecutionCard
          view={view}
          goal={goal}
          live={live}
          now={now}
          name={name}
          {...acting}
        />
      )}

      <PivotCard view={view} />
      <MisfitCard view={view} names={names} />

      {multiPart ? (
        <div className="gp-surface-card gp-board-card">
          <div className="gp-top">
            {focused ? (
              <button type="button" className="gp-drill-back" onClick={onClearFocus}>
                <ArrowLeft size={13} /> {uiText('All parts')} / <b>{focused.title}</b>
              </button>
            ) : (
              <span role="status">{boardCaption(view, goal.status)}</span>
            )}
            {!!view.parts.length && <Legend view={view} />}
          </div>
          <Stones
            rows={rows}
            blocks={blocks}
            edges={edges}
            parts={levelParts}
            label={fill(uiText('%@ parts'), levelParts.length)}
            picked={picked}
            marked={marked}
            far={far}
            pick={pick}
          />
          <Pace view={view} now={now} />
        </div>
      ) : (
        <>
          <SingleClaimTrack view={view} />
          {(hasSingleDeliverable || hasSingleChecks) && (
            <div className="gp-single-grid">
              {hasSingleDeliverable && (
                <Delivered
                  part={view.whole}
                  hideReport={reportShownInDecision}
                  className="gp-surface-card"
                  onSelectFile={(file) => onSelectFile(file)}
                />
              )}
              {hasSingleChecks && (
                <div className="gp-surface-card gp-single-checks">
                  {(view.whole.checks.length > 1 || view.whole.verdicts.length > 0) && (
                    <Checks
                      title={uiText('Verification checks')}
                      checks={joints(view.whole.checks)}
                      verdicts={view.whole.verdicts}
                      note={lastCheck(view.whole)}
                      change={!view.archived ? wholeChange : undefined}
                    />
                  )}
                  <Measures measures={view.whole.measures} verdicts={view.whole.measureVerdicts} />
                </div>
              )}
            </div>
          )}
        </>
      )}
      <ExecutionLineage goal={goal} view={view} name={name} pick={pick} selectRun={selectRun} />
    </section>
  );
}

function Side({
  view,
  goal,
  parts,
  now,
  picking,
  inMainCanvas,
  focusPart,
  openRun,
  onSelectFile,
}: {
  view: GoalPartsView;
  goal: Goal;
  parts: GoalPartsState;
  now: number;
  picking: Picking;
  inMainCanvas: boolean;
  focusPart: (id?: string) => void;
  openRun?: (id: string, tab?: 'transcript' | 'diff') => void;
  onSelectFile: (path?: string) => void;
}) {
  const { live, send, sending, selectRun } = parts;
  const { picked, name, pick, mark } = picking;
  const planned = view.plan?.parts.find((p) => p.id === picked);
  if (planned) return <PlannedPanel part={planned} parts={view.plan!.parts} name={name} pick={pick} />;
  const shared = {
    goal,
    live,
    now,
    name,
    mark,
    focusPart,
    selectRun,
    openRun,
    onSelectFile,
    inMainCanvas,
    send,
    sending,
  };
  const part = findPartDeep(view.parts, picked);
  if (part) {
    return (
      <PartPanel
        key={part.id}
        part={part}
        goalId={view.goalId}
        runId={view.runId}
        archived={view.archived}
        revision={view.revision}
        pick={pick}
        {...shared}
      />
    );
  }
  return <WholePanel view={view} {...shared} />;
}

export function PartsPage({ goal, parts, exists, tab, panel, metricsPanel, openRun }: Props) {
  const { view, live, error, retry, selectedRunId, history, selectRun, send, sending } = parts;
  const now = useNow();
  const picking = usePicking(view);
  const [focusedId, setFocusedId] = useState<string>();
  const [diffFile, setDiffFile] = useState<string>();

  useEffect(() => {
    setFocusedId(undefined);
    setDiffFile(undefined);
  }, [goal.id, view?.runId]);

  const focused = useMemo(
    () => (view && focusedId ? findPartDeep(view.parts, focusedId) : undefined),
    [view, focusedId]
  );

  if ((exists || selectedRunId) && !view)
    return (
      <p className="gp-loading" role={error ? 'alert' : 'status'}>
        {error || uiText('Loading the parts…')}{' '}
        {error && (
          <Button size="sm" variant="outline" onClick={retry}>
            {uiText('Retry')}
          </Button>
        )}
      </p>
    );

  if (!view) {
    return (
      <div className="gp gp-empty">
        <div className="gp-launch">
          {error && (
            <p className="gp-error-banner" role="alert">
              {error}
            </p>
          )}
          <StartCard
            metricsPanel={metricsPanel}
            goal={goal}
            trackRecords={history?.trackRecords}
            pastRuns={history?.pastRuns}
            onSelectRun={selectRun ? (id) => selectRun(id) : undefined}
            send={send}
            sending={sending}
          />
        </div>
      </div>
    );
  }

  const showPanel = panel || !!picking.picked;
  const acceptNote =
    view.delivers === 'branch'
      ? uiText('Accepting creates a new branch in your project. Nothing else in it changes.')
      : uiText('Accepting puts the result in a folder on this computer.');

  return (
    <div className="gp" data-panel={showPanel || undefined}>
      {tab === 'Activity' ? (
        <Activity view={view} name={picking.name} pick={picking.pick} />
      ) : (
        <OverviewCanvas
          view={view}
          goal={goal}
          live={live}
          now={now}
          picking={picking}
          focused={focused?.children?.length ? focused : undefined}
          onClearFocus={() => setFocusedId(undefined)}
          selectRun={selectRun}
          openRun={openRun}
          onSelectFile={(path) => setDiffFile(path ?? '')}
          send={send}
          sending={sending}
        />
      )}
      {showPanel && (
        <aside className="gp-panel" id="goal-details" aria-label={uiText('Goal details')}>
          {error && <p role="alert">{error}</p>}
          {!picking.picked && metricsPanel}
          <Side
            view={view}
            goal={goal}
            parts={parts}
            now={now}
            picking={picking}
            inMainCanvas={tab !== 'Activity'}
            focusPart={(id) => {
              setFocusedId(id);
              picking.pick(id);
            }}
            openRun={openRun}
            onSelectFile={(path) => setDiffFile(path ?? '')}
          />
        </aside>
      )}
      <GoalDiffDialog
        goalId={view.goalId}
        runId={view.runId}
        open={diffFile !== undefined}
        initialFile={diffFile || undefined}
        acceptNote={acceptNote}
        onAccept={
          view.status === 'ready' && !view.archived && !view.result?.branch && !view.result?.folder
            ? () => send({ action: 'accept' })
            : undefined
        }
        accepting={sending === 'accept'}
        onClose={() => setDiffFile(undefined)}
      />
    </div>
  );
}
