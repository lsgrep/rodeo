import type { GoalWorkflow } from '@rodeo/protocol';

export const starts = {
  existing: 'Existing problems first',
  fresh: 'New questions first',
  off: 'Existing problems only',
};

export function startingPoint(flow: GoalWorkflow) {
  return flow.discover ? (flow.entry ?? 'existing') : 'off';
}

export function stoppingPoint(flow: GoalWorkflow) {
  if (flow.verified !== 'design' && flow.partial !== 'design') return 'findings';
  return flow.reviewed === 'prototype' ? 'prepare' : 'recommend';
}

export function deliverable(flow: GoalWorkflow) {
  return flow.scope === 'materials'
    ? 'Draft'
    : flow.scope === 'software'
      ? 'Prototype'
      : 'Draft or prototype';
}

export function setStoppingPoint(flow: GoalWorkflow, stop: ReturnType<typeof stoppingPoint>): GoalWorkflow {
  if (stop === 'findings') {
    return {
      ...flow,
      verified: flow.verified === 'design' ? 'recheck' : flow.verified,
      partial: flow.partial === 'design' ? 'recheck' : flow.partial,
      reviewed: 'approval',
    };
  }
  const next: GoalWorkflow = { ...flow, reviewed: stop === 'prepare' ? 'prototype' : 'approval' };
  if (stoppingPoint(flow) === 'findings') {
    if (flow.verified !== 'pause' || flow.partial === 'pause') next.verified = 'design';
    if (flow.partial !== 'pause') next.partial = 'design';
  }
  return next;
}

export function workflowSummary(flow: GoalWorkflow) {
  const start = {
    existing: 'Check existing problems first.',
    fresh: 'Look for new questions first.',
    off: 'Check existing problems only.',
  }[startingPoint(flow)];
  const end = {
    findings: 'Stop at findings.',
    recommend: 'Pause for your choice after review.',
    prepare: 'Prepare a ' + deliverable(flow).toLowerCase() + ' for your approval.',
  }[stoppingPoint(flow)];
  return start + ' ' + end;
}

export function phaseSummaries(flow: GoalWorkflow) {
  const stop = stoppingPoint(flow);
  const scope = {
    open: 'options, including non-code ideas',
    software: 'software changes',
    materials: 'non-code options',
  }[flow.scope ?? 'open'];
  const trigger =
    flow.verified === flow.partial
      ? ''
      : flow.verified === 'design'
        ? ' for verified answers only'
        : ' for partial findings only';
  return {
    Problems:
      'Investigate questions and reuse evidence for ' +
      flow.reuseHours +
      (flow.reuseHours === 1 ? ' hour.' : ' hours.'),
    Actions:
      stop === 'findings'
        ? 'Keep findings without creating actions.'
        : 'Compare ' + (flow.alternatives ?? 3) + ' ' + scope + trigger + '.',
    Review:
      stop === 'findings'
        ? 'Skipped when stopping at findings.'
        : stop === 'recommend'
          ? 'An independent reviewer recommends an option. You choose.'
          : 'Review options, then prepare a ' + deliverable(flow).toLowerCase() + '.',
    Results:
      flow.afterResult === 'pause'
        ? 'Wait for your review when new results arrive.'
        : 'Recheck the original problem when new results arrive.',
  };
}
