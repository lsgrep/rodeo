import {
  agentNames,
  canAnswer,
  reviewedByAuthor,
  reviewStarted,
  teamMembers,
  type WorkRecord,
  type InvestigationRound,
  type SupervisorPass,
} from '@rodeo/protocol';

type Need = NonNullable<NonNullable<SupervisorPass['verification']>['assessment']>['needs'];
export const needLabels: Partial<Record<Need, string>> = {
  'live-site': 'Live site required',
  database: 'Database required',
  'session-export': 'Session-level data required',
  'external-report': 'External report needed',
};

// Single steps use local IDs. In a continuous session each read has a
// permanent reference shared by the graph, source drawer and final review.
export function stepObservation(data: WorkRecord, pass: SupervisorPass) {
  const source = pass.observation;
  if (!source || !pass.loop?.session) return source;
  const index = data.passes?.findIndex((p) => p.id === pass.id) ?? -1;
  return index < 0 ? source : { ...source, id: 'T' + (index + 1) };
}

export const decisionMoves = {
  blocked: 'Capability needed',
  events: 'Compare GA4 channels',
  index: 'Inspect URL indexing',
  browser: 'Check live page',
  discover: 'Find GA4 events',
  search: 'Search Console',
  attribution: 'Check session attribution',
  accounts: 'Count Auth accounts',
  postgres: 'Read PostgreSQL activity',
  inspect: 'Search code',
  analytics: 'Check GA4',
  refresh: 'Refresh report',
  answer: 'Test a claim',
  ask: 'Ask for input',
  explore: 'Compare approaches',
};

export function decisionLabel(route: { action: keyof typeof decisionMoves; argument: string }) {
  if (route.action === 'browser') {
    const [verb, mode] = route.argument.split(' ');
    switch (verb) {
      case 'open':
        return 'Open page';
      case 'click':
        return 'Click control';
      case 'fill':
        return 'Fill field';
      case 'select':
        return 'Select option';
      case 'press':
        return 'Press key';
      case 'scroll':
        return 'Scroll page';
      case 'screenshot':
        return 'Inspect screenshot';
    }
    if (mode === 'block') return 'Simulate download failure';
  }
  return decisionMoves[route.action];
}

export const outcomes = {
  answer: 'Verified answer',
  review: 'Recommendation ready',
  input: 'One question for you',
  limit: 'Previous step limit reached',
  budget: 'Time budget reached',
  stopped: 'Stopped',
  changed: 'Inputs changed',
  blocked: 'Investigation paused',
};

export type State = 'ready' | 'waiting' | 'live' | 'done' | 'partial' | 'error' | 'review';
export type Card = { title: string; detail: string; state: State; by?: string };

export function decisionSteps(data: WorkRecord, selected: SupervisorPass) {
  const loop = selected.loop;
  return loop ? data.passes!.filter((p) => p.loop?.id === loop.id) : [selected];
}

export function reviewCard(round: InvestigationRound): Card {
  const review = round.review;
  const reviewing = reviewStarted(round);
  if (round.proposalsOnly && round.status === 'ready' && !review)
    return { title: 'Ready for review', state: 'ready', detail: 'Review the saved proposals.' };
  const reviewer = review?.reviewer ?? round.reviewer;
  return {
    title: review
      ? review.recommendation === 'combine'
        ? 'Combine proposals'
        : review.recommendation === 'investigate'
          ? 'Investigate further'
          : 'Favors ' + review.recommendation
      : round.status === 'failed'
        ? 'Comparison failed'
        : reviewing
          ? 'Reviewing proposals'
          : 'Gathering proposals',
    detail: review?.rationale ?? round.activity.at(-1)?.title ?? 'Waiting for proposals',
    state: review
      ? review.recommendation === 'investigate' || reviewedByAuthor(round)
        ? 'partial'
        : 'done'
      : round.status === 'failed'
        ? 'error'
        : reviewing
          ? 'live'
          : 'waiting',
    by: reviewer ? agentNames[reviewer] : undefined,
  };
}

export function decisionRow(data: WorkRecord, p: SupervisorPass) {
  const { route, loop, verification: v, observation: obs, stage } = p;
  const round = loop?.comparison ? data.rounds[loop.comparison - 1] : undefined;
  const live = p.status === 'running';
  const last = p.activity.at(-1);
  const choosing = live && !route;
  const read = live && stage === 'collect';
  const checking = live && stage === 'verify';
  const reviewing = round && reviewStarted(round);
  const action: Card = {
    title:
      loop?.session && route?.action === 'answer'
        ? 'Assess findings'
        : loop?.session && route?.action === 'inspect' && route.argument.includes('#L')
          ? 'Read source'
          : loop?.session && choosing
            ? 'Investigating'
            : route
              ? decisionLabel(route)
              : choosing
                ? 'Choosing next step'
                : 'Plan next step',
    by: agentNames[p.provider],
    detail: [
      loop?.pivot,
      route?.reason ||
        (!loop?.pivot &&
          (last?.title || (loop?.session ? 'Following the evidence' : 'Reading project context'))),
    ]
      .filter(Boolean)
      .join(' '),
    state:
      choosing || read
        ? 'live'
        : p.status === 'failed' && stage !== 'verify' && !round
          ? 'error'
          : route
            ? 'done'
            : 'waiting',
  };
  let target =
    route?.action === 'refresh' ? p.sources.find((s) => s.id === route.argument)?.label : route?.argument;
  let result: Card;
  if (round) {
    const team = teamMembers(round.team);
    target = team.map((id) => agentNames[id]).join(' + ');
    action.state =
      round.status === 'running' && !reviewing ? 'live' : round.proposals.length ? 'done' : 'error';
    result = reviewCard(round);
  } else if (v) {
    const supported = v.verdict === 'supported';
    const complete = canAnswer(data, p);
    result = {
      title:
        v.reconciliation?.status === 'conflict'
          ? 'Evidence conflicts'
          : complete
            ? 'Supported'
            : supported
              ? 'Partial support'
              : v.verdict === 'contradicted'
                ? 'Contradicted'
                : 'Inconclusive',
      state: complete ? 'done' : v.verdict === 'contradicted' ? 'error' : 'partial',
      by: agentNames[v.provider],
      detail: v.reconciliation?.status === 'conflict' ? v.reconciliation.detail : v.conclusion,
    };
  } else if (p.status === 'failed') {
    result = {
      title:
        stage === 'verify' ? 'Verification failed' : stage === 'collect' ? 'Read failed' : 'Planning failed',
      state: 'error',
      detail: last?.title ?? 'Open for details',
    };
  } else if (checking) {
    const verifier = p.activity.findLast((e) => e.provider && e.provider !== p.provider)?.provider;
    result = {
      title: 'Verifying claim',
      state: 'live',
      by: verifier ? agentNames[verifier] : undefined,
      detail: route?.claim ?? last?.title ?? '',
    };
  } else if (!live && last?.kind === 'warning') {
    result = { title: 'Skipped', state: 'partial', detail: last.title };
  } else if (loop?.outcome === 'stopped' && !obs) {
    result = { title: 'Stopped', state: 'waiting', detail: loop.reason ?? 'Stopped at your request' };
  } else if (route?.action === 'blocked') {
    target = undefined;
    result = { title: 'Missing capability', state: 'partial', detail: route.argument };
  } else if (route?.action === 'ask') {
    target = undefined;
    result = { title: 'Input needed', state: 'review', detail: route.argument };
  } else if (obs) {
    result = {
      title: obs.kind === 'context' ? 'No matching evidence' : 'Evidence collected',
      state: obs.kind === 'context' ? 'partial' : 'done',
      detail: obs.label,
    };
  } else if (loop && !live) {
    result = { title: 'Check paused', state: 'waiting', detail: loop.reason ?? 'No result recorded' };
  } else {
    result = {
      title: choosing ? 'Awaiting decision' : read ? 'Awaiting evidence' : 'Awaiting approval',
      state: live ? 'waiting' : 'review',
      detail: route?.claim ?? 'Rodeo will choose what to check.',
    };
  }
  return { action, target, result };
}

export function decisionOutcome(data: WorkRecord, p: SupervisorPass): Card | undefined {
  const decision = p.loop?.comparison ? data.rounds[p.loop.comparison - 1]?.decision : undefined;
  if (decision)
    return { title: 'Owner decision · ' + decision.choice, detail: decision.reason, state: 'done' };
  if (p.recorded)
    return {
      title: p.recorded.resolved ? 'Answered' : 'Clue attached',
      detail: p.verification?.conclusion ?? p.recorded.note,
      state: 'done',
    };
  const end = p.loop?.outcome;
  if (!end || end === 'input') return;
  return {
    title: outcomes[end],
    detail: p.loop?.reason ?? '',
    state: end === 'answer' ? 'done' : end === 'review' ? 'review' : 'partial',
  };
}
