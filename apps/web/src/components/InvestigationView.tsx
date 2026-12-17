import { ActionPanel, ActionBar } from './ActionPanel';
import {
  type GoalActionSummary,
  type GoalResult,
  type GoalActionState,
  actionBasis,
  actionBusy,
  planIsCurrent,
} from '@rodeo/protocol';
import { FindingsCanvas } from './FindingsCanvas';
import { Menu } from '@base-ui/react/menu';
import { SupervisorPanel, Source } from './SupervisorPanel';
import { ClueWorkbench, clueLabels } from './ClueWorkbench';
import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { progressFor } from './actionGraph';
import { ReadingText } from './ReadingView';
import { PlanningOptions } from './PlanningOptions';
import { investigationNext, proposalFailure } from './investigationStatus';
import { InvestigationDrawer } from './InvestigationDrawer';
import { RodeoMark } from './Icons';
import {
  MessageCircleQuestion,
  Ellipsis,
  Asterisk,
  Navigation2,
  Compass,
  Hexagon,
  Layers3,
  ScanSearch,
  ShieldCheck,
  Split,
  CircleAlert,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  Activity,
  Users,
  GitBranch,
  History,
  Link2,
  Plus,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';

import { reuseIssue, type ResearchStep, type Rerun } from '@rodeo/protocol';
import {
  currentAnswer,
  reviewedByAuthor,
  pendingPass,
  sessionPartial,
  agentNames,
  teamMembers,
  investigators,
  agentsToRun,
  proposalKeys,
  type Investigator,
  strategyFor,
  type WorkRecord,
  type ClueRequest,
  type InvestigationAction,
  type InvestigationRound,
  type ResearchTeam,
  type SavedCheckSeries,
  type Strategy,
} from '@rodeo/protocol';
import { api } from '../api';
import { Picker, Segments } from './Controls';
import type { DecisionKind } from './decisionGraph';
import { DecisionCanvas } from './DecisionCanvas';
import { UpgradeTimeline } from './UpgradeTimeline';
import { Orbit, WorkMark } from './ActivityMotion';
import { Button } from './ui/button';
import './investigation.css';

import { InvestigationTeam, type AgentInventory } from './InvestigationTeam';
type Props = AgentInventory & {
  openNext?: boolean;
  linkedActions: GoalActionSummary[];
  results?: GoalResult[];
  actionState?: GoalActionState;
  sourceAvailable: boolean;
  independentSteps: boolean;
  deleteAction?: React.ReactNode;
  runNumber?: number;
  id: string;
  version: number;
  name: string;
  checks: SavedCheckSeries[];
  select: (id?: string) => void;
  refresh: () => Promise<void>;
};
type Choice = NonNullable<InvestigationRound['decision']>['choice'];
type Kind = 'observation' | 'constraint' | 'question';
const when = (at: string) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const labels = {
  A: 'A',
  B: 'B',
  C: 'C',
  combine: 'Combined',
  reject: 'Reject',
  hold: 'Wait for evidence',
  investigate: 'Investigate further',
};
const kinds = {
  observation: 'Observation',
  constraint: 'Constraint',
  question: 'Question',
  report: 'Saved check',
  analysis: 'Agent analysis',
  direction: 'Direction',
};

const targets = [
  { value: 'investigation', label: 'Whole investigation' },
  ...investigators.map((value) => ({ value, label: agentNames[value] + ' proposal' })),
  { value: 'review', label: 'Review only' },
] as const;
const steps = {
  clues: { label: 'Clues', icon: Layers3 },
  directions: { label: 'Directions', icon: Compass },
  investigation: { label: 'Investigate', icon: ScanSearch },
  claude: { label: 'Claude', icon: Asterisk },
  codex: { label: 'Codex', icon: Hexagon },
  agy: { label: agentNames.agy, icon: Navigation2 },
  review: { label: 'Review', icon: ShieldCheck },
  decision: { label: 'Decide', icon: Split },
};
const panels = {
  ...steps,
  actions: { label: 'Actions', icon: GitBranch },
  clue: { label: 'Run clue', icon: steps.clues.icon },
  planning: { label: 'Investigation options', icon: RodeoMark },
  supervisor: { label: 'Investigation details', icon: RodeoMark },
  history: { label: 'Run history', icon: History },
  activity: { label: 'Activity', icon: Activity },
  run: { label: 'Configure run', icon: Play },
};
type Panel = keyof typeof panels;
const teamName = (team: ResearchTeam) =>
  teamMembers(team)
    .map((id) => agentNames[id])
    .join(' + ');
function Proposal({
  option,
  author,
  letter,
  reports,
  evidence,
}: {
  option: Strategy;
  author: string;
  letter: string;
  reports: InvestigationRound['reports'];
  evidence: WorkRecord['findings'];
}) {
  return (
    <article className="iv-option">
      <div className="problem-line">
        <span className="iv-label">
          {letter === 'Combined' ? 'Combined proposal' : 'Proposal ' + letter} · {author}
        </span>
      </div>
      <h3>{option.name}</h3>
      <ReadingText text={option.hypothesis} />
      {option.alternative && <small>Approach · {option.alternative}</small>}
      {option.draft && (
        <>
          <strong>Proposed draft</strong>
          <ReadingText text={option.draft} />
        </>
      )}
      <strong>Proposed experience</strong>
      <ReadingText text={option.experience} />
      <strong>Weak point</strong>
      <ReadingText text={option.risk} />
      <strong>First test</strong>
      <ReadingText text={option.test} />
      <strong>Stop if</strong>
      <ReadingText text={option.stopIf} />
      <details>
        <summary>Evidence · {option.sources.length}</summary>
        {option.sources.length ? (
          option.sources.map((id, i) => {
            const f = evidence.find((x) => x.id === id);
            const reading = reports?.find((s) => s.id === id);
            return (
              <p key={i}>
                <b>
                  {id} · {f?.source ?? reading?.label}
                  {f?.retiredAt ? ' · Retired since this run' : ''}
                </b>
                <br />
                {f?.text ?? reading?.text}
              </p>
            );
          })
        ) : (
          <p>No linked observations. Treat this as a hypothesis.</p>
        )}
      </details>
      <details>
        <summary>Prototype plan · {option.steps.length} steps</summary>
        {option.steps.map((s, i) => (
          <p key={i}>
            <b>{s.title}</b>
            <br />
            {s.deliverable}
          </p>
        ))}
        <strong>Checks</strong>
        {option.checks.map((c, i) => (
          <p key={i}>{c}</p>
        ))}
      </details>
    </article>
  );
}
export function InvestigationView({
  openNext,
  linkedActions,
  results,
  actionState,
  sourceAvailable,
  independentSteps,
  deleteAction,
  runtimes,
  agentDefaults,
  id,
  runNumber,
  version,
  name,
  checks,
  select,
  refresh,
}: Props) {
  const [data, set] = useState<WorkRecord>();
  const [working, wait] = useState(false);
  const [error, warn] = useState('');
  const [tick, bump] = useState(0);
  const installed = (id: Investigator) => (independentSteps || id !== 'agy') && !!(runtimes[id]?.vmAuthConfigured ?? runtimes[id]?.installed);
  const [team, chooseTeam] = useState<Investigator[]>(() => {
    const defaults = teamMembers('pair').filter(installed);
    return defaults.length ? defaults : investigators.filter(installed);
  });
  const [reviewer, chooseReviewer] = useState<Investigator>();
  const [focus, editFocus] = useState('');
  const [kind, setKind] = useState<Kind>('observation');
  const [text, write] = useState('');
  const [source, cite] = useState('');
  const index = runNumber === undefined ? undefined : runNumber - 1;
  const [choice, choose] = useState<Choice>();
  const [reason, explain] = useState('');
  const [adding, toggle] = useState(false);
  const [removing, remove] = useState<string>();
  const [pendingReport, selectReport] = useState('');

  const [passId, selectPass] = useState<string>();
  const [passFocus, setPassFocus] = useState('');
  const [findingsOpen, setFindings] = useState(false);
  const [planId, selectPlan] = useState<string>();
  const [taskId, selectTask] = useState<string>();
  function showActions(plan?: string, task?: string) {
    if (plan !== 'draft') setFindings(false);
    selectPass(undefined);
    selectPlan(plan);
    selectTask(task);
    show('actions');
  }
  const [selectedPart, highlight] = useState<DecisionKind>();
  const [sourceId, selectSource] = useState<string>();
  function supervisor(id?: string, part?: DecisionKind, source?: string) {
    selectSource(source);
    highlight(part);
    if (id && panel === 'history') setFindings(false);
    selectPass(id);
    show('supervisor');
  }
  const [panel, open] = useState<Panel>();
  const closing = useRef<Animation | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const [direction, setDirection] = useState('');
  const [target, aim] = useState<ResearchStep>('investigation');
  const [clueId, inspectClue] = useState<string>();
  const [draft, editDraft] = useState<ClueRequest>({ mode: 'generate', focus: '' });
  const [proposalsOnly, stopAtProposals] = useState(false);
  function cluePanel(id?: string, request?: ClueRequest) {
    if (request) editDraft(request);
    inspectClue(id);
    show('clue');
  }
  const [rerun, configure] = useState<Rerun>();
  function addDirection(step: ResearchStep) {
    aim(step);
    show('directions');
    toggle(true);
  }
  function show(step?: Panel) {
    closing.current?.cancel();
    closing.current = null;
    const drawer = body.current?.parentElement;
    if (!step && drawer?.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const exit = drawer.animate(
        { transform: [getComputedStyle(drawer).transform, 'translateX(100%)'] },
        { duration: 160, easing: 'ease-in', fill: 'forwards' }
      );
      closing.current = exit;
      exit.onfinish = () => {
        if (closing.current === exit) {
          closing.current = null;
          remove(undefined);
          toggle(false);
          open(undefined);
        }
      };
      return;
    }
    remove(undefined);
    toggle(false);
    open(step);
  }
  const requestedStep = useRef(openNext);
  useEffect(() => {
    if (working) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const next = await api.investigation(id);
        if (disposed) return;
        set(next);
        if (requestedStep.current) {
          requestedStep.current = false;
          const plan = next.actionPlans?.at(-1);
          if (next.actionOrigin && plan) showActions(plan.id, progressFor(next, plan).next?.id);
        }
        if (
          actionBusy(next.actionPlans?.at(-1)) ||
          next.linkedWork?.some((w) => w.running || w.evaluating) ||
          next.passes?.at(-1)?.status === 'running' ||
          next.rounds.at(-1)?.status === 'running' ||
          next.clueRuns?.at(-1)?.status === 'running'
        )
          timer = setTimeout(read, 1000);
      } catch (e) {
        if (!disposed) warn((e as Error).message);
      }
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, version, tick, working, actionState?.phase, actionState?.status, actionState?.evaluation]);
  const snapshotPage = useRef<Panel | undefined>(undefined);
  useEffect(() => {
    choose(undefined);
    explain('');
    if (runNumber !== undefined) show(snapshotPage.current ?? 'investigation');
    snapshotPage.current = undefined;
  }, [runNumber]);
  function switchRound(n?: number) {
    if (n !== index) select(n === undefined ? id : id + '/runs/' + (n + 1));
    choose(undefined);
    explain('');
  }
  async function submit(a: InvestigationAction) {
    wait(true);
    warn('');
    try {
      const next = await api.investigate(id, a);
      if (next.id !== id) {
        await refresh();
        select(next.id);
        return;
      }
      set(next);
      switchRound();
      remove(undefined);

      if (a.action === 'planActions') showActions(next.actionPlans?.at(-1)?.id);
      if (a.action === 'advanceActions' || (a.action === 'supplyAction' && a.automatic)) show();
      if (a.action === 'supervise' || a.action === 'solve') {
        selectPlan(undefined);
        setPassFocus('');
        configure(undefined);
        setFindings(false);
        supervisor();
      }
      if (a.action === 'runClue') cluePanel(next.clueRuns?.at(-1)?.id);
      if (a.action === 'useClue') show('clues');
      if (a.action === 'direction') {
        setDirection('');
        toggle(false);
      }
      if (a.action === 'add') {
        write('');
        cite('');
        toggle(false);
      }
      if (a.action === 'investigate') {
        setFindings(false);
        selectPlan(undefined);
        selectPass(undefined);
        editFocus('');
        configure(undefined);
        show('activity');
      }
      if (a.action === 'report') selectReport('');
      await refresh();
      if (a.action === 'handoff') select(next.rounds.at(-1)?.decision?.planId);
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const pageKey = [
    runNumber ?? 'live-' + data?.rounds.length,
    panel,
    panel === 'actions'
      ? [planId, taskId].join('/')
      : panel === 'clue'
        ? clueId
        : panel === 'supervisor'
          ? passId
            ? 'history-' + passId + '-' + selectedPart + '-' + sourceId
            : data?.passes?.at(-1)?.id
          : '',
  ].join('/');
  useLayoutEffect(() => {
    const page = body.current;
    if (!page) {
      previousFocus.current?.focus({ preventScroll: true });
      previousFocus.current = null;
      return;
    }
    if (!previousFocus.current && document.activeElement instanceof HTMLElement)
      previousFocus.current = document.activeElement;
    const restore = panel === 'supervisor' ? 0 : (scrollPositions.current.get(pageKey) ?? 0);
    page.scrollTop = restore * Math.max(0, page.scrollHeight - page.clientHeight);
    if (panel === 'supervisor' && selectedPart === 'check' && passId) {
      const detail =
        page.querySelector('.sv-verdict') ??
        page.querySelector('.sv-panel > [role=alert], .sv-panel > .sv-source, .sv-panel > .upgrade-timeline');
      if (detail)
        page.scrollTop += detail.getBoundingClientRect().top - page.getBoundingClientRect().top - 22;
    }
    if (!page.closest('aside')?.contains(document.activeElement)) page.focus({ preventScroll: true });
  }, [pageKey]);

  const back = (
    <Button variant="ghost" onClick={() => select()}>
      ← Goals
    </Button>
  );
  const warning = error && (
    <p role="alert">
      {error}{' '}
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          warn('');
          bump((n) => n + 1);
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
  const { revision, rounds, findings, actionOrigin } = data;
  const sourceLink = actionOrigin && sourceAvailable ? () => select(actionOrigin.problemId) : undefined;
  if (index !== undefined && !rounds[index])
    return (
      <div className="view-container problems">
        <p>Run unavailable.</p>
        <Button onClick={() => select(id)}>Open live workflow</Button>
      </div>
    );
  const n = index ?? rounds.length - 1;
  const r = rounds[n],
    last = rounds.at(-1);
  const review = r?.review,
    d = r?.decision;
  const passes = data.passes ?? [];
  const latestStep = passes.at(-1);
  const linked = linkedActions.find((a) => a.actionOrigin.passId === latestStep?.id);
  const historySteps = actionOrigin
    ? passes.slice(passes.findIndex((p) => p.id === actionOrigin.passId) + 1)
    : passes;
  const plans = data.actionPlans ?? [];
  const lastPlan = plans.at(-1);

  const acting = actionBusy(lastPlan);
  const supervising = latestStep?.status === 'running';
  const answer = currentAnswer(data);
  const pending = pendingPass(data);
  const clueRuns = data.clueRuns ?? [];
  const latestClue = clueRuns.at(-1);
  const clueBusy = latestClue?.status === 'running';
  const running = last?.status === 'running',
    busy = working || acting || running || clueBusy || supervising;

  const historical = index !== undefined;
  const stale = !!r && !historical && r.basis !== data.basis;
  const inputs = findings.filter((f) =>
    historical ? r.evidence.includes(f.id) || r.directions?.includes(f.id) : !f.retiredAt
  );
  const notes = inputs.filter((f) => f.kind !== 'direction');
  const directions = inputs.filter((f) => f.kind === 'direction');
  const isDirection = panel === 'directions';
  const retired = findings.filter((f) => f.retiredAt && (f.kind === 'direction') === isDirection);
  const reports = checks
    .filter((s) => s.projectId === data.projectId)
    .flatMap((s) =>
      s.entries.flatMap((e) =>
        e.report
          ? [
              {
                value: e.id,
                label: s.title + ' · ' + e.report.startDate + ' – ' + e.report.endDate,
                detail: when(e.createdAt),
              },
            ]
          : []
      )
    );
  const selectedReport = reports.find((x) => x.value === pendingReport) ?? reports[0];
  const selected = d && strategyFor(r, d.choice);
  const options: { value: Choice; label: string }[] = r
    ? r.proposals.map(({ strategy }, i) => ({
        value: proposalKeys[i],
        label: proposalKeys[i] + ' · ' + strategy.name,
      }))
    : [];
  if (review?.synthesis) options.push({ value: 'combine', label: 'Combined · ' + review.synthesis.name });
  options.push(
    { value: 'hold', label: 'Wait for evidence' },
    { value: 'reject', label: 'Reject these approaches' }
  );
  const decision =
    choice ?? (review?.recommendation === 'investigate' ? 'hold' : review?.recommendation) ?? 'hold';
  const rec = review && strategyFor(r, review.recommendation);

  const Icon = panel && panels[panel].icon;
  const panelLabel =
    panel && (panel === 'actions' ? (actionOrigin ? 'Action steps' : 'Plan an action') : panels[panel].label);
  const agent = investigators.find((id) => id === panel);
  const proposalIndex = r?.proposals.findIndex((p) => p.author === agent) ?? -1;
  const proposal = r?.proposals[proposalIndex];
  const pages: Panel[] = actionOrigin ? ['investigation'] : ['investigation', 'clues', 'directions'];
  if (r)
    pages.push(
      ...new Set([...r.proposals.map((p) => p.author), ...teamMembers(r.team)]),
      'review',
      'decision'
    );
  const failures = r
    ? teamMembers(r.team).flatMap((id) => {
        const event = proposalFailure(r, id);
        return event ? [{ id, event }] : [];
      })
    : [];
  const agentFailure = failures.find((f) => f.id === agent)?.event;
  const stopped = r?.status === 'failed' && r.activity.findLast((e) => e.kind === 'error');
  const reviewing = r?.activity.some((e) => e.title.startsWith('Fresh review'));
  const showFailure = (title: string, detail: string, context?: string) => (
    <section className="iv-failure" role="status">
      <div className="problem-line">
        <strong>
          <CircleAlert size={16} />
          {title}
        </strong>
        <Button size="sm" variant="ghost" onClick={() => show('activity')}>
          <Activity /> View activity
        </Button>
      </div>
      <p>{detail}</p>
      {context && <small>{context}</small>}
    </section>
  );
  const currentPage = panel ? pages.indexOf(panel) : -1;
  const pageOptions = pages.map((value) => {
    const StepIcon = panels[value].icon;
    const i = r?.proposals.findIndex((p) => p.author === value) ?? -1;
    const label = value === 'investigation' ? 'Brief' : panels[value].label;
    const failed = failures.some((f) => f.id === value);
    return {
      value,
      label: failed ? label + ' · Failed' : i < 0 ? label : proposalKeys[i] + ' · ' + label,
      icon: <StepIcon size={15} />,
    };
  });
  const base = rerun && rounds[rerun.round - 1];
  const partial = rerun && rerun.step !== 'investigation';
  const issue = base && rerun && reuseIssue(data, base, rerun.step);
  const hasMap = !historical && independentSteps && !!latestStep;
  const inspected = hasMap && passId ? passes.find((p) => p.id === passId) : undefined;
  const livePlan = lastPlan && (acting || planIsCurrent(data, lastPlan)) ? lastPlan : undefined;
  const activePlan = plans.find((p) => p.id === planId) ?? livePlan;
  const origin = passes.find((p) => p.id === activePlan?.passId);
  const sameLoop =
    !inspected || inspected === origin || (origin?.loop && inspected.loop?.id === origin.loop.id);
  const currentPlan = hasMap && (actionOrigin || sameLoop) && origin ? activePlan : undefined;
  const currentTrace =
    latestStep && ((latestStep.loop?.comparison ?? latestStep.round) === rounds.length || supervising);
  const trace = hasMap
    ? currentPlan
      ? origin
      : (inspected ?? (currentTrace ? latestStep : undefined))
    : undefined;
  const next = hasMap && investigationNext(data);
  const findingsView = hasMap && findingsOpen;
  const actionsView = !!currentPlan && !findingsView;
  const earlierTrace = currentPlan
    ? currentPlan !== livePlan
    : inspected &&
      (!currentTrace ||
        (inspected !== latestStep && (!inspected.loop || inspected.loop.id !== latestStep?.loop?.id)));
  const request =
    next && next.action === 'respond' && !actionsView && (findingsView || !earlierTrace) ? next : undefined;
  const showRequest = request && !findingsView && !panel;
  function latestCanvas() {
    setFindings(false);
    selectPass(undefined);
    selectPlan(undefined);
    show();
  }
  const actionProps = {
    data,
    plan: currentPlan,
    busy,
    submit,
    pick: (nodeId?: string) => showActions(currentPlan?.id, nodeId),
    draft: () => showActions('draft'),
  };
  const missing = agentsToRun(team, rerun?.step).find((id) => !installed(id));
  const missingReviewer = reviewer
    ? !installed(reviewer)
    : rerun?.step === 'review' && !base?.proposals.some((p) => installed(p.author));

  function prepare(step: ResearchStep = 'investigation') {
    stopAtProposals(false);
    if ((!r && !rerun) || (rerun?.round === n + 1 && rerun.step === step)) {
      show('run');
      return;
    }
    configure(r ? { round: n + 1, step } : undefined);
    const previous = r ? teamMembers(r.team) : team;
    chooseTeam(step === 'investigation' ? previous.filter(installed) : previous);
    const lastReviewer = r?.reviewer;
    chooseReviewer(lastReviewer && installed(lastReviewer) ? lastReviewer : undefined);
    editFocus(r?.focus ?? '');
    show('run');
  }
  function viewRun(i?: number, page: Panel = 'investigation') {
    if (i !== undefined && i !== index) snapshotPage.current = page;
    switchRound(i);
    if (i === undefined) latestCanvas();
    else show(page);
  }
  function openRound(number: number, page: Panel) {
    if (number === n + 1) show(page);
    else viewRun(number - 1, page);
  }
  const signal =
    !historical &&
    !data.dropReason &&
    (acting || running || clueBusy || supervising
      ? 'live'
      : request || pending?.status === 'ready' || (r?.status === 'ready' && !stale && !d && !pending)
        ? 'review'
        : undefined);
  const status = historical
    ? 'Run #' + (n + 1) + ' · Snapshot'
    : data.dropReason
      ? 'Dropped'
      : acting
        ? lastPlan?.status === 'planning'
          ? 'Planning actions'
          : 'Running actions'
        : supervising
          ? 'Rodeo is working'
          : clueBusy
            ? 'Checking clues'
            : running
              ? 'Run #' + (n + 1) + ' · Live'
              : request
                ? 'Waiting for you'
                : pending
                  ? pending.loop?.outcome === 'answer'
                    ? 'Answer ready'
                    : sessionPartial(pending)
                      ? 'Partial answer'
                      : pending.loop?.outcome === 'review'
                        ? 'Review ready'
                        : pending.loop?.outcome
                          ? 'Investigation paused'
                          : pending.status === 'failed'
                            ? 'Step failed'
                            : 'Next step ready'
                  : answer
                    ? 'Answered'
                    : stale
                      ? 'New inputs'
                      : !r
                        ? 'Ready to run'
                        : r.status === 'failed'
                          ? 'Run failed'
                          : d?.planId
                            ? 'Plan ready'
                            : d
                              ? 'Decided'
                              : r.proposalsOnly
                                ? 'Ready for review'
                                : 'Ready to decide';
  const primary = next && (
    <Button
      disabled={busy && !supervising && next.action !== 'actions'}
      onClick={() => {
        switch (next.action) {
          case 'actions':
            return showActions(livePlan?.id);
          case 'draft':
            return linked ? select(linked.id) : showActions('draft');
          case 'decision':
            return show('decision');
          case 'review':
            return openRound(latestStep?.loop?.comparison ?? n + 1, 'review');
          case 'planning':
            return show('planning');
          case 'respond':
          case 'details':
            return supervisor();
        }
      }}
    >
      {supervising && <Orbit />}
      {next.action === 'draft' ? (linked ? 'View action' : 'Create action') : next.label} <ArrowRight />
    </Button>
  );
  const rerunButton = (step: ResearchStep) => (
    <Button variant="outline" disabled={busy} onClick={() => prepare(step)}>
      <RotateCcw /> Rerun {step === 'review' ? 'review' : steps[step].label}
    </Button>
  );
  function addEvidence() {
    show('clues');
    toggle(true);
  }
  const addClue = !historical && (
    <Button variant="ghost" size="sm" onClick={addEvidence}>
      <Plus />
      Clue
    </Button>
  );
  const addButton = (step: ResearchStep) =>
    !historical && (
      <Button variant="outline" onClick={() => addDirection(step)}>
        <Plus /> Add direction
      </Button>
    );
  return (
    <div
      className="problems iv"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) show();
      }}
    >
      <header className="iv-header">
        <Button size="icon" variant="ghost" aria-label="Back to goal" onClick={() => select()}>
          <ArrowLeft />
        </Button>
        <div className="iv-heading">
          <small>
            <button className="goal-crumb" onClick={() => select()}>
              {name}
            </button>{' '}
            / {actionOrigin ? 'Action' : 'Investigation'}
          </small>
          <h2>
            <button
              title={data.title}
              onClick={() => (actionOrigin ? showActions(lastPlan?.id) : show('investigation'))}
            >
              {data.title}
            </button>
          </h2>
        </div>
        {!actionOrigin && linkedActions.length === 1 && (
          <Button
            variant="outline"
            size="sm"
            title={linkedActions[0].title}
            onClick={() => select(linkedActions[0].id)}
          >
            <GitBranch /> View action <ArrowRight />
          </Button>
        )}
        {!actionOrigin && linkedActions.length > 1 && (
          <Menu.Root>
            <Menu.Trigger render={<Button variant="outline" size="sm" />}>
              <GitBranch /> Actions · {linkedActions.length}
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className="ui-positioner" align="end" sideOffset={6}>
                <Menu.Popup className="iv-menu">
                  {linkedActions.map((a) => (
                    <Menu.Item key={a.id} onClick={() => select(a.id)}>
                      {a.title}
                    </Menu.Item>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
        {actionOrigin && lastPlan?.resultPlan && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              location.hash = '#results/' + data.id;
            }}
          >
            Results <ArrowRight />
          </Button>
        )}
        <Button
          size="sm"
          variant={panel === 'history' ? 'secondary' : 'outline'}
          onClick={() => show(panel === 'history' ? undefined : 'history')}
        >
          <History /> History{' '}
          <span className="iv-count">
            {rounds.length + clueRuns.length + historySteps.length + (actionOrigin ? plans.length : 0)}
          </span>
        </Button>
        {actionOrigin ? (
          <Button variant="ghost" size="sm" onClick={() => showActions(lastPlan?.id)}>
            Steps
          </Button>
        ) : (
          <Menu.Root>
            <Menu.Trigger
              render={<Button variant="ghost" size="icon-sm" />}
              aria-label="More investigation options"
            >
              <Ellipsis />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className="ui-positioner" align="end" sideOffset={6} collisionPadding={8}>
                <Menu.Popup className="iv-menu">
                  <Menu.Item onClick={() => show('investigation')}>
                    <ScanSearch />
                    Problem brief
                  </Menu.Item>
                  <Menu.Item onClick={() => show('clues')}>
                    <Layers3 />
                    Clues
                  </Menu.Item>
                  <Menu.Item onClick={() => show('directions')}>
                    <Compass />
                    Directions
                  </Menu.Item>
                  <Menu.Separator />
                  {!historical && actionBasis(data) && (
                    <Menu.Item disabled={busy} onClick={() => showActions('draft')}>
                      <GitBranch />
                      {linked ? 'Create another action' : 'Create action'}
                    </Menu.Item>
                  )}
                  {!historical && independentSteps && !data.dropReason && (
                    <Menu.Item disabled={busy} onClick={() => show('planning')}>
                      <RodeoMark size={15} />
                      Investigation options
                    </Menu.Item>
                  )}
                  {!historical && (
                    <Menu.Item disabled={busy} onClick={() => prepare()}>
                      <Users />
                      Agents and manual run
                    </Menu.Item>
                  )}
                  {!!(r || passes.length) && (
                    <Menu.Item
                      onClick={() =>
                        actionsView
                          ? showActions(currentPlan.id)
                          : !historical && (supervising || (trace && !running) || (!r && passes.length))
                            ? supervisor(trace?.id)
                            : show('activity')
                      }
                    >
                      <Activity />
                      Activity
                    </Menu.Item>
                  )}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
      </header>
      {warning}
      {!independentSteps && (
        <small role="status" className="iv-update">
          Restart Rodeo after active sessions finish to enable independent clue runs and adjustable reviewers.
        </small>
      )}
      <div className="iv-workspace">
        <div className="iv-board" data-actions={actionsView}>
          <div className={'iv-context' + (hasMap ? ' has-map' : '')}>
            <span
              className={
                'iv-state ' +
                (request ? 'needs-input ' : '') +
                (actionState && ['approval', 'failed', 'blocked'].includes(actionState.status)
                  ? 'changed '
                  : '') +
                (!answer &&
                (pending
                  ? pending.status === 'failed' || status === 'Investigation paused'
                  : stale || r?.status === 'failed')
                  ? 'changed'
                  : '')
              }
            >
              {signal && (!actionsView || acting) && (
                <WorkMark signal={{ state: signal, label: status }} size={15} />
              )}
              {actionsView && actionState && !earlierTrace
                ? actionState.label
                : actionsView && currentPlan?.workflow
                  ? 'Goal action · ' + (currentPlan.verified ? 'Verified finding' : 'Partial finding')
                  : actionsView && !acting
                    ? currentPlan
                      ? 'Action plan #' + (plans.indexOf(currentPlan) + 1)
                      : 'Plan actions'
                    : status}
            </span>
            {!findingsView && earlierTrace ? (
              <Button size="sm" variant="outline" onClick={latestCanvas}>
                Back to latest
              </Button>
            ) : historical ? (
              <Button size="sm" variant="outline" onClick={() => viewRun()}>
                Back to live workflow
              </Button>
            ) : (
              <span>
                {request
                  ? 'Paused at step ' + pending?.loop?.step
                  : findingsView && !supervising
                    ? 'Last checked · ' + when(latestStep.at)
                    : actionsView
                      ? acting
                        ? lastPlan?.activity.at(-1)?.title
                        : undefined
                      : supervising
                        ? running
                          ? r.activity.at(-1)?.title
                          : latestStep.activity.at(-1)?.title
                        : clueBusy
                          ? latestClue.activity.at(-1)?.title
                          : running
                            ? stale
                              ? 'New inputs apply next run'
                              : r.activity.at(-1)?.title
                            : pending
                              ? pending.loop
                                ? pending.loop.session
                                  ? 'Agent session · ' +
                                    (pending.stage === 'verify'
                                      ? 'Independent review'
                                      : 'Step ' + pending.loop.step)
                                  : 'Automatic · Step ' + pending.loop.step
                                : pending.activity.at(-1)?.title
                              : answer
                                ? 'Effect tracked separately in Goals'
                                : stale
                                  ? 'Run again to use these changes'
                                  : r
                                    ? 'Run #' + (n + 1) + ' · ' + when(r.at)
                                    : 'Select a step to inspect or refine it'}
              </span>
            )}
            {actionOrigin && (
              <button
                className="iv-source"
                title={actionOrigin.title}
                onClick={sourceLink ?? (() => showActions(lastPlan?.id))}
              >
                {actionOrigin.verified ? 'Verified' : 'Partial'} finding · {actionOrigin.title} ↗
              </button>
            )}
            {hasMap && !actionOrigin && (
              <Segments
                label="Canvas view"
                className="iv-canvas-mode"
                value={findingsView ? 'findings' : 'canvas'}
                options={[
                  { value: 'canvas', label: 'Canvas', icon: <GitBranch size={14} /> },
                  { value: 'findings', label: 'Overview', icon: <RodeoMark size={14} /> },
                ]}
                onChange={(value) => {
                  if (value === 'canvas') latestCanvas();
                  else {
                    setFindings(true);
                    show();
                  }
                }}
              />
            )}
          </div>
          {actionsView && (
            <ActionBar
              {...actionProps}
              openWork={select}
              submitting={working}
              review={(number) => openRound(number, 'review')}
            />
          )}
          <div className="iv-flow">
            {findingsView ? (
              <FindingsCanvas
                primary={primary}
                data={data}
                busy={busy}
                submit={submit}
                inspect={(p) => supervisor(p.id, 'check')}
                clues={addEvidence}
                history={() => show('history')}
              />
            ) : (
              <DecisionCanvas
                results={results}
                key={currentPlan?.id ?? trace?.loop?.id ?? trace?.id ?? n}
                data={data}
                run={n + 1}
                selected={trace}
                page={panel === 'investigation' || panel === 'review' || panel === 'decision' ? panel : agent}
                plan={currentPlan}
                taskId={panel === 'actions' ? taskId : undefined}
                highlight={inspected && panel === 'supervisor' ? (selectedPart ?? 'action') : undefined}
                highlightId={inspected?.id}
                sourceId={sourceId}
                followLatest={latestCanvas}
                inspect={({ task, pass: p, kind: part, source, page, round, resultId, problemId }) => {
                  if (part === 'resultPlan' || resultId) {
                    location.hash = '#results/' + id + (resultId ? '/' + resultId : '');
                    return;
                  }
                  if (problemId) return select(problemId);
                  if (task) return showActions(currentPlan?.id, task.id);
                  if (actionOrigin && part === 'outcome') return showActions(currentPlan?.id);
                  if (page) return openRound(round ?? n + 1, page);
                  if (!p) return;
                  if (part === 'outcome' && p.loop?.comparison && rounds[p.loop.comparison - 1]?.decision)
                    return openRound(p.loop.comparison, 'decision');
                  if (
                    part === 'outcome' ||
                    part === 'blocker' ||
                    (part === 'check' && (p.route?.action === 'ask' || !p.loop) && p === pending)
                  ) {
                    supervisor(p === latestStep && currentTrace ? undefined : p.id);
                  } else supervisor(p.id, part, source?.id);
                }}
              />
            )}
          </div>
          {showRequest && (
            <section className="iv-request" aria-label="Your turn">
              <div role="status">
                <h3>
                  <MessageCircleQuestion size={16} /> Your turn · {request.title}
                </h3>
                <p>{request.detail}</p>
              </div>
              <div className="iv-response-actions">
                {request.kind === 'blocked' && (
                  <Button variant="outline" disabled={busy} onClick={addEvidence}>
                    <Plus /> Add evidence
                  </Button>
                )}
                {primary}
              </div>
            </section>
          )}
          {!actionsView && !findingsView && !showRequest && (
            <div className="iv-dock">
              {historical && actionOrigin ? null : historical ? (
                <Button disabled={busy} onClick={() => prepare()}>
                  <GitBranch /> Rerun from #{n + 1}
                </Button>
              ) : trace && !clueBusy ? (
                !earlierTrace && !panel && primary
              ) : supervising ? (
                <Button variant="outline" onClick={() => supervisor()}>
                  <Orbit /> Rodeo activity
                </Button>
              ) : clueBusy ? (
                <Button variant="outline" onClick={() => cluePanel(latestClue.id)}>
                  <Orbit /> Clue activity
                </Button>
              ) : running ? (
                <Button variant="outline" onClick={() => show('activity')}>
                  <Orbit /> View live activity
                </Button>
              ) : (
                <>
                  {independentSteps && !answer && !data.dropReason && (!r || stale || pending) && (
                    <Button onClick={() => supervisor()}>
                      <RodeoMark size={16} /> {pending ? 'View findings' : 'Investigate with Rodeo'}
                    </Button>
                  )}
                  {(!independentSteps || (r?.status === 'failed' && !stale)) && (
                    <Button
                      variant={
                        !independentSteps && (!r || stale || r.status === 'failed') ? 'default' : 'outline'
                      }
                      onClick={() => prepare()}
                    >
                      <Play />
                      {r ? 'Rerun' : independentSteps ? 'Manual run' : 'Run investigation'}
                    </Button>
                  )}
                  {r?.proposalsOnly && !stale && r.status === 'ready' && (
                    <Button onClick={() => prepare('review')}>
                      Run review <ArrowRight />
                    </Button>
                  )}
                  {r?.review && !stale && (
                    <Button onClick={() => show(d ? 'decision' : 'review')}>
                      {d ? 'View decision' : 'View review'}
                      <ArrowRight />
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        {panel && Icon && (
          <InvestigationDrawer label={panelLabel!}>
            <div className="iv-panel-head">
              {currentPage >= 0 ? (
                <>
                  <Picker<Panel>
                    className="iv-step-picker"
                    label={actionOrigin ? 'Action step' : 'Investigation step'}
                    value={panel}
                    options={pageOptions}
                    onChange={show}
                  />
                  {r && (
                    <span className="iv-reader-run">
                      Run #{n + 1}
                      {historical && ' · Snapshot'}
                    </span>
                  )}
                  <div className="iv-step-arrows">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Previous step"
                      title={pageOptions[currentPage - 1]?.label}
                      disabled={currentPage === 0}
                      onClick={() => show(pages[currentPage - 1])}
                    >
                      <ChevronLeft />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Next step"
                      title={pageOptions[currentPage + 1]?.label}
                      disabled={currentPage === pages.length - 1}
                      onClick={() => show(pages[currentPage + 1])}
                    >
                      <ChevronRight />
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Icon size={17} />
                  <h3>{panelLabel}</h3>
                </>
              )}
              <Button variant="ghost" size="icon-sm" aria-label="Close panel" onClick={() => show()}>
                <X />
              </Button>
            </div>
            <div
              className="iv-body problem-panel problem-stack"
              key={pageKey}
              ref={body}
              tabIndex={-1}
              onScroll={({ currentTarget: el }) => {
                const distance = el.scrollHeight - el.clientHeight;
                if (distance > 0) scrollPositions.current.set(pageKey, el.scrollTop / distance);
              }}
            >
              {historical && panel !== 'history' && panel !== 'run' && (
                <div className="problem-line">
                  <small>
                    Run #{n + 1} · {when(r.at)} · Read only
                  </small>
                  <Button variant="outline" size="sm" onClick={() => viewRun()}>
                    Back to live workflow
                  </Button>
                </div>
              )}
              {panel === 'actions' && actionOrigin && !taskId && !busy && deleteAction}
              {panel === 'actions' && (
                <ActionPanel
                  key={pageKey}
                  {...actionProps}
                  plan={planId === 'draft' ? undefined : currentPlan}
                  nodeId={taskId}
                  provider={agentDefaults?.provider ?? 'claude'}
                  inspect={(id) => supervisor(id, 'check')}
                  openWork={select}
                  showRound={(number) => {
                    const round = rounds[number - 1];
                    openRound(number, round?.decision ? 'decision' : round?.review ? 'review' : 'activity');
                  }}
                />
              )}
              {panel === 'planning' && (
                <PlanningOptions
                  data={data}
                  agentDefaults={agentDefaults}
                  busy={busy}
                  submit={submit}
                  focus={passFocus}
                  editFocus={setPassFocus}
                />
              )}
              {panel === 'supervisor' && (
                <SupervisorPanel
                  data={data}
                  passId={passId}
                  sourceId={sourceId}
                  showTools={selectedPart === 'tools'}
                  busy={busy}
                  submit={submit}
                  runtimes={runtimes}
                  agentDefaults={agentDefaults}
                  focus={passFocus}
                  editFocus={setPassFocus}
                  onLatest={() => supervisor()}
                  onHistory={supervisor}
                  viewReview={() => show('review')}
                  addClue={addEvidence}
                  explore={(route) => {
                    const preferred = agentDefaults?.provider ?? 'claude';
                    const available = [preferred, ...investigators.filter((x) => x !== preferred)].filter(
                      installed
                    );
                    configure(undefined);
                    chooseTeam(available.slice(0, route.branches));
                    chooseReviewer(available[route.branches]);
                    editFocus([route.question, route.claim, route.stopIf].join('\n'));
                    stopAtProposals(false);
                    show('run');
                  }}
                />
              )}
              {panel === 'clue' && (
                <ClueWorkbench
                  key={clueId ?? 'draft'}
                  job={clueRuns.find((j) => j.id === clueId)}
                  draft={draft}
                  data={data}
                  busy={busy}
                  runtimes={runtimes}
                  agentDefaults={agentDefaults}
                  checks={checks}
                  submit={submit}
                  edit={(request) => cluePanel(undefined, request)}
                  back={() => show('clues')}
                />
              )}
              {panel === 'history' && (
                <>
                  {!!plans.length && (
                    <details className="iv-history-clues" open>
                      <summary>Action plans · {plans.length}</summary>
                      {[...plans].reverse().map((p, i) => (
                        <button
                          key={p.id}
                          className="iv-run-row"
                          onClick={() => {
                            switchRound();
                            showActions(p.id);
                          }}
                        >
                          <b>
                            Plan #{plans.length - i} · {p.actions.length} actions
                          </b>
                          <span>{new Date(p.at).toLocaleString()}</span>
                        </button>
                      ))}
                    </details>
                  )}
                  {!!historySteps.length && (
                    <details className="iv-history-clues" open={!rounds.length}>
                      <summary>Rodeo steps · {historySteps.length}</summary>
                      {[...historySteps].reverse().map((p, i) => (
                        <button
                          key={p.id}
                          className="iv-run-row"
                          onClick={() => {
                            switchRound();
                            supervisor(p.id);
                          }}
                        >
                          <span className="problem-line">
                            <b>
                              Step {historySteps.length - i} · via {agentNames[p.provider]}
                            </b>
                            <small>
                              {p.recorded?.resolved ? 'Answered' : (p.verification?.verdict ?? p.status)}
                            </small>
                          </span>
                          <span>{p.route?.question || p.focus || p.activity.at(-1)?.title}</span>
                          <small>
                            {when(p.at)} · {p.sources.length} sources{' '}
                            {p.round ? '· After run #' + p.round : ''}
                          </small>
                        </button>
                      ))}
                    </details>
                  )}
                  {!!clueRuns.length && (
                    <details className="iv-history-clues" open={!rounds.length}>
                      <summary>Clue runs · {clueRuns.length}</summary>
                      {[...clueRuns].reverse().map((job) => (
                        <button
                          key={job.id}
                          className="iv-run-row"
                          onClick={() => {
                            switchRound();
                            cluePanel(job.id);
                          }}
                        >
                          <span className="problem-line">
                            <b>
                              {clueLabels[job.mode]} {job.findingId}
                            </b>
                            <small>
                              {job.status === 'running' && (
                                <WorkMark signal={{ state: 'live', label: 'Checking clues' }} size={14} />
                              )}{' '}
                              {job.appliedId ? 'Used · ' + job.appliedId : job.status}
                            </small>
                          </span>
                          <span>{job.result?.text || job.focus || job.activity.at(-1)?.title}</span>
                          <small>
                            {when(job.at)} · {job.provider ? agentNames[job.provider] : 'Report'}
                          </small>
                        </button>
                      ))}
                    </details>
                  )}
                  {!rounds.length && !clueRuns.length && !passes.length && (
                    <p>Each run will appear here with its inputs, outputs and activity.</p>
                  )}
                  {rounds
                    .map((x, i) => (
                      <button
                        key={i}
                        className={'iv-run-row ' + (index === i ? 'selected' : '')}
                        onClick={() => viewRun(i)}
                      >
                        <span className="problem-line">
                          <b>Run #{i + 1}</b>
                          <small>
                            {x.status === 'running' && (
                              <WorkMark signal={{ state: 'live', label: 'Investigating' }} size={14} />
                            )}
                            {x.status === 'ready' && x.decision
                              ? 'Decided'
                              : x.status === 'ready' && x.proposalsOnly
                                ? 'Proposals'
                                : x.status}
                          </small>
                        </span>
                        <span>{x.focus || x.proposals[0]?.strategy.name || teamName(x.team)}</span>
                        <small>
                          {teamName(x.team)}
                          {x.review && ' · Reviewed by ' + agentNames[x.review.reviewer]}
                        </small>
                        <small>
                          {when(x.at)} · {x.evidence.length} clues
                        </small>
                        {x.rerun && (
                          <small>
                            ↳ {steps[x.rerun.step].label} from #{x.rerun.round}
                          </small>
                        )}
                      </button>
                    ))
                    .reverse()}
                </>
              )}
              {panel === 'activity' && r && (
                <>
                  <UpgradeTimeline
                    key={r.at}
                    title={'Run #' + (n + 1)}
                    events={r.activity.map((event) =>
                      r.proposals.length &&
                      event.kind === 'error' &&
                      event.title.startsWith('No proposals were returned.')
                        ? {
                            ...event,
                            title:
                              'No new proposal was returned. Saved proposals are unchanged. Review did not run.',
                          }
                        : event
                    )}
                    startedAt={Date.parse(r.at)}
                    busy={r.status === 'running'}
                  />
                  {r.review && (
                    <Button onClick={() => show('review')}>
                      View review <ArrowRight />
                    </Button>
                  )}
                  {r.status === 'ready' && r.proposalsOnly && (
                    <Button disabled={busy} onClick={() => prepare('review')}>
                      Run review
                    </Button>
                  )}
                  {!actionOrigin && r.status === 'failed' && (
                    <Button disabled={busy} onClick={() => prepare()}>
                      Retry investigation
                    </Button>
                  )}
                </>
              )}
              {panel === 'investigation' && (
                <>
                  {stopped &&
                    showFailure(
                      'Run #' + (n + 1) + ' failed',
                      failures.length
                        ? failures.map(({ event }) => event.detail || event.title).join(' ')
                        : stopped.title
                    )}
                  <h3>{data.title}</h3>
                  {data.title !== data.prompt && <ReadingText text={data.prompt} />}
                  {!actionOrigin && (
                    <div className="problem-tools">
                      {!historical && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            show('clues');
                            toggle(true);
                          }}
                        >
                          <Plus /> Add clue
                        </Button>
                      )}
                      {addButton('investigation')}
                      {!historical && !busy && deleteAction}
                    </div>
                  )}
                  {r && (
                    <>
                      <b>
                        Run #{n + 1} · {teamName(r.team)}
                      </b>
                      {r.rerun && (
                        <Button variant="outline" onClick={() => viewRun(r.rerun!.round - 1)}>
                          <GitBranch /> {steps[r.rerun.step].label} from #{r.rerun.round}
                        </Button>
                      )}
                      {r.focus && <ReadingText text={r.focus} />}
                      <details>
                        <summary>
                          Inputs · {r.evidence.length} clues · {r.directions?.length ?? 0} directions
                        </summary>
                        {findings
                          .filter((f) => r.evidence.includes(f.id) || r.directions?.includes(f.id))
                          .map((f) => (
                            <p key={f.id}>
                              <b>
                                {f.id} · {f.source}
                              </b>
                              <br />
                              {f.text}
                            </p>
                          ))}
                      </details>
                      {!!r.reports?.length && (
                        <details>
                          <summary>Report and source snapshots · {r.reports.length}</summary>
                          {r.reports.map((s) => (
                            <Source source={s} key={s.id} />
                          ))}
                        </details>
                      )}
                      {!!r.memory.length && (
                        <details>
                          <summary>Prior records · {r.memory.length}</summary>
                          {r.memory.map((m, i) => (
                            <p key={i}>{m}</p>
                          ))}
                        </details>
                      )}
                      <Button variant="outline" onClick={() => show('activity')}>
                        <Activity /> Activity
                      </Button>
                    </>
                  )}
                  {!actionOrigin && (
                    <Button disabled={busy} onClick={() => prepare()}>
                      <Play />
                      {r ? 'Rerun from #' + (n + 1) : 'Configure run'}
                    </Button>
                  )}
                </>
              )}
              {agent && (
                <>
                  {!actionOrigin && (
                    <div className="problem-tools iv-actions">
                      {addButton(agent)}
                      {addClue}
                      {r && teamMembers(r.team).includes(agent) && rerunButton(agent)}
                      {!historical && independentSteps && (
                        <Button
                          disabled={busy || !installed(agent)}
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (r && !reuseIssue(data, r, agent)) prepare(agent);
                            else {
                              prepare();
                              chooseTeam([agent]);
                            }
                            stopAtProposals(true);
                          }}
                        >
                          <Play />
                          Run {agentNames[agent]} only
                        </Button>
                      )}
                    </div>
                  )}
                  {proposal ? (
                    <>
                      {proposal.reusedFrom && <small>Reused from run #{proposal.reusedFrom}</small>}
                      <Proposal
                        option={proposal.strategy}
                        reports={r?.reports}
                        author={agentNames[agent]}
                        letter={proposalKeys[proposalIndex]}
                        evidence={findings}
                      />
                      {review && (
                        <Button variant="outline" onClick={() => show('review')}>
                          Inspect review <ArrowRight />
                        </Button>
                      )}
                    </>
                  ) : agentFailure ? (
                    showFailure(
                      agentNames[agent] + ' failed',
                      agentFailure.detail || agentFailure.title,
                      'Run #' +
                        (n + 1) +
                        (r.proposals.length
                          ? ' · ' +
                            r.proposals.map((p) => agentNames[p.author]).join(' and ') +
                            ' proposals preserved.'
                          : '') +
                        (r.status === 'failed' && !reviewing && !r.proposalsOnly
                          ? ' Review did not run.'
                          : '')
                    )
                  ) : stopped && teamMembers(r.team).includes(agent) ? (
                    showFailure('Run stopped before a proposal was available', stopped.title)
                  ) : (
                    <p>
                      {r && teamMembers(r.team).includes(agent)
                        ? r.status === 'running'
                          ? 'Waiting for a proposal.'
                          : 'No proposal was saved for this agent in this run.'
                        : agent === 'claude'
                          ? 'Looks for obstacles that keep people from experiencing the product’s value.'
                          : agent === 'agy'
                            ? 'Looks for overlooked audiences and ways to test different explanations.'
                            : 'Challenges assumptions and explores what would bring people back.'}
                    </p>
                  )}
                  {directions
                    .filter((f) => f.target === agent)
                    .map((f) => (
                      <p key={f.id}>Direction · {f.text}</p>
                    ))}
                </>
              )}
              {panel === 'review' && (
                <>
                  {!actionOrigin && (
                    <div className="problem-tools iv-actions">
                      {addButton('review')}
                      {addClue}
                      {!!r?.proposals.length &&
                        (review ? (
                          rerunButton('review')
                        ) : (
                          <Button disabled={busy} onClick={() => prepare('review')}>
                            Run review
                          </Button>
                        ))}
                    </div>
                  )}
                  {failures.map(({ id, event }) => (
                    <div key={id}>
                      {showFailure(
                        agentNames[id] + ' failed',
                        event.detail || event.title,
                        review
                          ? 'This review used the remaining proposals.'
                          : stopped && !reviewing
                            ? 'Review did not run.'
                            : undefined
                      )}
                    </div>
                  ))}
                  {!review &&
                    stopped &&
                    (reviewing || !failures.length) &&
                    showFailure(reviewing ? 'Review failed' : 'Review did not run', stopped.title)}
                  {!review && !stopped && (
                    <p>
                      Review challenges the proposals and can recommend one, combine them or ask for more
                      evidence.
                    </p>
                  )}
                  {review && (
                    <>
                      <section className="problem-panel iv-review">
                        <div className="problem-line">
                          <span className="iv-label">{agentNames[review.reviewer]} · Review</span>
                          <small>{rec ? 'Recommended' : 'Open question'}</small>
                        </div>
                        <h2>{rec?.name ?? 'Gather more evidence'}</h2>
                        {!d && reviewedByAuthor(r) && (
                          <div className="iv-challenge">
                            <strong>Author review · Your decision needed</strong>
                            <p>
                              {agentNames[review.reviewer]} also wrote a proposal. Rodeo requires an
                              independent review to build automatically.
                            </p>
                          </div>
                        )}
                        <ReadingText text={review.rationale} />
                        <div className="iv-challenge">
                          <strong>Strongest objection</strong>
                          <ReadingText text={review.objection} />
                        </div>
                        <strong>Still unknown</strong>
                        <ReadingText text={review.unknown} />
                        <strong>{n ? 'What changed' : 'Starting assumption'}</strong>
                        <ReadingText text={review.changed} />
                        <strong>Next move</strong>
                        <ReadingText text={review.nextStep} />
                        {!historical && independentSteps && !stale && (
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              setPassFocus(review.nextStep);
                              supervisor();
                            }}
                          >
                            <RodeoMark size={16} /> Follow up with Rodeo
                          </Button>
                        )}
                      </section>

                      {review.synthesis && (
                        <Proposal
                          option={review.synthesis}
                          reports={r?.reports}
                          author="Review"
                          letter="Combined"
                          evidence={findings}
                        />
                      )}
                      <Button onClick={() => show('decision')}>
                        {d ? 'View decision' : 'Decision'} <ArrowRight />
                      </Button>
                    </>
                  )}
                </>
              )}
              {panel === 'decision' && (
                <>
                  {r?.pendingChecks && !historical && !stale && (
                    <section className="problem-panel iv-decision">
                      <h3>Evidence checks pending</h3>
                      <p>Rodeo will reconsider this recommendation after checking its assumptions.</p>
                      <Button onClick={() => showActions(lastPlan?.id)}>
                        View actions <ArrowRight />
                      </Button>
                    </section>
                  )}
                  {!d && (!review || historical || stale) && (
                    <p>
                      {historical
                        ? 'No decision was recorded for this run.'
                        : stale
                          ? 'Inputs changed. Run again before deciding.'
                          : 'After review, choose an approach, wait for evidence or reject the proposals.'}
                    </p>
                  )}
                  {d ? (
                    <section className="problem-panel iv-decision">
                      <span className="iv-label">
                        {d.automatic ? 'Workflow decision' : 'Your decision'} · Run {n + 1}
                      </span>
                      <h3>{selected?.name ?? labels[d.choice]}</h3>
                      <ReadingText text={d.reason} />
                      <small>{when(d.at)}</small>
                      {d.draft ? (
                        <>
                          <strong>{d.draft.acceptedAt ? 'Accepted draft' : 'Draft for review'}</strong>
                          <ReadingText text={d.draft.text} />
                          {!historical && lastPlan && (
                            <Button
                              onClick={() =>
                                showActions(
                                  lastPlan.id,
                                  lastPlan.actions.find((s) => s.kind === 'evaluate')?.id
                                )
                              }
                            >
                              Review draft
                            </Button>
                          )}
                        </>
                      ) : d.planId ? (
                        <Button variant="outline" onClick={() => select(d.planId)}>
                          Open work plan <ArrowRight />
                        </Button>
                      ) : (
                        selected &&
                        !stale &&
                        !historical && (
                          <>
                            <Button disabled={busy} onClick={() => submit({ action: 'handoff', revision })}>
                              Create work plan <ArrowRight />
                            </Button>
                            <small>Review the plan before starting any work.</small>
                          </>
                        )
                      )}
                    </section>
                  ) : (
                    review &&
                    !r?.pendingChecks &&
                    !historical &&
                    !stale && (
                      <section className="problem-panel iv-decision">
                        <h3>Choose a direction</h3>
                        <Picker label="Decision" options={options} value={decision} onChange={choose} />
                        <textarea
                          rows={3}
                          maxLength={3000}
                          aria-label="Decision rationale"
                          value={reason}
                          onChange={(e) => explain(e.target.value)}
                          placeholder="Why this direction? What would change your mind?"
                        />
                        <Button
                          disabled={busy || !reason.trim()}
                          onClick={() => submit({ action: 'decide', revision, choice: decision, reason })}
                        >
                          Record decision
                        </Button>
                        <small>No work starts. Later rounds can revisit this choice.</small>
                      </section>
                    )
                  )}
                </>
              )}
              {(panel === 'clues' || panel === 'directions') && (
                <section className="iv-evidence">
                  {!historical && (
                    <>
                      <div className="problem-line">
                        <small>
                          {running
                            ? 'For the next run'
                            : (isDirection ? directions : notes).length + ' active'}
                        </small>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={working}
                          onClick={() => toggle(!adding)}
                        >
                          {adding ? <X /> : <Plus />}
                          {adding ? 'Cancel' : isDirection ? 'Add direction' : 'Add clue'}
                        </Button>
                      </div>
                      {independentSteps && !isDirection && !adding && (
                        <div className="iv-clue-actions">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => cluePanel(undefined, { mode: 'generate', focus: '' })}
                          >
                            <Play />
                            Generate clue
                          </Button>
                          {!!notes.length && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => cluePanel(undefined, { mode: 'evaluate', focus: '' })}
                            >
                              Evaluate all
                            </Button>
                          )}
                          {latestClue && (
                            <Button size="sm" variant="ghost" onClick={() => cluePanel(latestClue.id)}>
                              Latest result
                            </Button>
                          )}
                        </div>
                      )}
                      {adding && isDirection && (
                        <div className="iv-entry">
                          <Picker
                            label="Apply direction to"
                            value={target}
                            onChange={aim}
                            options={targets.filter(
                              (t) => t.value === 'investigation' || t.value === 'review' || installed(t.value)
                            )}
                          />
                          <textarea
                            autoFocus
                            rows={4}
                            aria-label="New direction"
                            maxLength={3000}
                            value={direction}
                            onChange={(e) => setDirection(e.target.value)}
                            placeholder="What should this step explore or challenge?"
                          />
                          <Button
                            disabled={working || !direction.trim()}
                            onClick={() => submit({ action: 'direction', revision, target, text: direction })}
                          >
                            Save direction
                          </Button>
                        </div>
                      )}
                      {adding && !isDirection && (
                        <div className="iv-entry">
                          <Picker
                            label="Type of clue"
                            options={(['observation', 'constraint', 'question'] as const).map((value) => ({
                              value,
                              label: kinds[value],
                            }))}
                            value={kind}
                            onChange={setKind}
                          />
                          <textarea
                            autoFocus
                            rows={3}
                            maxLength={3000}
                            value={text}
                            aria-label="New clue"
                            onChange={(e) => write(e.target.value)}
                            placeholder="What did you learn, or what must stay true?"
                          />
                          <input
                            aria-label="Source"
                            maxLength={240}
                            value={source}
                            onChange={(e) => cite(e.target.value)}
                            placeholder="Source or date (optional)"
                          />
                          <Button
                            disabled={working || !text.trim()}
                            onClick={() =>
                              submit({
                                action: 'add',
                                revision,
                                kind,
                                source: source.trim() || 'Owner note',
                                text,
                              })
                            }
                          >
                            Add to investigation
                          </Button>
                        </div>
                      )}
                      {!isDirection && selectedReport && (
                        <details>
                          <summary>
                            <Link2 />
                            Attach saved check
                          </summary>
                          <div className="iv-entry">
                            <Picker
                              label="Report"
                              options={reports}
                              value={!isDirection && selectedReport.value}
                              onChange={selectReport}
                            />
                            <Button
                              variant="outline"
                              disabled={working}
                              onClick={() =>
                                submit({ action: 'report', revision, entryId: selectedReport.value })
                              }
                            >
                              Attach report totals
                            </Button>
                          </div>
                        </details>
                      )}
                    </>
                  )}
                  {!(isDirection ? directions : notes).length && !adding && (
                    <p>
                      {historical
                        ? 'No inputs here for this run.'
                        : isDirection
                          ? 'Give the team or a single step an angle to explore. Directions stay active until retired.'
                          : 'Add an observation, constraint, question or saved report.'}
                    </p>
                  )}
                  {[...(isDirection ? directions : notes)].reverse().map((f) => (
                    <div className="iv-note" key={f.id}>
                      <div className="problem-line">
                        <small>
                          {f.id} ·{' '}
                          {f.target ? targets.find((t) => t.value === f.target)?.label : kinds[f.kind]}
                        </small>
                        {!historical &&
                          (removing === f.id ? (
                            <div className="problem-tools">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={working}
                                onClick={() => submit({ action: 'retire', revision, id: f.id })}
                              >
                                Retire {isDirection ? 'direction' : 'clue'}
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => remove(undefined)}>
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              variant="ghost"
                              aria-label={'Retire ' + f.id}
                              size="icon-xs"
                              disabled={working}
                              onClick={() => remove(f.id)}
                            >
                              <X />
                            </Button>
                          ))}
                      </div>
                      <ReadingText text={f.text} />
                      <small>
                        {!f.target && f.source + ' · '}
                        {when(f.at)}
                        {f.replaces && ' · replaces ' + f.replaces}
                      </small>
                      {independentSteps && !historical && !isDirection && (
                        <div className="iv-clue-actions">
                          {f.seriesId && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                cluePanel(undefined, { mode: 'refresh', findingId: f.id, focus: '' })
                              }
                            >
                              <RotateCcw /> Refresh report
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              cluePanel(undefined, { mode: 'evaluate', findingId: f.id, focus: '' })
                            }
                          >
                            Re-evaluate
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              cluePanel(undefined, { mode: 'generate', findingId: f.id, focus: '' })
                            }
                          >
                            Regenerate
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                  {!historical && !!retired.length && (
                    <details>
                      <summary>Retired · {retired.length}</summary>
                      {retired.map((f) => (
                        <p key={f.id}>
                          {f.id} · {f.source} · {f.text}
                        </p>
                      ))}
                    </details>
                  )}
                </section>
              )}
              {panel === 'run' && (
                <>
                  {base && rerun && (
                    <p>
                      <b>From run #{rerun.round}</b> ·{' '}
                      {partial
                        ? rerun.step === 'review'
                          ? 'Review the saved proposals again.'
                          : 'Regenerate ' +
                            steps[rerun.step].label +
                            (proposalsOnly ? ' only.' : ' and review.') +
                            ' Other proposals stay as they were.'
                        : 'Reconsider earlier drafts.'}
                    </p>
                  )}
                  {independentSteps ? (
                    <InvestigationTeam
                      runtimes={runtimes}
                      agentDefaults={agentDefaults}
                      team={team}
                      reviewer={reviewer}
                      chooseReviewer={chooseReviewer}
                      chooseTeam={chooseTeam}
                      partial={!!partial}
                      proposalsOnly={proposalsOnly}
                      toggleReview={rerun?.step === 'review' ? undefined : stopAtProposals}
                    />
                  ) : (
                    !partial && (
                      <Picker<Investigator | 'pair'>
                        label="Agents"
                        value={team.length === 2 ? 'pair' : team[0]}
                        options={[
                          { value: 'pair', label: 'Claude + Codex' },
                          { value: 'claude', label: 'Claude' },
                          { value: 'codex', label: 'Codex' },
                        ]}
                        onChange={(v) => chooseTeam(teamMembers(v))}
                      />
                    )
                  )}
                  {missing && (
                    <p role="alert">
                      {agentNames[missing]} is unavailable. Configure a full run with other agents.
                    </p>
                  )}
                  {!proposalsOnly && missingReviewer && <p role="alert">Choose an available reviewer.</p>}
                  <textarea
                    rows={4}
                    aria-label="Round focus"
                    maxLength={3000}
                    value={focus}
                    onChange={(e) => editFocus(e.target.value)}
                    placeholder="Anything to focus on for this run? (optional)"
                  />
                  <details>
                    <summary>
                      Current inputs · {findings.filter((f) => !f.retiredAt && f.kind !== 'direction').length}{' '}
                      clues
                    </summary>
                    {findings
                      .filter((f) => !f.retiredAt)
                      .map((f) => (
                        <p key={f.id}>
                          <b>{f.source}</b>
                          <br />
                          {f.text}
                        </p>
                      ))}
                  </details>
                  <small>Uses current inputs, project context and prior decisions. Every run is saved.</small>
                  {findings.some(
                    (f) =>
                      !f.retiredAt &&
                      f.target &&
                      f.target !== 'review' &&
                      f.target !== 'investigation' &&
                      !team.includes(f.target)
                  ) && <small>Directions for unselected agents are skipped.</small>}
                  {last?.decision?.planId && <small>Starting a run supersedes the current work plan.</small>}
                  {issue && (
                    <>
                      <p role="alert">{issue}</p>
                      <Button variant="outline" onClick={() => prepare()}>
                        Configure full run
                      </Button>
                    </>
                  )}
                  <Button
                    disabled={
                      busy || !!issue || !!missing || (!proposalsOnly && !!missingReviewer) || !team.length
                    }
                    onClick={() =>
                      submit({
                        action: 'investigate',
                        revision,
                        team: independentSteps ? team : team.length === 2 ? 'pair' : team[0],
                        reviewer: independentSteps && !proposalsOnly ? reviewer : undefined,
                        proposalsOnly: independentSteps ? proposalsOnly : undefined,
                        focus,
                        rerun,
                      })
                    }
                  >
                    <Play /> Start run #{rounds.length + 1}
                  </Button>
                </>
              )}
            </div>
          </InvestigationDrawer>
        )}
      </div>
    </div>
  );
}
