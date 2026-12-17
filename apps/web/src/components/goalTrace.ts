import type {
  Finding,
  GoalCycle,
  GoalDecisionStep,
  GoalMoveKind,
  GoalMoveOutcome,
  GoalRanking,
} from '@rodeo/protocol';

export const moveNames: Record<GoalMoveKind, string> = {
  discover: 'Discover',
  suggestion: 'Investigate',
  investigate: 'Investigate',
  design: 'Prepare action',
  resume: 'Continue',
  evaluate: 'Review',
  revise: 'Revise',
  retry: 'Retry',
  replace: 'Replace',
};

const outcomeNames: Record<GoalMoveOutcome['status'], string> = {
  verified: 'Verified',
  partial: 'Partial',
  disputed: 'Disputed',
  inconclusive: 'Inconclusive',
  hold: 'On hold',
  review: 'Review',
  revision: 'Revise',
  discovered: 'Ranked',
  failed: 'Failed',
  skipped: 'Skipped',
};

const stops: Record<NonNullable<GoalCycle['stoppedBy']>, string> = {
  budget: 'Move limit reached',
  agent: 'Agent chose to stop',
  target: 'Target reached',
  waiting: 'No ready moves',
  owner: 'Stopped by owner',
  error: 'Run failed',
  restart: 'Interrupted by restart',
  changed: 'Goal changed',
};

export function stopLabel(cycle: GoalCycle) {
  return cycle.stoppedBy
    ? stops[cycle.stoppedBy]
    : cycle.events.some((e) => e.stage === 'finish')
      ? 'Finished'
      : 'No finish recorded';
}

export function elapsed(start: string, end?: string) {
  if (!end) return;
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  if (!Number.isFinite(seconds)) return;
  return seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's' : seconds + 's';
}

// Earlier runs have no dispatch snapshots. Use only events and dated findings
// inside this move, never a question's current answer or an action's live status.
function historicalOutcome(
  d: GoalDecisionStep,
  events: GoalCycle['events'],
  decisions: GoalDecisionStep[],
  findings: Finding[],
  end?: string
): GoalMoveOutcome | undefined {
  const review = events.findLast((e) => e.stage === 'review');
  const hold = decisions.findLast((s) => s.kind === 'action_selection' && s.verdict === 'hold');
  if (hold || review)
    return {
      status: hold ? 'hold' : 'review',
      detail: hold?.reason ?? review!.detail,
      actionId: hold?.actionId ?? review?.actionId,
    };
  if (d.move === 'discover' || d.move === 'replace') {
    const discovery = decisions.find((s) => s.kind === 'regime_discovery');
    if (discovery) return { status: 'discovered', detail: discovery.reason };
  }
  if (end && (d.move === 'suggestion' || d.move === 'investigate')) {
    const id = d.problemId ?? events.find((e) => e.stage === 'investigate')?.problemId;
    const finding = findings
      .filter((f) => f.problemId === id && f.observedAt >= d.at && f.observedAt < end)
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
    if (finding)
      return { status: finding.status, detail: finding.answer, problemId: id, findingId: finding.id };
  }
}

export function traceMoves(cycle: GoalCycle, findings: Finding[], live: boolean) {
  const decisions = cycle.decisions ?? [];
  const finish = cycle.events.findLast((e) => e.stage === 'finish');
  const choices = decisions.flatMap((d, index) => (d.kind === 'prioritize' ? [{ d, index }] : []));
  const rankings = cycle.rankings;
  return choices.map(({ d, index }, i) => {
    const ranking = rankings?.find((r) => r.decisionIndex === index);
    const next = choices[i + 1];
    const end = next?.d.at ?? finish?.at;
    const stop = d.verdict === 'stop';
    const events = stop
      ? []
      : ranking
        ? cycle.events.slice(ranking.eventStart, ranking.eventEnd).filter((e) => e.stage !== 'finish')
        : cycle.events.filter((e) => e.stage !== 'finish' && e.at >= d.at && (!end || e.at < end));
    const rules = decisions
      .slice(index + 1, next?.index)
      .filter((rule) => rule.kind !== 'route_evaluation' && rule.kind !== 'result_recheck');
    const outcome =
      ranking?.outcome ??
      (!ranking && !stop ? historicalOutcome(d, events, rules, findings, end) : undefined);
    const active = live && !next && !stop && !ranking?.finishedAt;
    const interrupted = !end || (!next && ['restart', 'owner', 'changed'].includes(cycle.stoppedBy ?? ''));
    const status = stop
      ? 'Stopped'
      : outcome?.status === 'discovered' && outcome.ideas?.length === 0
        ? 'No new ideas'
        : outcome
          ? outcomeNames[outcome.status]
          : active
            ? 'Running'
            : interrupted
              ? 'Interrupted'
              : 'No outcome recorded';
    return {
      decision: d,
      subject: stop
        ? d.reason
        : d.move === 'design' || d.move === 'retry'
          ? (events.find((e) => e.stage === 'compare')?.detail ?? d.subject)
          : d.subject,
      ranking,
      outcome,
      status,
      events,
      rules,
      stop,
      active,
      title: stop ? 'Stop work' : d.move ? moveNames[d.move] : 'Move',
      problemId: outcome?.problemId ?? d.problemId ?? events.find((e) => e.problemId)?.problemId,
      actionId: outcome?.actionId ?? d.actionId ?? events.find((e) => e.actionId)?.actionId,
    };
  });
}
export type TraceMove = ReturnType<typeof traceMoves>[number];

export function comparedOptions(ranking: GoalRanking) {
  return ranking.options.filter((_, i) => i !== ranking.selected);
}
