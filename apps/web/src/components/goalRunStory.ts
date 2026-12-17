import type {
  Finding,
  GoalActionSummary,
  GoalCycle,
  GoalDecisionStep,
  GoalGraph,
  GoalMoveOutcome,
  ProblemSuggestion,
  WorkSummary,
} from '@rodeo/protocol';
import { comparedOptions, moveNames, traceMoves, type TraceMove } from './goalTrace';

// A goal is read one run at a time: what the run inherited, each move in order,
// and what it left behind. Work that crosses runs is linked, never drawn.

export type Lane = 'goal' | 'problem' | 'finding' | 'action' | 'result';
export type Tone = 'live' | 'review' | 'done' | 'open' | 'suggested' | 'dropped' | 'failed';
export interface RunRef {
  id: string;
  at: string;
}
export interface StoryItem {
  key: string;
  id: string;
  lane: Lane;
  title: string;
  conclusion?: string;
  note?: string;
  tone: Tone;
  from?: RunRef;
  next?: RunRef;
}
export interface StoryEdge {
  from: string;
  to: string;
  tone: Tone;
  evidence?: boolean;
  carry?: boolean;
}
export interface StoryMove {
  index: number;
  title: string;
  reason: string;
  status: string;
  tone: Tone;
  live: boolean;
  considered: string[];
  inputs: StoryItem[];
  produced: StoryItem[];
  // Rechecks record no move decisions.
  trace?: TraceMove;
}
export interface RunStory {
  before: StoryItem[];
  moves: StoryMove[];
  stop?: TraceMove;
  after: StoryItem[];
  edges: StoryEdge[];
}
export interface RailEntry extends RunRef {
  moves: number;
  findings: number;
  discovered: number;
  actionSteps: number;
  results: number;
  quiet: boolean;
  live: boolean;
  recheck: boolean;
}
export interface StoryContext {
  live: boolean;
  goalTitle?: string;
  problems: (Pick<WorkSummary, 'id' | 'investigation' | 'dropReason'> & { state?: string })[];
  actions: Pick<GoalActionSummary, 'id' | 'actionState'>[];
  suggestions: Pick<ProblemSuggestion, 'id' | 'title'>[];
}
export interface HistoryEntry {
  runId?: string;
  at: string;
  verb: string;
  note: string;
}

const ACTION_MOVES = new Set(['design', 'resume', 'evaluate', 'revise', 'retry']);
const DISCOVER_MOVES = new Set(['discover', 'replace']);
const OUTCOME_TONES: Record<GoalMoveOutcome['status'], Tone> = {
  verified: 'done',
  partial: 'review',
  disputed: 'failed',
  inconclusive: 'open',
  hold: 'review',
  review: 'review',
  revision: 'review',
  discovered: 'suggested',
  failed: 'failed',
  skipped: 'open',
};
const FINDING_TONES: Record<Finding['status'], Tone> = {
  verified: 'done',
  partial: 'review',
  disputed: 'failed',
  inconclusive: 'open',
};

const FINDING_NAMES: Record<Finding['status'], string> = {
  verified: 'Verified',
  partial: 'Partial',
  disputed: 'Disputed',
  inconclusive: 'Inconclusive',
};

function ordered(graph: GoalGraph): RunRef[] {
  return (graph.runs ?? []).map(({ id, at }) => ({ id, at })).sort((a, b) => a.at.localeCompare(b.at));
}
// Findings carry no run id. A finding belongs to the run that was open when it was observed.
function runAt(runs: RunRef[], time: string) {
  return runs.findLast((run) => run.at <= time);
}
function references(d: GoalDecisionStep, id: string) {
  return d.problemId === id || d.actionId === id || d.resultId === id || !!d.findingIds?.includes(id);
}
const isMove = (d: GoalDecisionStep) => d.kind === 'prioritize' && d.verdict !== 'stop';

export function runRail(graph: GoalGraph, liveId?: string): RailEntry[] {
  const runs = ordered(graph);
  const problemRuns = new Set((graph.runs ?? []).filter((r) => r.problemId).map((r) => r.id));
  return runs.map((run, i) => {
    const end = runs[i + 1]?.at;
    const decisions = graph.decisions.filter((d) => d.cycleAt === run.at);
    const moves = decisions.filter(isMove);
    const findings = graph.findings.filter((f) => f.observedAt >= run.at && (!end || f.observedAt < end)).length;
    const discovered = moves.filter((d) => d.move && DISCOVER_MOVES.has(d.move)).length;
    const actionSteps = moves.filter((d) => d.actionId || (d.move && ACTION_MOVES.has(d.move))).length;
    const results = new Set(decisions.flatMap((d) => (d.resultId ? [d.resultId] : []))).size;
    return {
      ...run,
      moves: moves.length,
      findings,
      discovered,
      actionSteps,
      results,
      quiet: !findings && !discovered && !actionSteps && !results,
      live: run.id === liveId,
      recheck: problemRuns.has(run.id),
    };
  });
}

function describe(graph: GoalGraph, id: string): Pick<StoryItem, 'lane' | 'title' | 'conclusion'> {
  if (id === 'goal') return { lane: 'goal', title: 'Goal' };
  const finding = graph.findings.find((f) => f.id === id);
  if (finding) return { lane: 'finding', title: finding.answer };
  const action = graph.actions.find((a) => a.id === id);
  if (action) return { lane: 'action', title: action.title };
  const result = graph.results.find((r) => r.id === id);
  if (result) {
    const m = result.measure;
    const reading = m && [m.label, m.baseline, m.baseline === undefined ? '' : '→', m.observed].join(' ');
    return {
      lane: 'result',
      title: reading?.replace(/\s+/g, ' ') || result.actionTitle,
      conclusion: result.conclusion,
    };
  }
  const problem = graph.problems.find((p) => p.id === id);
  return { lane: 'problem', title: problem?.title ?? 'Removed item' };
}

// The current state, for work that is still open after the run.
function now(id: string, ctx: StoryContext): { tone: Tone; note: string } | undefined {
  if (ctx.suggestions.some((s) => s.id === id)) return { tone: 'suggested', note: 'Suggested · waiting on you' };
  const action = ctx.actions.find((a) => a.id === id);
  if (action) {
    const { status, label } = action.actionState;
    const tone: Tone =
      status === 'approval' ? 'review' : status === 'running' ? 'live' : status === 'done' ? 'done' : status === 'failed' || status === 'blocked' ? 'failed' : 'open';
    return { tone, note: label };
  }
  const problem = ctx.problems.find((p) => p.id === id);
  if (!problem) return;
  if (problem.dropReason) return { tone: 'dropped', note: 'Dropped' };
  if (problem.state === 'Solved') return { tone: 'done', note: 'Solved' };
  const review = ['Answer ready', 'Partial answer', 'Input needed', 'Review'].includes(problem.investigation ?? '');
  return { tone: review ? 'review' : 'open', note: problem.investigation ?? 'Open' };
}
const isOpen = (tone?: Tone) => !!tone && ['live', 'review', 'open', 'suggested'].includes(tone);

function inputsOf(m: TraceMove): string[] {
  const d = m.decision;
  if (d.move && DISCOVER_MOVES.has(d.move)) return ['goal'];
  const ids: string[] = [];
  if (d.actionId) ids.push(d.actionId);
  else if (m.problemId && !(d.move && ACTION_MOVES.has(d.move))) ids.push(m.problemId);
  ids.push(...(d.findingIds ?? []));
  return [...new Set(ids)];
}

function producedBy(m: TraceMove, j: number, graph: GoalGraph, ctx: StoryContext): StoryItem[] {
  const o = m.outcome;
  const tone: Tone = m.active ? 'live' : o ? OUTCOME_TONES[o.status] : 'open';
  const item = (id: string, fields: Partial<StoryItem> = {}): StoryItem => ({
    key: `m${j}:${id}`,
    id,
    ...describe(graph, id),
    tone,
    note: m.active ? 'Running now' : m.status,
    ...fields,
  });
  const out = (o?.ideas ?? []).map((title) => {
    const pending = ctx.suggestions.find((s) => s.title === title);
    if (pending) return item(pending.id, { lane: 'problem', title, tone: 'suggested', note: 'Suggested · waiting on you' });
    // An accepted idea is the problem it became, so later moves link to it.
    const problem = graph.problems.find((p) => p.title === title);
    return item(problem?.id ?? 'idea:' + title, { lane: 'problem', title, tone: problem ? 'open' : 'done', note: problem ? 'Suggested · accepted' : 'Suggested' });
  });
  if (o?.findingId) {
    const f = graph.findings.find((x) => x.id === o.findingId);
    out.push(item(o.findingId, { tone: f ? FINDING_TONES[f.status] : tone, note: f ? FINDING_NAMES[f.status] : m.status }));
  }
  const actionId = o?.actionId ?? m.decision.actionId;
  if (actionId && !o?.findingId) out.push(item(actionId));
  if (m.decision.resultId) out.push(item(m.decision.resultId, { tone: 'done' }));
  if (!out.length && m.problemId && !o?.ideas) out.push(item(m.problemId));
  return out;
}

function earlierRun(id: string, cycle: GoalCycle, graph: GoalGraph, runs: RunRef[]) {
  const finding = graph.findings.find((f) => f.id === id);
  if (finding) return finding.observedAt < cycle.at ? runAt(runs, finding.observedAt) : undefined;
  const d = graph.decisions.findLast((x) => x.cycleAt < cycle.at && references(x, id));
  return d && runs.find((r) => r.at === d.cycleAt);
}
function laterRun(id: string, cycle: GoalCycle, graph: GoalGraph, runs: RunRef[]) {
  const later = graph.decisions
    .filter((x) => x.cycleAt > cycle.at && isMove(x) && references(x, id))
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  return later && runs.find((r) => r.at === later.cycleAt);
}

type Step = Omit<StoryMove, 'index' | 'produced' | 'inputs'> & { inputs: string[]; produce: (j: number) => StoryItem[] };

function traced(m: TraceMove, graph: GoalGraph, ctx: StoryContext): Step {
  return {
    title: m.title,
    reason: m.decision.reason,
    status: m.status,
    tone: m.active ? 'live' : m.outcome ? OUTCOME_TONES[m.outcome.status] : 'open',
    live: m.active,
    considered: m.ranking ? comparedOptions(m.ranking).map((o) => o.title) : [],
    trace: m,
    inputs: inputsOf(m),
    produce: (j) => producedBy(m, j, graph, ctx),
  };
}

// A recheck has no move decisions. Its finish note and the findings observed
// during the run tell the same story as a move.
function recheck(cycle: GoalCycle, graph: GoalGraph, live: boolean): Step | undefined {
  const id = cycle.problemId;
  if (!id) return;
  const finish = cycle.events.findLast((e) => e.stage === 'finish');
  const found = graph.findings.filter(
    (f) => f.problemId === id && f.observedAt >= cycle.at && (!finish || f.observedAt <= finish.at)
  );
  const last = found.at(-1);
  return {
    title: 'Recheck',
    reason: finish?.detail ?? 'Checking one question',
    status: last ? FINDING_NAMES[last.status] : live ? 'Running' : 'No new finding',
    tone: live ? 'live' : last ? FINDING_TONES[last.status] : 'open',
    live,
    considered: [],
    inputs: [id],
    produce: (j) =>
      found.map((f) => ({
        key: `m${j}:${f.id}`,
        id: f.id,
        lane: 'finding',
        title: f.answer,
        tone: FINDING_TONES[f.status],
        note: FINDING_NAMES[f.status],
      })),
  };
}

export function runStory(cycle: GoalCycle, graph: GoalGraph, ctx: StoryContext): RunStory {
  const runs = ordered(graph);
  const trace = traceMoves(cycle, graph.findings, ctx.live);
  const steps = trace.length
    ? trace.filter((m) => !m.stop).map((m) => traced(m, graph, ctx))
    : [recheck(cycle, graph, ctx.live)].filter((step) => !!step);
  const before: StoryItem[] = [];
  const edges: StoryEdge[] = [];
  const latest = new Map<string, StoryItem>();
  const moves = steps.map(({ inputs: ids, produce, ...step }, j): StoryMove => {
    const inputs = ids.map((id) => {
      const seen = latest.get(id);
      if (seen) return seen;
      const known = describe(graph, id);
      const current = now(id, ctx);
      const finding = graph.findings.find((f) => f.id === id);
      const tone = finding ? FINDING_TONES[finding.status] : (current?.tone ?? 'open');
      const title = id === 'goal' ? (ctx.goalTitle ?? known.title) : known.title;
      const note = finding ? FINDING_NAMES[finding.status] : current?.note;
      const item: StoryItem = { key: 'b:' + id, id, ...known, title, tone, note, from: earlierRun(id, cycle, graph, runs) };
      before.push(item);
      latest.set(id, item);
      return item;
    });
    const produced = produce(j);
    for (const out of produced)
      for (const input of inputs)
        edges.push({ from: input.key, to: out.key, tone: out.tone, evidence: input.lane === 'action' && out.lane === 'finding' });
    for (const out of produced) latest.set(out.id, out);
    return { index: j, ...step, inputs, produced };
  });
  const after = [...latest.values()]
    .filter((item) => item.lane !== 'goal')
    .flatMap((item) => {
      const current = now(item.id, ctx);
      const next = laterRun(item.id, cycle, graph, runs);
      if (!next && !isOpen(current?.tone)) return [];
      const left: StoryItem = { ...item, key: 'a:' + item.id, tone: current?.tone ?? item.tone, note: current ? 'Now · ' + current.note : item.note, from: undefined, next };
      edges.push({ from: item.key, to: left.key, tone: left.tone, carry: true });
      return [left];
    });
  return { before, moves, stop: trace.find((m) => m.stop), after, edges };
}

export function itemHistory(id: string, graph: GoalGraph): HistoryEntry[] {
  const runs = ordered(graph);
  const entries: (HistoryEntry & { cycleAt?: string })[] = [];
  for (const f of graph.findings)
    if (f.id === id || f.problemId === id) entries.push({ at: f.observedAt, verb: f.id === id ? 'Recorded' : 'Finding', note: f.answer });
  for (const d of graph.decisions)
    if (isMove(d) && references(d, id))
      entries.push({ at: d.at, verb: d.move ? moveNames[d.move] : 'Move', note: d.reason, cycleAt: d.cycleAt });
  return entries
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ cycleAt, ...entry }) => ({
      ...entry,
      runId: (cycleAt ? runs.find((r) => r.at === cycleAt) : runAt(runs, entry.at))?.id,
    }));
}

type RunRecordLink = {
  id: string;
  title: string;
  detail?: string;
  destination?: string;
};

// Membership comes from the selected run. The graph also contains later work,
// so use it only to resolve references. Ranking options include unchosen work.
export function runWork(cycle: GoalCycle, graph: GoalGraph) {
  const problems = new Map<string, RunRecordLink>();
  const actions = new Map<string, RunRecordLink>();
  const results = new Map<string, RunRecordLink>();
  function record(ref: { problemId?: string; actionId?: string; resultId?: string }, detail?: string) {
    const { problemId, actionId, resultId } = ref;
    if (problemId) {
      const problem = graph.problems.find((p) => p.id === problemId);
      problems.set(problemId, {
        id: problemId,
        title: problem?.title ?? 'Unavailable problem',
        destination: problem?.id,
        detail: detail || problems.get(problemId)?.detail,
      });
    }
    if (actionId) {
      const action = graph.actions.find((a) => a.id === actionId);
      actions.set(actionId, {
        id: actionId,
        title: action?.title ?? 'Unavailable action',
        destination: action?.id,
        detail: detail || actions.get(actionId)?.detail,
      });
    }
    if (resultId) {
      const result = graph.results.find((r) => r.id === resultId);
      results.set(resultId, {
        id: resultId,
        title: result?.actionTitle ?? 'Unavailable result',
        destination: result && '#results/' + result.actionId + '/' + result.id,
        detail: result?.conclusion || detail,
      });
    }
  }

  record(cycle);
  for (const decision of cycle.decisions ?? []) record(decision, decision.reason);
  for (const event of cycle.events) record(event, event.detail);
  for (const ranking of cycle.rankings ?? []) {
    if (!ranking.superseded && ranking.outcome) record(ranking.outcome, ranking.outcome.detail);
  }
  return { Problems: [...problems.values()], Actions: [...actions.values()], Results: [...results.values()] };
}
