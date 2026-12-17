import { needLabels } from './decisionFlow';
import {
  actionBasis,
  actionBusy,
  pendingPass,
  sessionPartial,
  planIsCurrent,
  type WorkRecord,
  agentNames,
  type InvestigationRound,
  type Investigator,
} from '@rodeo/protocol';

// Older runs recorded a provider warning without a key. Intermediate validation
// warnings may be followed by a successful retry and aren't terminal failures.
export function proposalFailure(round: InvestigationRound, agent: Investigator) {
  if (round.proposals.some((p) => p.author === agent)) return;
  return round.activity.findLast(
    (event) =>
      event.provider === agent &&
      (event.key === 'proposal-failure/' + agent ||
        (event.kind === 'warning' && event.title === agentNames[agent] + ' could not finish'))
  );
}

// Both views point to the same next step. Requests for a decision take
// precedence over drafting work from an earlier partial result.
export function investigationNext(item: WorkRecord) {
  if (item.dropReason) return;
  const pass = pendingPass(item);
  const plan = item.actionPlans?.at(-1);
  if (plan && (actionBusy(plan) || planIsCurrent(item, plan)))
    return { action: 'actions', label: 'View actions' } as const;
  if (item.passes?.at(-1)?.status === 'running')
    return { action: 'details', label: 'Live activity' } as const;
  if (item.rounds.at(-1)?.status === 'running' || item.clueRuns?.at(-1)?.status === 'running') return;
  if (pass?.loop?.outcome === 'input') {
    return {
      action: 'respond',
      kind: 'input',
      label: 'Reply to Rodeo',
      title: 'Rodeo has a question',
      detail: pass.route?.argument || pass.loop.reason || 'Answer the question to continue.',
    } as const;
  }
  if (sessionPartial(pass)) return { action: 'details', label: 'Review findings' } as const;
  if (pass?.loop?.outcome === 'blocked') {
    const assessment = pass.verification?.assessment;
    return {
      action: 'respond',
      kind: 'blocked',
      label: 'Give direction',
      title: (assessment && needLabels[assessment.needs]) || 'Rodeo needs a new lead',
      detail:
        assessment?.next ||
        (pass.route?.action === 'blocked' && pass.route.argument) ||
        pass.loop.reason ||
        pass.verification?.next ||
        'Add evidence or tell Rodeo what to try next.',
    } as const;
  }
  if (pass?.loop?.outcome === 'answer') return { action: 'details', label: 'Review answer' } as const;
  // A comparison appends a round after the planning step was created.
  const latest = item.passes?.at(-1);
  const round = item.rounds.at(-1);
  if (
    latest?.loop?.outcome === 'review' &&
    latest.loop.comparison === item.rounds.length &&
    round?.review &&
    round.basis === item.basis
  ) {
    return round.decision
      ? ({ action: 'decision', label: 'View decision' } as const)
      : ({ action: 'review', label: 'View review' } as const);
  }
  if (pass && !pass.loop && pass.status === 'ready')
    return { action: 'details', label: 'Review step' } as const;
  if (actionBasis(item)) return { action: 'draft', label: 'Plan next steps' } as const;
  return { action: 'planning', label: 'Continue investigation' } as const;
}
