import { investigationKnowledge, metricTargets, type ReferenceKind } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { registerProblemRoutes } from '../problemRoutes.js';
import type { ReferenceSource } from '../services/launchReferences.js';

export function goalReferences(
  db: Pick<RodeoDb, 'listGoals'>,
  problems: ReturnType<typeof registerProblemRoutes>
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
      for (const p of problems.list()) {
        if (!p.investigation) {
          add(
            'problem',
            p.id,
            p.title,
            () => {
              const { prompt, plan, acceptedAt } = problems.read(p.id);
              return { prompt, plan, acceptedAt };
            },
            p.projectId
          );
          continue;
        }
        const item = problems.investigation(p.id);

        add(
          p.actionOrigin ? 'action' : 'problem',
          p.id,
          p.title,
          () => {
            if (p.actionOrigin)
              return {
                source: p.actionOrigin,
                state: p.actionState,
                finding: item.actionPlans?.at(-1)?.answer,
                decision: item.rounds.at(-1)?.decision,
                effect: item.effect,
              };
            const { result, contract } = investigationKnowledge(item);
            return { status: p.investigation, result, contract, prompt: item.prompt, effect: item.effect };
          },
          p.projectId,
          p.actionOrigin ? 'Goal action' : 'Investigation'
        );
        const child = (kind: ReferenceKind, id: string, label: string, data: unknown) =>
          add(kind, p.id + '/' + id, label, () => ({ problem: p.title, data }), p.projectId, p.title);
        for (const f of p.actionOrigin ? [] : item.findings)
          if (!f.retiredAt) child(f.kind === 'direction' ? 'direction' : 'clue', f.id, f.text, f);
        const passes = item.passes ?? [];
        const start = p.actionOrigin ? passes.findIndex((pass) => pass.id === p.actionOrigin?.passId) + 1 : 0;
        for (const pass of passes.slice(start).reverse()) {
          const v = pass.verification;
          if (v || pass.observation)
            child(
              'finding',
              pass.id,
              v?.assessment?.answer || v?.conclusion || pass.observation?.label || p.title,
              { at: pass.at, verification: v, observation: pass.observation }
            );
          if (pass.route)
            child('decision', pass.id, pass.route.question || pass.route.action, {
              at: pass.at,
              route: pass.route,
              status: pass.status,
            });
        }
        item.rounds.forEach((round, index) => {
          const key = 'round-' + (index + 1);
          for (const proposal of round.proposals)
            child('proposal', key + '/' + proposal.author, proposal.strategy.name, proposal);
          if (round.review) child('review', key, 'Round ' + (index + 1) + ' · ' + p.title, round.review);
          if (round.decision) child('decision', key, round.decision.reason || p.title, round.decision);
        });
        for (const plan of item.actionPlans ?? [])
          for (const a of plan.actions)
            child('action', plan.id + '/' + a.id, a.title, { ...a, attempts: a.attempts.slice(-1) });
      }
      for (const result of problems.results?.() ?? [])
        add(
          'result',
          result.id,
          result.verdict + ' · ' + result.actionTitle,
          () => result,
          result.projectId,
          result.window?.end ?? result.at.slice(0, 10)
        );
      for (const s of problems.suggestions())
        add('suggestion', s.id, s.title, () => s, goals.find((g) => g.id === s.goalId)?.projectId);
    },
  };
}
