import {
  actionLabels,
  materialLabels,
  progressFor,
  agentNames,
  type GoalResult,
  resultPeriod,
  type ActionPlan,
  type ActionStatus,
  type WorkRecord,
  type SupervisorPass,
} from '@rodeo/protocol';
import {
  appendComparison,
  buildDecisionGraph,
  type DecisionGraph,
  type DecisionVertex,
} from './decisionGraph';
import { decisionLabel, type State } from './decisionFlow';

export const statusText: Record<ActionStatus, string> = {
  running: 'Running',
  done: 'Done',
  waiting: 'Waiting',
  failed: 'Failed',
  blocked: 'Blocked',
  approval: 'Your turn',
  ready: 'Ready',
};
const tone: Record<ActionStatus, State> = {
  running: 'live',
  done: 'done',
  waiting: 'waiting',
  failed: 'error',
  blocked: 'partial',
  approval: 'review',
  ready: 'ready',
};
export { progressFor };
export function buildActionGraph(
  data: WorkRecord,
  plan: ActionPlan,
  pass: SupervisorPass,
  results: GoalResult[] = []
): DecisionGraph {
  const { states, linked, workId, draft } = progressFor(data, plan);
  const materials = !!draft || plan.workflow?.scope === 'materials';
  const root: DecisionVertex = {
    id: plan.id,
    pass,
    kind: 'outcome',
    caption: data.actionOrigin ? 'Source finding' : 'Finding',
    card: {
      state: plan.verified ? 'done' : 'partial',
      title: plan.verified ? 'Verified answer' : 'Partial answer',
      detail: plan.answer,
    },
  };
  const graph: DecisionGraph = { nodes: [root], edges: [] };
  const outputs = new Map<string, string>();
  for (const task of plan.actions) {
    const status = states.get(task.id)!;
    const attempt = task.attempts.at(-1);
    const provider =
      (materials && task.kind === 'evaluate' && 'owner') ||
      (task.kind === 'implement' && linked?.provider) ||
      task.agent;
    const id = plan.id + '/' + task.id;
    graph.nodes.push({
      id,
      pass,
      kind: 'task',
      task,
      caption: task.read ? decisionLabel(task.read) : (materials ? materialLabels : actionLabels)[task.kind],
      card: {
        state: attempt?.unavailable ? 'partial' : tone[status],
        title: task.title,
        by: task.read ? 'Rodeo' : provider === 'owner' ? 'You' : agentNames[provider],
        detail: attempt?.reading?.label ?? (attempt?.result || task.criterion),
      },
      badge: attempt?.unavailable
        ? 'Inconclusive'
        : attempt?.reused
          ? 'Reused'
          : attempt?.reading
            ? 'Collected'
            : statusText[status],
    });
    const number = attempt?.round;
    const round = number && data.rounds[number - 1];
    if (round && (task.kind === 'design' || task.kind === 'comparison')) {
      const tail = appendComparison(graph, graph.nodes.at(-1)!, round, number);
      outputs.set(task.id, tail.id);
    }
    if (!task.dependsOn.length) graph.edges.push({ source: root.id, target: id, relation: 'continues' });
    for (const dep of task.dependsOn)
      graph.edges.push({
        source: outputs.get(dep) ?? plan.id + '/' + dep,
        target: id,
        relation: 'continues',
      });
  }
  const decision = plan.actions.find((a) => a.kind === 'comparison' || a.kind === 'design');
  if (decision)
    for (const finding of plan.supporting ?? []) {
      const id = plan.id + '/finding/' + finding.passId;
      graph.nodes.push({
        id,
        kind: 'outcome',
        problemId: finding.problemId,
        caption: 'Related finding',
        card: {
          state: finding.verified ? 'done' : 'partial',
          title: finding.title,
          detail: finding.answer,
        },
      });
      graph.edges.push({ source: id, target: plan.id + '/' + decision.id, relation: 'cites' });
    }
  const release = plan.actions.find((a) => a.kind === 'release');
  if (release) {
    const measured = results.filter((r) => r.actionId === data.id && r.observation.planId === plan.id);
    // Link out to the contract without counting a planned observation as work or an outcome.
    if (data.actionOrigin && plan.resultPlan && !measured.length) {
      const id = 'measurement/' + plan.id;
      const released = (workId || draft) && release.attempts.at(-1)?.status === 'done';
      graph.nodes.push({
        id,
        kind: 'resultPlan',
        caption: 'Results ↗',
        card: {
          state: released ? 'ready' : 'waiting',
          title: released ? 'Awaiting first reading' : 'Measurement plan',
          detail: plan.resultPlan.title,
        },
        badge: released ? 'View plan' : 'Awaiting release',
      });
      graph.edges.push({ source: plan.id + '/' + release.id, target: id, relation: 'produces' });
    }
    for (const result of measured.reverse()) {
      const id = 'result/' + result.id;
      graph.nodes.push({
        id,
        kind: 'result',
        resultId: result.id,
        caption: 'Result · ' + resultPeriod(result),
        card: {
          state:
            result.verdict === 'Inconclusive' ? 'partial' : result.verdict === 'Regressed' ? 'error' : 'done',
          title: result.verdict,
          detail:
            (result.measure ? result.measure.label + ' · ' + result.measure.observed + ' · ' : '') +
            result.conclusion,
        },
      });
      graph.edges.push({ source: plan.id + '/' + release.id, target: id, relation: 'produces' });
    }
  }
  return graph;
}

// The action plan is rooted in the exact finding it was drafted from.
// Never join it to an unrelated later investigation.
export function buildWorkflowGraph(
  data: WorkRecord,
  pass: SupervisorPass,
  plan?: ActionPlan,
  results?: GoalResult[]
): DecisionGraph {
  if (data.actionOrigin && plan) return buildActionGraph(data, plan, pass, results);
  const graph = buildDecisionGraph(data, pass);
  if (!plan || pass.id !== plan.passId) return graph;
  const actions = buildActionGraph(data, plan, pass);
  const last = graph.nodes.at(-1)!;
  graph.edges.push({ source: last.id, target: plan.id, relation: 'continues' }, ...actions.edges);
  graph.nodes.push(...actions.nodes);
  return graph;
}
