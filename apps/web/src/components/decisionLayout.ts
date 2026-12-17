import { Graph, layout, type Point } from '@dagrejs/dagre';
import type { DecisionGraph, DecisionVertex } from './decisionGraph';

// Geometry is independent of the provider, action and number of steps.
function measure(node: DecisionVertex) {
  if (node.task?.read) return { width: 310, height: 88 };
  if (node.task) return { width: 264, height: 164 };
  if (node.members) return { width: 218, height: 108 };
  if (node.source?.screenshotId) return { width: 266, height: 248 };
  if (node.source?.browserSummary) return { width: 266, height: 146 };
  if (node.source) return { width: 218, height: node.source.caution ? 125 : 85 };
  if (node.tools) return { width: 204, height: node.tools.length ? 82 + node.tools.length * 25 : 98 };
  return { width: 240, height: 148 };
}

export function layoutDecisions(model: DecisionGraph, vertical = false) {
  const graph = new Graph();
  graph.setGraph({ rankdir: vertical ? 'TB' : 'LR', nodesep: 22, ranksep: 62, edgesep: 18 });
  for (const node of model.nodes) graph.setNode(node.id, measure(node));
  for (const edge of model.edges)
    graph.setEdge(edge.source, edge.target, { weight: edge.relation === 'continues' ? 3 : 1 });
  layout(graph);
  const nodes = model.nodes.map((node) => {
    const { x, y, width, height } = graph.node(node.id);
    return {
      id: node.id,
      width: width as number,
      height: height as number,
      position: { x: x - width / 2, y: y - height / 2 },
      node,
    };
  });
  const edges = model.edges.map((edge) => {
    const points: Point[] = graph.edge(edge.source, edge.target).points;
    // The first and last points are boundary intersections. React Flow knows
    // the true handle centers. Keep the intermediate ranks for long edges.
    return { ...edge, points: points.length > 3 ? points.slice(1, -1) : [] };
  });
  return { nodes, edges, width: graph.graph().width as number, height: graph.graph().height as number };
}
