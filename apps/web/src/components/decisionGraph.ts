import {
  agentNames,
  reviewedByAuthor,
  proposalKeys,
  pendingPass,
  sessionPartial,
  availableReports,
  evidenceLedger,
  teamMembers,
  type FindingAction,
  type EvidenceSource,
  type WorkRecord,
  type InvestigationRound,
  type Investigator,
  type SupervisorPass,
} from '@rodeo/protocol';
import {
  needLabels,
  decisionOutcome,
  decisionRow,
  decisionSteps,
  stepObservation,
  reviewCard,
  type Card,
} from './decisionFlow';
import { investigationNext, proposalFailure } from './investigationStatus';

export type DecisionKind =
  | 'resultPlan'
  | 'result'
  | 'task'
  | 'tools'
  | 'pivot'
  | 'action'
  | 'source'
  | 'proposal'
  | 'check'
  | 'blocker'
  | 'outcome';
export type DecisionVertex = {
  id: string;
  kind: DecisionKind;
  pass?: SupervisorPass;
  round?: number;
  page?: 'investigation' | 'review' | 'decision' | Investigator;
  card: Card;
  caption: string;
  source?: EvidenceSource;
  members?: DecisionVertex[];
  resultId?: string;
  problemId?: string;
  task?: FindingAction;
  badge?: string;
  tools?: string[];
};
export type DecisionLink = {
  source: string;
  target: string;
  relation: 'enables' | 'continues' | 'produces' | 'cites' | 'compares' | 'reviews' | 'concludes';
};
export type DecisionGraph = { nodes: DecisionVertex[]; edges: DecisionLink[] };

// A comparison belongs to the step that requested it, even when the
// reviewer subsequently asks for more evidence.
export function appendComparison(
  graph: DecisionGraph,
  parent: DecisionVertex,
  round: InvestigationRound,
  number: number
) {
  function add(page: NonNullable<DecisionVertex['page']>, kind: DecisionKind, caption: string, card: Card) {
    const node: DecisionVertex = {
      id: parent.id + ':' + page,
      pass: parent.pass,
      round: number,
      page,
      kind,
      caption,
      card,
    };
    graph.nodes.push(node);
    return node;
  }
  const completed: DecisionVertex[] = [];
  for (const agent of teamMembers(round.team)) {
    const index = round.proposals.findIndex((p) => p.author === agent);
    const proposal = round.proposals[index];
    const failure = proposalFailure(round, agent);
    const branch = add(
      agent,
      'proposal',
      proposal
        ? 'Proposal ' + proposalKeys[index] + (proposal.reusedFrom ? ' · From #' + proposal.reusedFrom : '')
        : 'Proposal',
      {
        title: agentNames[agent],
        detail:
          proposal?.strategy.name ??
          failure?.detail ??
          failure?.title ??
          (round.status === 'running' ? 'Preparing proposal' : 'No proposal returned'),
        state: proposal ? 'done' : failure || round.status !== 'running' ? 'error' : 'live',
      }
    );
    graph.edges.push({ source: parent.id, target: branch.id, relation: 'produces' });
    if (proposal) completed.push(branch);
  }
  const review = add(
    'review',
    'check',
    reviewedByAuthor(round) ? 'Author review' : 'Review',
    reviewCard(round)
  );
  for (const branch of completed)
    graph.edges.push({ source: branch.id, target: review.id, relation: 'reviews' });
  if (!completed.length) graph.edges.push({ source: parent.id, target: review.id, relation: 'continues' });
  if (!round.decision || parent.pass?.loop?.comparison === number) return review;
  const decision = add('decision', 'outcome', 'Decision', {
    title: round.decision.automatic ? 'Rodeo chose a prototype' : 'Decision recorded',
    detail: round.decision.reason,
    state: 'done',
  });
  graph.edges.push({ source: review.id, target: decision.id, relation: 'concludes' });
  return decision;
}

export function buildRunGraph(data: WorkRecord, number: number): DecisionGraph {
  const round = data.rounds[number - 1];
  const root: DecisionVertex = {
    id: 'brief',
    kind: 'action',
    page: 'investigation',
    caption: round ? 'Run #' + number : 'Problem',
    card: {
      title: data.title,
      detail: round?.focus || (data.prompt !== data.title ? data.prompt : ''),
      state: round ? 'done' : 'ready',
    },
  };
  const graph: DecisionGraph = { nodes: [root], edges: [] };
  if (round) appendComparison(graph, root, round, number);
  return graph;
}

// The execution log is the source of truth. Only the selected run contributes
// actions. A reading carried from another run is a snapshot, not a new action.
export function buildDecisionGraph(data: WorkRecord, selected: SupervisorPass): DecisionGraph {
  const nodes: DecisionVertex[] = [];
  const edges: DecisionLink[] = [];
  const readings = new Map(evidenceLedger(data).map((row) => [row.id, row]));
  const observations = new Map<string, DecisionVertex>();
  const snapshots = new Map<string, DecisionVertex>();
  const steps = decisionSteps(data, selected);
  let previous: DecisionVertex | undefined;
  let inventory: string | undefined;
  function link(from: DecisionVertex, to: DecisionVertex, relation: DecisionLink['relation']) {
    edges.push({ source: from.id, target: to.id, relation });
  }

  for (const pass of steps) {
    const { loop, route, verification } = pass;
    const observation = stepObservation(data, pass);
    const { action, result } = decisionRow(data, pass);
    const step = loop ? 'Step ' + loop.step : 'Single step';
    const round = loop?.comparison ? data.rounds[loop.comparison - 1] : undefined;
    const reconciliation = verification?.reconciliation;
    function add(kind: DecisionKind, caption: string, card: Card, key = '') {
      const node: DecisionVertex = { id: [pass.id, kind, key].join(':'), pass, kind, card, caption };
      nodes.push(node);
      return node;
    }
    function evidence(source: EvidenceSource, fresh: boolean) {
      const row = !fresh && readings.get(source.id);
      const original = row && observations.get(row.pass.id);
      if (original && original.source?.text === source.text && original.source.label === source.label) {
        original.caption = original.pass?.loop?.session
          ? source.id + ' · Cited'
          : original.source.id + ' · Reused as ' + source.id;
        return original;
      }
      // Local IDs can point at a different snapshot on the next step.
      const key = JSON.stringify([
        source.id,
        source.kind,
        source.entryId,
        source.label,
        source.text,
        source.caution,
      ]);
      const existing = !fresh && snapshots.get(key);
      if (existing) return existing;
      const node = add(
        'source',
        source.id + ' · ' + (fresh ? 'New reading' : source.kind),
        {
          title: source.label,
          detail: source.caution ?? source.browserSummary ?? '',
          state: source.caution || source.kind === 'context' ? 'partial' : 'done',
        },
        source.id
      );
      node.source = source;
      if (fresh) observations.set(pass.id, node);
      else snapshots.set(key, node);
      return node;
    }

    if (loop?.pivot) {
      const pivot = add('pivot', step, {
        title: previous && previous.pass?.provider !== pass.provider ? 'Agent changed' : 'Strategy changed',
        state: 'review',
        by: agentNames[pass.provider],
        detail: loop.pivot,
      });
      if (previous) link(previous, pivot, 'continues');
      previous = pivot;
    }
    const move = add('action', step, {
      ...action,
      detail:
        route?.action === 'browser'
          ? [route.argument, route.question].join(' · ')
          : loop?.session && route?.action === 'answer'
            ? route.claim
            : route?.question || action.detail,
      ...(route?.action === 'blocked' ? { title: 'Assess requirements' } : {}),
    });
    if (previous) link(previous, move, 'continues');
    if (loop?.tools) {
      const tools = availableReports(loop.tools);
      const signature = JSON.stringify([...tools].sort());
      if (signature !== inventory) {
        const node = add('tools', inventory === undefined ? 'Discovery' : 'Access changed', {
          state: tools.length ? 'done' : 'waiting',
          title: 'Connected reports',
          detail: tools.join(' · ') || 'No connected reports',
        });
        node.tools = tools;
        link(node, move, 'enables');
        inventory = signature;
      }
    }
    let tail = move;
    const fresh = observation && evidence(observation, true);
    if (fresh) {
      link(move, fresh, 'produces');
      tail = fresh;
    }
    if (round) {
      tail = appendComparison({ nodes, edges }, move, round, loop!.comparison!);
    } else if (verification || pass.stage === 'verify') {
      const compared = new Set(reconciliation?.sources);
      const cited = new Set(verification?.citations);
      const check = add('check', reconciliation ? 'Evidence · ' + reconciliation.status : 'Verification', {
        ...result,
        detail: reconciliation?.detail ?? result.detail,
      });
      const relation = (id: string) => (compared.has(id) ? 'compares' : 'cites');
      link(tail, check, observation && cited.has(observation.id) ? relation(observation.id) : 'continues');
      for (const source of pass.sources) {
        if (cited.has(source.id)) link(evidence(source, false), check, relation(source.id));
      }
      tail = check;
    } else if (
      (!fresh || pass.activity.at(-1)?.kind === 'warning') &&
      route?.action !== 'blocked' &&
      pass.status !== 'running'
    ) {
      const node = add('check', step, result);
      link(tail, node, 'continues');
      tail = node;
    }
    previous = tail;
    const outcome = decisionOutcome(data, pass);
    if (outcome && pass === steps.at(-1)) {
      const partial = sessionPartial(pass) && !pass.recorded;
      const blocked = loop?.outcome === 'blocked' && !pass.recorded && !partial;
      const assessment = verification?.assessment;
      const final = add(blocked ? 'blocker' : 'outcome', blocked ? 'Paused' : 'Outcome', {
        ...outcome,
        ...(blocked && (assessment || route?.action === 'blocked')
          ? {
              title: (assessment && needLabels[assessment.needs]) || 'Missing capability',
              detail: assessment?.next || route?.argument || outcome.detail,
            }
          : {}),
        ...(partial && assessment ? { title: 'Partial answer', detail: assessment.answer } : {}),
        ...(loop?.outcome === 'answer' && assessment ? { detail: assessment.answer } : {}),
      });
      link(tail, final, 'concludes');
    }
  }
  // A previous pause remains part of history even after new evidence or a plan supersedes it.
  const last = nodes.at(-1);
  if (
    last &&
    last.pass === pendingPass(data) &&
    (last.kind === 'blocker' || last.pass?.loop?.outcome === 'input')
  ) {
    const next = investigationNext(data);
    if (next?.action === 'respond') {
      last.caption = 'Your turn';
      last.card = { ...last.card, title: next.title, detail: next.detail };
    }
  }
  return { nodes, edges };
}

// Compress only interchangeable leaves. Keep each new reading, warning and
// differently used source visible. Expanding restores the original graph.
export function bundleSources(graph: DecisionGraph): DecisionGraph {
  const incoming = new Set(graph.edges.map((e) => e.target));
  const outgoing = new Map<string, DecisionLink[]>();
  for (const edge of graph.edges) {
    const links = outgoing.get(edge.source) ?? [];
    links.push(edge);
    outgoing.set(edge.source, links);
  }
  const leaves = graph.nodes.filter((n) => n.source && !n.source.caution && !incoming.has(n.id));
  if (leaves.length < 4) return graph;
  const groups = new Map<string, DecisionVertex[]>();
  for (const node of leaves) {
    const key = JSON.stringify(outgoing.get(node.id)?.map((e) => [e.target, e.relation]));
    const group = groups.get(key) ?? [];
    group.push(node);
    groups.set(key, group);
  }
  const bundles = new Map<string, DecisionVertex>();
  const hidden = new Set<string>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [first, ...others] = members;
    const links = outgoing.get(first.id)!;
    bundles.set(first.id, {
      kind: 'source',
      id: first.id + ':group',
      pass: first.pass,
      members,
      caption: links.some((e) => e.relation === 'compares') ? 'Compared sources' : 'Other citations',
      card: {
        title: members.length + ' sources · Expand',
        detail: members.map((n) => n.source!.id).join(' · '),
        state: 'done',
      },
    });
    for (const n of others) hidden.add(n.id);
  }
  if (!bundles.size) return graph;
  return {
    nodes: graph.nodes.filter((n) => !hidden.has(n.id)).map((n) => bundles.get(n.id) ?? n),
    edges: graph.edges
      .filter((e) => !hidden.has(e.source))
      .map((e) => ({ ...e, source: bundles.get(e.source)?.id ?? e.source })),
  };
}
