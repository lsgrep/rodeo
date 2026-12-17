import {
  deliveryKinds,
  materialLabels,
  goalWorkflows,
  type ActionKind,
  type GoalActionState,
  type GoalActionSummary,
  type GoalCheck,
  type GoalResult,
  type WorkSummary,
} from '@rodeo/protocol';

export type GoalStage = 'Problems' | 'Actions' | 'Results';
type Tone = 'running' | 'attention' | 'done' | 'partial' | 'waiting';
export type Phase = { name: string; tone?: Tone };

const labels: Record<ActionKind, string> = {
  check: 'Check',
  acquire: 'Evidence',
  investigate: 'Investigate',
  comparison: 'Compare',
  design: 'Propose',
  implement: 'Build',
  evaluate: 'Evaluate',
  release: 'Release',
  observe: 'Observe',
};

// The tabs show a compact reading of the current path. Keep repeated checks,
// dependencies and individual proposals on the action canvas.
function actionPhases(state?: GoalActionState, live?: string): Phase[] {
  const phases: Phase[] = [];
  const steps = state?.steps?.length
    ? state.steps
    : deliveryKinds.map((kind) => ({ kind, status: 'waiting' as const, inconclusive: false }));
  const current = live === 'prototype' ? 'implement' : live === 'evaluate' ? 'evaluate' : state?.phase;
  const pending = state?.status === 'approval';
  const running = state?.status === 'running' || live === 'prototype' || live === 'evaluate';
  if (current === 'planning') phases.push({ name: 'Plan', tone: running ? 'running' : 'attention' });
  for (const kind of new Set(steps.map((s) => s.kind))) {
    const batch = steps.filter((s) => s.kind === kind);
    const done = batch.every((s) => s.status === 'done');
    const tone =
      current === kind
        ? running
          ? 'running'
          : state?.status === 'ready'
            ? 'waiting'
            : 'attention'
        : done
          ? batch.some((s) => s.inconclusive)
            ? 'partial'
            : 'done'
          : undefined;
    if (kind === 'evaluate' && ((state?.evaluation === 'ready' && !running) || done)) {
      phases.push({ name: 'Evaluate', tone: 'done' }, { name: 'Accept', tone: done ? 'done' : tone });
    } else if (kind === 'design') {
      const deciding = current === kind && (pending || state?.reviewing);
      phases.push(
        { name: labels[kind], tone: deciding ? 'done' : tone },
        { name: 'Review', tone: deciding ? tone : done ? 'done' : undefined }
      );
    } else phases.push({ name: state?.materials ? materialLabels[kind] : labels[kind], tone });
  }
  return phases;
}

export function goalStages(
  check: GoalCheck | undefined,
  problems: WorkSummary[],
  actions: GoalActionSummary[],
  results: GoalResult[]
) {
  const cycle = check?.cycles?.[0];
  const live = check?.running ? cycle?.events.at(-1) : undefined;
  const workflow = (check?.running && cycle?.workflow) || check?.workflow || goalWorkflows.Solutions;
  const recent = cycle?.events.findLast((e) => e.actionId || e.problemId);
  const action =
    actions.find((a) => a.id === live?.actionId) ??
    actions.find((a) => a.actionState.status === 'running') ??
    actions.find((a) => a.actionState.status === 'approval') ??
    actions.find((a) => a.id === recent?.actionId) ??
    actions[0];
  const state = action?.actionState;
  const problem =
    problems.find((p) => p.id === check?.currentId) ??
    problems.find((p) => p.investigation === 'Supervising' || p.investigation === 'Investigating') ??
    problems.find((p) => p.id === recent?.problemId) ??
    problems.find((p) => p.id === action?.actionOrigin.problemId) ??
    problems.find((p) => !p.dropReason);
  const discovering = live?.stage === 'discover';
  const investigating =
    (live?.stage === 'investigate' && !live.actionId) ||
    problem?.investigation === 'Supervising' ||
    problem?.investigation === 'Investigating';
  const finding = problem?.investigation;
  const reading = actions.some((a) => a.actionState.observation?.release);
  const reviewResult =
    recent?.resultId && recent.stage === 'pause' && results.some((r) => r.id === recent.resultId);
  let follow: GoalStage;
  if (check?.running) follow = live?.resultId ? 'Results' : live?.actionId ? 'Actions' : 'Problems';
  else if (reviewResult) follow = 'Results';
  else if (state?.status === 'running' || state?.status === 'approval') follow = 'Actions';
  else if (investigating || (cycle?.problemId && cycle.problemId === problem?.id)) follow = 'Problems';
  else if (state && state.status !== 'done') follow = 'Actions';
  else if (results.length || reading) follow = 'Results';
  else follow = 'Problems';

  const lead: Phase[] = [];
  if ((workflow.discover && !(check?.running && cycle?.problemId)) || discovering)
    lead.push({
      name: 'Discover',
      tone: discovering ? 'running' : problem?.suggestionId ? 'done' : undefined,
    });
  lead.push({
    name: 'Investigate',
    tone: investigating
      ? 'running'
      : finding === 'Input needed' || finding === 'Retry'
        ? 'attention'
        : finding === 'Paused'
          ? 'partial'
          : problem?.lastCheck
            ? 'done'
            : undefined,
  });
  lead.push({
    name: 'Findings',
    tone:
      finding === 'Answered'
        ? 'done'
        : finding === 'Partial answer'
          ? 'partial'
          : finding === 'Answer ready'
            ? 'attention'
            : undefined,
  });
  const outcomes: Phase[] = [
    { name: 'Measure', tone: results.length ? 'done' : reading ? 'waiting' : undefined },
    {
      name: 'Assess',
      tone: results.length ? (results[0].verdict === 'Inconclusive' ? 'partial' : 'done') : undefined,
    },
    {
      name: workflow.afterResult === 'pause' ? 'Review' : 'Recheck',
      tone: reviewResult ? 'attention' : live?.stage === 'result' ? 'running' : undefined,
    },
  ];
  const phases: Record<GoalStage, Phase[]> = {
    Problems: lead,
    Actions: actionPhases(state, live?.actionId === action?.id ? live?.stage : undefined),
    Results: outcomes,
  };
  return { follow, phases, action, problem, discovering, investigating };
}
