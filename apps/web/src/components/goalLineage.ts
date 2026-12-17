import type { GoalGraph } from '@rodeo/protocol';

// Keep the current check and every check behind an action visible together.
// A new check must never silently move an action to a newer finding.
export function goalLineage(graph: GoalGraph, showHistory: boolean) {
  const activeRuns = new Set(graph.problems.map((p) => p.investigationIds.at(-1)));
  const pinned = new Set<string>();
  const inputs = new Map<string, Set<string>>();
  const released = new Set(graph.results.map((r) => r.observation.planId));
  for (const action of graph.actions) {
    const plans = action.plans.filter(
      (plan) => showHistory || plan === action.plans.at(-1) || released.has(plan.id)
    );
    const ids = new Set(plans.flatMap((plan) => plan.findingIds));
    for (const id of ids) pinned.add(id);
    inputs.set(action.id, ids);
  }

  const visible = new Set(pinned);
  for (const run of graph.investigations) {
    if (showHistory || activeRuns.has(run.id)) {
      for (const id of run.findingIds) visible.add(id);
    }
  }
  const investigations = graph.investigations.filter(
    (run) => showHistory || activeRuns.has(run.id) || run.findingIds.some((id) => visible.has(id))
  );
  const findings = graph.findings.filter((f) => visible.has(f.id));
  return { investigations, findings, inputs, activeRuns };
}
