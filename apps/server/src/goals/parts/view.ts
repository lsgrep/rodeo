import type { Goal, WorkSignal } from '@rodeo/protocol';
import {
  claimFlowRef,
  type ClaimRunSummary,
  type FlowTrackRecord,
  type GoalPartsStatus,
  type GoalPartsSummary,
  type GoalPartsView,
  type GoalPartView,
  type PartState,
} from '@rodeo/protocol/pro';
import { histories } from './history.js';
import { rowsOf } from './plan.js';
import type { Build, Part, PartEvent } from './record.js';
import { isPruned, partOf, restingOn, settled, total } from './rules.js';
import type { Live, PartsRunner } from './runner.js';
import { madeBy } from './seats.js';

// What the owner sees, worked out from the record.

const made = (part: Part) => part.draft ?? part.output ?? part.last;

// Sent back because it did not fit, and not finished again since.
function misfit(part: Part, log: PartEvent[]) {
  if (part.output?.contract === part.contract) return false;
  const last = log.findLast((e) =>
    e.t === 'judged'
      ? (e.part === part.id && e.pass) || e.blame?.some((b) => b.part === part.id)
      : e.t === 'change' && e.part === part.id
  );
  return last?.t === 'judged' && last.part !== part.id;
}

function stateOf(build: Build, part: Part, log: PartEvent[]): PartState {
  if (isPruned(build, part)) return 'pruned';
  if (part.state === 'refuted') return 'refuted';
  if (part.state === 'owner') return 'owner';
  if (part.state === 'observing') return 'observing';
  if (part.turn) return part.turn.kind === 'check' || part.turn.kind === 'review' ? 'checking' : 'working';
  if (settled(build, part.id)) return 'done';
  if (misfit(part, log)) return 'broken';
  if (part.state === 'done') return 'again';
  const activeDeps = [
    ...part.needs,
    ...part.children.filter((id) => {
      const c = partOf(build, id);
      return c.state !== 'refuted' && !isPruned(build, c);
    }),
  ];
  return activeDeps.every((id) => settled(build, id)) ? 'ready' : 'waiting';
}

function statusOf(build: Build): GoalPartsStatus {
  const whole = partOf(build, build.root);
  if (build.accepted) return 'accepted';
  if (whole.state === 'refuted' && settled(build, build.root)) return 'refuted';
  if (settled(build, build.root)) return 'ready';
  if (build.stopped) return 'stopped';
  if ([...build.parts.values()].some((p) => p.state === 'observing') && ![...build.parts.values()].some((p) => p.turn))
    return 'observing';
  if (whole.children.length || whole.draft || whole.output || whole.turn?.kind === 'work')
    return 'building';
  return whole.question?.kind === 'plan' ? 'plan' : 'planning';
}

const childSettled = (build: Build, id: string) => {
  const c = partOf(build, id);
  return isPruned(build, c) || c.state === 'refuted' || settled(build, id);
};

export function partsSummary({ build, log }: Pick<Live, 'build' | 'log'>): GoalPartsSummary {
  const whole = partOf(build, build.root);
  const parts = [...build.parts.values()];
  const status = statusOf(build);
  const items = whole.children.map((id) => {
    const child = partOf(build, id);
    return {
      id: child.id,
      title: child.title,
      ...(child.kind !== 'artifact' ? { kind: child.kind } : {}),
      state: stateOf(build, child, log),
    };
  });
  return {
    status,
    done: whole.children.filter((id) => childSettled(build, id)).length,
    total: whole.children.length,
    working: parts.filter((part) => part.turn && part.turn.kind !== 'join').length,
    used: total(build, whole),
    limit: whole.limit,
    asks: parts.filter((part) => part.question).length + (status === 'ready' ? 1 : 0),
    revision: log.length,
    ...(build.flow ? { flowName: build.flow.name } : {}),
    ...(build.accepted?.branch ? { branch: build.accepted.branch } : {}),
    ...(items.length ? { items } : {}),
  };
}

// How the goal looks in lists. A decision for the owner comes before running
// agents, because they go on without it and would hide it for hours.
export function partsSignal(summary: GoalPartsSummary, goal: Goal['status']): WorkSignal | undefined {
  const { status, asks, working } = summary;
  if (status === 'accepted' || status === 'refuted' || goal === 'achieved') return;
  if (asks) return { state: 'review', label: status === 'ready' ? 'Ready for you' : 'Needs you' };
  if (status === 'observing') return { state: 'waiting', label: 'Observing' };
  if (working) return { state: 'live', label: status === 'planning' ? 'Dividing the work' : 'Building' };
  if (goal === 'paused') return { state: 'waiting', label: 'Paused' };
  return { state: 'waiting', label: status === 'stopped' ? 'Stopped' : 'Waiting for an agent' };
}

function partView(
  live: Live,
  part: Part,
  told: Map<string, GoalPartView['history']>
): GoalPartView {
  const { build, log, running } = live;
  const history = told.get(part.id) ?? [];
  const {
    id,
    title,
    kind,
    promise,
    needs,
    paths,
    checks,
    measures,
    observe,
    candidates,
    reduceMode,
    verdicts,
    measureVerdicts,
    resolution,
    positiveControl,
    reopenIf,
    turn,
    question,
  } = part;
  const output = made(part);
  const siblings = [...build.parts.values()];
  const subParts =
    part.id !== build.root && part.children.length
      ? part.children.map((cid) => partView(live, partOf(build, cid), told))
      : undefined;
  const subRows =
    subParts && subParts.length
      ? rowsOf(part.children.map((cid) => partOf(build, cid))) ?? []
      : undefined;
  return {
    ...{ id, title, promise, needs, paths, checks, verdicts, question, history },
    ...(kind !== 'artifact' ? { kind } : {}),
    ...(measures?.length ? { measures } : {}),
    ...(observe ? { observe } : {}),
    ...(candidates && candidates > 1 ? { candidates } : {}),
    ...(reduceMode ? { reduceMode } : {}),
    ...(resolution ? { resolution } : {}),
    ...(positiveControl ? { positiveControl } : {}),
    ...(reopenIf ? { reopenIf } : {}),
    ...(measureVerdicts?.length ? { measureVerdicts } : {}),
    ...(output?.candidateCount && output.candidateCount > 1 ? { candidateCount: output.candidateCount } : {}),
    ...(subParts?.length ? { children: subParts, childRows: subRows } : {}),
    state: stateOf(build, part, log),
    misfit: misfit(part, log) || undefined,
    usedBy: siblings.filter((other) => other.needs.includes(id)).map((other) => other.id),
    turnsUsed: total(build, part),
    tries: log.filter((e) => (e.t === 'made' || e.t === 'probed') && e.part === id).length,
    turn: turn && {
      ...{ id: turn.id, kind: turn.kind, agent: turn.agent, startedAt: turn.at },
      of: madeBy(part, turn.kind, build),
      headline: running.get(turn.id)?.headline,
    },
    built: !!output,
    builtBy: output?.by ?? madeBy(part, 'check', build),
    sameVendor:
      (!!(output?.by ?? madeBy(part, 'check', build)) &&
        verdicts.some((verdict) => verdict.by === (output?.by ?? madeBy(part, 'check', build)))) ||
      undefined,
    report: output?.report || undefined,
    files: output?.files,
    affects: [...restingOn(build, id)].filter((other) => partOf(build, other).state === 'done'),
  };
}

export function partsView(
  live: Live,
  resting: ReturnType<PartsRunner['resting']>,
  extras?: { pastRuns?: ClaimRunSummary[]; trackRecords?: FlowTrackRecord[] }
): GoalPartsView {
  const { build, log, site } = live;
  const whole = partOf(build, build.root);
  const told = histories(build, log);
  const view = (id: string) => partView(live, partOf(build, id), told);
  const { plan } = whole;
  return {
    ...partsSummary(live),
    goalId: site.goal,
    promise: whole.promise,
    ...(build.flow ? { flow: claimFlowRef(build.flow) } : {}),
    ...(build.pivots.length ? { pivots: build.pivots } : {}),
    ...(build.lessonsCaptured.length ? { lessonsCaptured: build.lessonsCaptured } : {}),
    ...(extras?.trackRecords?.length ? { trackRecords: extras.trackRecords } : {}),
    ...(extras?.pastRuns?.length ? { pastRuns: extras.pastRuns } : {}),
    whole: view(whole.id),
    parts: whole.children.map(view),
    rows: rowsOf(whole.children.map((id) => partOf(build, id))) ?? [],
    plan:
      plan && whole.question?.kind === 'plan'
        ? {
            ...{ parts: plan.parts, fits: plan.fits, summary: plan.summary },
            rows: rowsOf(plan.parts) ?? [],
            objections: plan.ok === false ? plan.findings : undefined,
          }
        : undefined,
    resting: resting.map(([agent, { reason, until }]) => ({ agent, reason, until: new Date(until).toISOString() })),
    delivers: site.repo ? 'branch' : 'folder',
    result: build.accepted && {
      branch: build.accepted.branch,
      folder: build.accepted.folder,
      commit: build.accepted.commit,
    },
    startedAt: log[0].at,
    finishedAt: build.accepted?.at ?? (whole.state === 'refuted' ? log.at(-1)?.at : undefined),
  };
}
