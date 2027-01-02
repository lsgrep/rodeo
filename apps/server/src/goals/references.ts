import {
  metricTargets,
  type GoalPartsView,
  type GoalPartView,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { ReferenceSource } from '../services/launchReferences.js';

function collectClaimNodes(parts: GoalPartView[]): GoalPartView[] {
  return parts.flatMap((p) => [p, ...(p.children ? collectClaimNodes(p.children) : [])]);
}

export function goalReferences(
  db: Pick<RodeoDb, 'listGoals'>,
  parts?: { views(): GoalPartsView[] }
): ReferenceSource {
  const goals = db.listGoals();
  return {
    projectDetails: (id) => ({
      goals: goals.filter((g) => g.projectId === id).map((g) => g.title),
    }),
    addReferences(add) {
      for (const g of goals) {
        const metrics = metricTargets(g).map((m) => ({
          ...m,
          current:
            g.metricReadings?.find((r) => r.metricLabel === m.metricLabel)?.value ??
            (m.metricLabel === g.metricLabel ? g.currentValue : undefined),
        }));
        add(
          'goal',
          g.id,
          g.title,
          () => ({ status: g.status, brief: g.brief, metrics, checklist: g.checklist }),
          g.projectId
        );
        for (const m of metrics)
          add('metric', g.id + '/' + m.metricLabel, m.metricLabel, () => m, g.projectId, g.title);
      }
      for (const view of parts?.views() ?? []) {
        const goal = goals.find((g) => g.id === view.goalId);
        const projectId = goal?.projectId;
        const goalTitle = goal?.title ?? view.whole.title;
        if (view.status === 'refuted') {
          add(
            'finding',
            `claim:${view.goalId}/whole`,
            `${view.whole.title} (not real)`,
            () => ({
              goal: goalTitle,
              resolution: 'refuted',
              promise: view.whole.promise,
              report: view.whole.report,
              reopenIf: view.whole.reopenIf,
            }),
            projectId,
            `${goalTitle} · Refuted premise`
          );
        }
        for (const node of collectClaimNodes(view.parts)) {
          if (node.kind === 'finding' && (node.state === 'done' || node.state === 'refuted')) {
            add(
              'finding',
              `claim:${view.goalId}/${node.id}`,
              node.title,
              () => ({
                goal: goalTitle,
                resolution: node.resolution,
                promise: node.promise,
                report: node.report,
                reopenIf: node.reopenIf,
              }),
              projectId,
              `${goalTitle} · ${node.state === 'refuted' ? 'Refuted claim' : 'Verified finding'}`
            );
          } else if (node.kind !== 'finding' && node.built) {
            add(
              'action',
              `claim:${view.goalId}/${node.id}`,
              node.title,
              () => ({
                goal: goalTitle,
                state: node.state,
                promise: node.promise,
                paths: node.paths,
                files: node.files,
                report: node.report,
              }),
              projectId,
              `${goalTitle} · Claim part`
            );
          }
        }
      }
    },
  };
}
