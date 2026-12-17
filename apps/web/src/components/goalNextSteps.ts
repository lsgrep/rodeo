import type { GoalActionSummary, GoalCycle, GoalResult, WorkSummary } from '@rodeo/protocol';

export type NextStep = {
  id: string;
  subject: string;
  title: string;
  instruction: string;
  followUp?: string;
  button: string;
  destination: string;
  kind: 'draft' | 'release' | 'review' | 'issue' | 'input' | 'result';
};

function actionStep(action: GoalActionSummary): NextStep | undefined {
  const { id, title, actionState: state } = action;
  const { phase, status, materials, observation } = state;
  if (status === 'running' || status === 'waiting') return;
  const step = (
    kind: NextStep['kind'],
    heading: string,
    instruction: string,
    button: string,
    destination = id + '/next'
  ): NextStep => ({
    id,
    subject: title,
    title: heading,
    instruction,
    button,
    destination,
    kind,
    followUp: phase === 'release' && status === 'approval' ? observation?.title : undefined,
  });

  if (status === 'failed' || status === 'blocked')
    return step(
      'issue',
      'Resolve the blocker',
      state.label,
      'Inspect action',
      phase === 'planning' ? id : undefined
    );
  if (status === 'ready') return step('review', 'Continue the action', state.label, 'View next step');
  if (status !== 'approval') return;

  // Delivery can have several historical work plans. Never send the owner to an
  // arbitrary revision when the current one cannot be resolved unambiguously.
  const plans = action.plans.filter(
    (p) => action.actionPlanId && !p.dropReason && p.origin?.actionPlanId === action.actionPlanId
  );
  const work = plans.length === 1 ? plans[0].id : undefined;
  switch (phase) {
    case 'release':
      return materials
        ? step(
            'draft',
            'Post or send the draft',
            'Share only the public copy. Record the link, date and audience after posting.',
            'Open draft'
          )
        : step(
            'release',
            'Release the accepted changes',
            'Deploy the reviewed version, then record the deployment or commit, date and rollout scope.',
            'Record release'
          );
    case 'evaluate':
      if (materials)
        return step(
          'draft',
          'Review the draft',
          'Check the copy and accept it before sharing. Acceptance keeps the draft private.',
          'Review draft'
        );
      if (state.evaluation === 'incomplete')
        return step(
          'issue',
          'Resolve outstanding checks',
          'Review the missing evidence. Recheck the work or request a revision before release.',
          'Review checks',
          work
        );
      return step(
        'review',
        'Review the implementation',
        'Check the changes and test results. Accept the version or request a revision.',
        'Review changes',
        work
      );
    case 'implement':
      return step(
        'review',
        'Start the build',
        'Check the selected approach and start work in an isolated worktree.',
        'Open work plan',
        work
      );
    case 'design':
      return step(
        'review',
        'Choose an approach',
        'Compare the proposals and decide which one to take forward.',
        'Review proposals'
      );
    case 'acquire':
      return step(
        'input',
        'Supply missing evidence',
        'Add the source and reading so Rodeo can check the next step.',
        'Add evidence'
      );
    case 'observe':
      return step(
        'result',
        'Record the outcome',
        'Add the observed result and its source.',
        'Add observation'
      );
    default:
      return step('review', state.label, 'Review this step to continue.', 'Open step');
  }
}

const problemPrompts: Partial<Record<NonNullable<WorkSummary['investigation']>, string>> = {
  'Input needed': 'Give Rodeo direction',
  'Answer ready': 'Review the answer',
  'Next step': 'Review the next step',
  Retry: 'Review the failed check',
  Review: 'Review the proposals',
  Proposals: 'Review the proposals',
};

// A run owns its references. What still needs doing comes from live state, so
// accepting a draft, deploying, or logging the result moves the same item on.
export function goalNextSteps(
  cycle: GoalCycle | undefined,
  problems: WorkSummary[],
  actions: GoalActionSummary[],
  results: GoalResult[]
) {
  const refs = [...(cycle?.events ?? []), ...(cycle?.decisions ?? [])];
  const actionIds = new Set(refs.map((e) => e.actionId).filter(Boolean));
  const problemIds = new Set([cycle?.problemId, ...refs.map((e) => e.problemId)].filter(Boolean));
  const steps: NextStep[] = [];
  const other: NextStep[] = [];
  const outcomes: { action: GoalActionSummary; result?: GoalResult }[] = [];
  const reviews = new Set(cycle?.events.filter((e) => e.stage === 'pause').map((e) => e.resultId));
  const replaced = new Set(cycle?.decisions?.filter(d => d.move === 'replace').map(d => d.actionId));
  const pendingReviews = results.filter((result) => {
    if (!reviews.has(result.id)) return false;
    const source = problems.find((p) => p.id === result.origin.problemId);
    return !source?.dropReason && (!source?.lastCheck || source.lastCheck.at < result.at);
  });
  function add(item: NextStep, here: boolean) {
    (here || !cycle ? steps : other).push(item);
  }
  for (const row of actions) {
    if (row.dropReason) continue;
    const here = actionIds.has(row.id);
    const { phase, status, observation } = row.actionState;
    if (status === 'done' && phase === 'complete') {
      const result =
        observation &&
        results.find((r) => r.actionId === row.id && r.observation.planId === observation.planId);
      if (observation?.release && !result && !observation.release.tracking) {
        add(
          {
            id: row.id,
            subject: row.title,
            title: 'Measure the outcome',
            instruction: observation.title,
            kind: 'result',
            button: 'Record result',
            destination: '#results/' + row.id + '/new',
          },
          here
        );
      } else if (here && !(result && pendingReviews.includes(result))) {
        outcomes.push({ action: row, result });
      }
      continue;
    }
    // The user can still open a superseded experiment in Actions. Never
    // hide a later acceptance, launch or result on that same action.
    if (replaced.has(row.id) && (status === 'failed' || row.actionState.evaluation === 'incomplete')) continue;
    const task = actionStep(row);
    if (task) add(task, here);
  }
  for (const p of problems) {
    if (p.dropReason) continue;
    const state = p.investigation;
    const prompt = state && problemPrompts[state];
    if (prompt)
      add(
        {
          id: p.id,
          subject: p.title,
          title: prompt,
          instruction: p.lastCheck?.summary ?? '',
          kind: state === 'Retry' ? 'issue' : 'input',
          button: 'Open problem',
          destination: p.id,
        },
        problemIds.has(p.id)
      );
  }
  for (const result of pendingReviews) {
    if (steps.some((s) => s.id === result.actionId)) continue;
    add(
      {
        id: result.id,
        subject: result.actionTitle,
        title: 'Review the result',
        instruction: result.conclusion,
        kind: 'result',
        button: 'View result',
        destination: '#results/' + result.actionId + '/' + result.id,
      },
      true
    );
  }
  return { steps, other, outcomes };
}
