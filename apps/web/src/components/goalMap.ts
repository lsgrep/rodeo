import { Graph, layout } from '@dagrejs/dagre';
import {
  approachFor,
  goalWorkflows,
  goalMetrics,
  resultPeriod,
  type Goal,
  type GoalActionSummary,
  type GoalCheck,
  type GoalGraph,
  type GoalDecisionStep,
  type GoalResult,
  type ProblemSuggestion,
  type WorkSummary,
  type Finding,
} from '@rodeo/protocol';
import { TOPOLOGY_GAP } from './topologyLayout';
import { goalLineage } from './goalLineage';
import type { RunStory, StoryItem, Tone } from './goalRunStory';

type GoalNodeKind = 'goal' | 'investigation' | 'finding' | 'problem' | 'suggestion' | 'action' | 'result';
type GoalTone = 'live' | 'done' | 'warn' | 'muted' | 'accent';

export interface GoalVertex {
  id: string;
  kind: GoalNodeKind;
  tone: GoalTone;
  kicker: string;
  title: string;
  message?: string;
  subtitle?: string;
  badge?: string;
  ruleTitle: string;
  ruleReason: string;
  ceiling?: string;
  disproof?: string;
  alternatives?: GoalActionSummary['actionState']['alternatives'];
  selectedAlternative?: string;
  finding?: Finding;
  linkId?: string;
  resultLink?: { actionId: string; resultId: string };
}

export function dateLabel(at: string) {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function goalOverview(params: {
  goal: Goal;
  check?: GoalCheck;
  history: GoalGraph;
  showHistory: boolean;
  problems: (WorkSummary & { state: string })[];
  suggestions: ProblemSuggestion[];
  actions: GoalActionSummary[];
  results: GoalResult[];
}) {
  const { history, showHistory, problems, suggestions, actions, results } = params;
  const vertices: GoalVertex[] = [];
  const links: MapLink[] = [];

  const { goal, check } = params;
  const approach = approachFor(
    (check?.running && check.cycles?.[0]?.workflow) || check?.workflow || goalWorkflows.Solutions
  );
  const metrics = goalMetrics(goal);
  const target = metrics
    .map((m) => [m.metricLabel, m.currentValue || 'No reading', '→', m.targetValue].join(' '))
    .join(' · ');
  vertices.push({
    id: 'goal',
    kind: 'goal',
    tone: metrics.length && metrics.every((m) => m.reached) ? 'done' : 'accent',
    kicker: 'Goal',
    title: goal.title,
    subtitle: target || approach.name,
    ruleTitle: 'Approach · ' + approach.name,
    ruleReason: [approach.methodology, target].filter(Boolean).join('\n\n'),
  });
  const lineage = goalLineage(history, showHistory);
  const questions = new Map(history.problems.map((p) => [p.id, p]));
  const problemNodes = new Map(problems.map((p) => [p.id, p]));

  const latestRouteByProblem = new Map<string, GoalDecisionStep>();
  for (const d of history.decisions) {
    if (d.problemId && !latestRouteByProblem.has(d.problemId)) {
      latestRouteByProblem.set(d.problemId, d);
    }
  }

  for (const p of problems) {
    const question = questions.get(p.id);
    const checks = question?.investigationIds.length ?? 0;
    const nodeId = `prob-${p.id}`;
    links.push({ source: 'goal', target: nodeId });
    const routeStep = latestRouteByProblem.get(p.id);
    const inv = p.investigation ?? 'Open';
    const tone: GoalTone = p.dropReason
      ? 'muted'
      : p.state === 'Solved' || inv === 'Answered'
        ? 'done'
        : inv === 'Partial answer' || inv === 'Paused' || inv === 'Input needed'
          ? 'warn'
          : check?.running && check.currentId === p.id
            ? 'live'
            : 'accent';

    vertices.push({
      id: nodeId,
      kind: 'problem',
      tone,
      kicker: p.state === inv ? 'Problem' : `Problem · ${p.state}`,
      title: p.title,
      subtitle: checks + (checks === 1 ? ' check' : ' checks'),
      badge: routeStep ? `Gate: ${routeStep.verdict.toUpperCase()} (${inv})` : p.effect || inv,
      ruleTitle: routeStep ? routeStep.rule : `Investigation state: ${inv}`,
      ruleReason:
        routeStep?.reason ||
        p.dropReason ||
        p.lastCheck?.summary ||
        'Queued for investigation and verification in a fresh session.',
      linkId: p.id,
    });
  }

  for (const run of lineage.investigations) {
    const problem = problemNodes.get(run.problemId);
    if (!problem) continue;
    const latest = lineage.activeRuns.has(run.id);
    const reason = run.reason?.trim() || (latest && problem.lastCheck?.summary.trim());
    const id = 'inv-' + run.id;
    const count = run.passIds.length;
    vertices.push({
      id,
      kind: 'investigation',
      tone:
        run.status === 'failed' || run.outcome === 'blocked'
          ? 'warn'
          : run.status === 'running'
            ? 'live'
            : 'accent',
      kicker: 'Investigation · ' + (run.outcome ?? run.status),
      title: dateLabel(run.startedAt),
      message: reason || problem.title,
      subtitle: count + (count === 1 ? ' step' : ' steps') + ' · ' + dateLabel(run.startedAt),
      badge: latest ? 'Latest check' : 'Earlier check',
      ruleTitle: 'Check outcome',
      ruleReason:
        reason || (run.findingIds.length ? 'See the linked findings.' : 'No cited finding from this check.'),
      linkId: run.problemId,
    });
    links.push({ source: 'prob-' + run.problemId, target: id });
  }

  const runs = new Set(vertices.map((v) => v.id));
  const findingNodes = new Set<string>();
  for (const f of lineage.findings) {
    const id = 'finding-' + f.id;
    findingNodes.add(id);
    const source = 'inv-' + f.investigationId;
    const attached = runs.has(source);
    vertices.push({
      id,
      kind: 'finding',
      tone: f.status === 'verified' ? 'done' : 'warn',
      kicker: 'Finding · ' + f.status,
      title: f.answer,
      subtitle: dateLabel(f.observedAt),
      badge:
        f.evidence.length +
        (f.evidence.length === 1 ? ' source' : ' sources') +
        (attached ? '' : ' · Saved with action'),
      ruleTitle: 'Evidence review · ' + f.verdict,
      ruleReason: f.answer,
      finding: f,
      linkId: attached ? f.problemId : undefined,
    });
    links.push({ source: attached ? source : 'goal', target: id, dashed: !attached });
  }

  for (const s of suggestions) {
    const nodeId = `sug-${s.id}`;
    links.push({ source: 'goal', target: nodeId, dashed: true });
    vertices.push({
      id: nodeId,
      kind: 'suggestion',
      tone: 'muted',
      kicker: `Suggested · ${s.kind}`,
      title: s.title,
      subtitle: s.driver,
      badge: s.ceiling ? `Ceiling: ${s.ceiling}` : 'Pending owner review',
      ruleTitle: `Candidate Suggestion (${s.kind})`,
      ruleReason: s.why,
      ceiling: s.ceiling,
      disproof: s.disproof,
    });
  }

  for (const a of actions) {
    const nodeId = `act-${a.id}`;
    const st = a.actionState;
    const alts = st.alternatives ?? [];
    const mediums = Array.from(new Set(alts.map((o) => (o.medium === 'software' ? 'Software' : 'Non-code'))));
    const chosenAlt = alts.find((o) => o.name === st.selectedAlternative) ?? alts[0];
    const tone: GoalTone =
      st.status === 'done'
        ? 'done'
        : st.status === 'failed'
          ? 'warn'
          : st.status === 'running'
            ? 'live'
            : 'accent';

    vertices.push({
      id: nodeId,
      kind: 'action',
      tone,
      kicker: `Action · ${st.phase}`,
      title: a.title,
      subtitle: st.selectedAlternative
        ? `Selected: ${st.selectedAlternative}`
        : alts.length
          ? `Comparing ${alts.length} mechanisms (${mediums.join(' + ')})`
          : `${st.completed}/${st.total} steps`,
      badge: st.label,
      ruleTitle: `Action Plan (${mediums.join(' + ') || (st.materials ? 'Non-code' : 'Software')})`,
      ruleReason:
        st.rationale ||
        `Created from ${a.actionOrigin.verified ? 'verified' : 'partial'} finding "${a.actionOrigin.title}".`,
      ceiling: chosenAlt?.ceiling,
      alternatives: alts,
      selectedAlternative: st.selectedAlternative,
      linkId: a.id,
    });

    const ids = lineage.inputs.get(a.id) ?? new Set(st.findingIds);
    if (![...ids].some((id) => findingNodes.has(id))) {
      const parent = a.actionOrigin.problemId;
      links.push({
        source: problemNodes.has(parent) ? 'prob-' + parent : 'goal',
        target: nodeId,
        dashed: true,
      });
    }
    for (const findingId of ids) {
      const source = 'finding-' + findingId;
      if (findingNodes.has(source)) links.push({ source, target: nodeId });
    }
  }

  const actNodeIds = new Set(actions.map((a) => `act-${a.id}`));
  for (const r of results) {
    const nodeId = `res-${r.id}`;
    const tone: GoalTone = r.verdict === 'Improved' ? 'done' : r.verdict === 'Regressed' ? 'warn' : 'muted';
    vertices.push({
      id: nodeId,
      kind: 'result',
      tone,
      kicker: `Result · ${r.verdict}`,
      title: r.actionTitle,
      message: r.conclusion,
      subtitle: resultPeriod(r),
      badge: r.measure ? `${r.measure.label}: ${r.measure.observed}` : r.source,
      ruleTitle: `Post-Release Outcome (${r.verdict})`,
      ruleReason: `${r.conclusion}\n\nEvidence: ${r.evidence}`,
      resultLink: { actionId: r.actionId, resultId: r.id },
    });
    const parentAct = `act-${r.actionId}`;
    const attached = actNodeIds.has(parentAct);
    links.push({ source: attached ? parentAct : 'goal', target: nodeId, dashed: !attached });
  }

  const cards = vertices.map(
    (v): MapCard => ({
      id: v.id,
      kind: v.kind,
      heading: v.kicker,
      message: v.message || v.title,
      status: [v.badge, v.subtitle].filter(Boolean).join(' · '),
      tone: v.tone,
      selection: { vertex: v.id },
      rows: [],
    })
  );
  return { vertices, cards, links };
}

export type Selection = { vertex: string } | { item: string; cardId?: string } | { move: number };
type MapRow = {
  kind: GoalNodeKind;
  label: string;
  text: string;
  tone: Tone | GoalTone;
  item: string;
};
export type MapCard = {
  id: string;
  kind: GoalNodeKind | 'move';
  heading: string;
  message?: string;
  status?: string;
  tone: MapRow['tone'];
  selection: Selection;
  rows: MapRow[];
};
type MapLink = { source: string; target: string; dashed?: boolean };

function row(item: StoryItem, status?: string): MapRow {
  const kind = item.tone === 'suggested' ? 'suggestion' : item.lane;
  const note = item.note !== status ? item.note : undefined;
  const label =
    kind === 'suggestion' && note?.startsWith('Suggested')
      ? note
      : [kind[0].toUpperCase() + kind.slice(1), note].filter(Boolean).join(' · ');
  return {
    kind,
    label,
    text: item.conclusion ? item.conclusion + '\n' + item.title : item.title,
    tone: item.tone,
    item: item.id,
  };
}

// A move owns its outputs, like a pipeline stage owns its tasks. Connect
// the producing stage to every consumer, even when a move has no outcome.
export function runMap(title: string, story: RunStory) {
  const cards: MapCard[] = [
    {
      id: 'goal',
      kind: 'goal',
      heading: 'Goal',
      message: title,
      status: story.moves.length === 1 ? '1 move' : story.moves.length + ' moves',
      tone: 'accent',
      selection: { vertex: 'goal' },
      rows: [],
    },
  ];
  const links: MapLink[] = [];
  const owner = new Map<string, string>();
  function boundary(item: StoryItem, heading: string) {
    const status = item.from
      ? 'From ' + dateLabel(item.from.at)
      : item.next
        ? 'Used ' + dateLabel(item.next.at)
        : item.note;
    const content = row(item, status);
    cards.push({
      id: item.key,
      kind: content.kind,
      heading: content.label + ' · ' + heading,
      message: content.text,
      tone: item.tone,
      status,
      selection: { item: item.id, cardId: item.key },
      rows: [],
    });
  }
  for (const item of story.before) {
    if (item.lane === 'goal') continue;
    boundary(item, 'Before this run');
    links.push({ source: 'goal', target: item.key });
    owner.set(item.key, item.key);
  }
  for (const move of story.moves) {
    const id = 'move-' + move.index;
    const rows = move.produced.map((item) => row(item, move.status));
    cards.push({
      id,
      kind: 'move',
      heading: move.title,
      message: rows.length ? undefined : move.reason,
      status: move.status,
      tone: move.tone,
      selection: { move: move.index },
      rows,
    });
    const sources = new Set(move.inputs.map((i) => owner.get(i.key) ?? 'goal'));
    if (!sources.size) sources.add('goal');
    for (const source of sources) links.push({ source, target: id });
    for (const item of move.produced) owner.set(item.key, id);
  }
  for (const item of story.after) {
    boundary(item, 'After this run');
    const edge = story.edges.find((e) => e.carry && e.to === item.key);
    links.push({ source: (edge && owner.get(edge.from)) ?? 'goal', target: item.key, dashed: true });
  }
  return { cards, links };
}

export type GoalMap = { cards: MapCard[]; links: MapLink[] };

export function layoutGoalMap({ cards, links }: GoalMap, heights?: ReadonlyMap<string, number>) {
  const g = new Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 32, ranksep: TOPOLOGY_GAP, edgesep: 18 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const card of cards) {
    g.setNode(card.id, {
      width: card.kind === 'goal' ? 272 : 344,
      // Only estimate until React Flow measures the wrapped message in the user's font.
      height: heights?.get(card.id) ?? 132 + Math.max(0, card.rows.length - 1) * 88,
    });
  }
  for (const link of links) g.setEdge(link.source, link.target);
  layout(g);
  const boxes = cards.map((card) => {
    const { x, y, width, height } = g.node(card.id);
    return {
      id: card.id,
      card,
      x: x - width / 2,
      y: y - height / 2,
      width,
      height,
      input: !!g.inEdges(card.id)?.length,
      output: !!g.outEdges(card.id)?.length,
    };
  });
  const edges = links.map(({ source, target, dashed }) => {
    const points: { x: number; y: number }[] = g.edge(source, target).points;
    return {
      id: JSON.stringify([source, target]),
      source,
      target,
      data: { dashed, points: points.length > 3 ? points.slice(1, -1) : [] },
    };
  });
  return { boxes, edges, width: g.graph().width!, height: g.graph().height! };
}
