import type { RegisterServerExtension } from '../extension.js';
import { registerGoalParts } from './parts/index.js';
import { goalReferences } from './references.js';
import { registerGoalRoutes } from './routes.js';

export const registerGoals: RegisterServerExtension = ({
  app, db, git, broadcast,
}) => {
  const parts = registerGoalParts(app, db, git, () => broadcast({ type: 'state.updated' }));
  db.onGoalMeasurementsLogged = (goalId, measurements, source) => {
    parts.onGoalMeasurement(goalId, measurements, source);
  };
  app.get<{ Params: { id: string }; Querystring: { run?: string } }>('/api/goals/:id/graph', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const goal = db.getGoal(req.params.id);
    if (!goal) return reply.code(404).send({ message: 'Goal not found.' });
    const runId = typeof req.query.run === 'string' ? req.query.run : undefined;
    const graph = parts.graph(goal.id, goal.projectId, runId);
    if (!graph) return reply.code(404).send({ message: 'Archived Claim run not found.' });
    return graph;
  });
  registerGoalRoutes(
    app,
    db,
    broadcast,
    (id) => {
      parts.remove(id, true);
    },
    (goalId, measurements, source) => {
      parts.onGoalMeasurement(goalId, measurements, source);
    }
  );
  return {
    busy: () => parts.busy(),
    snapshot() {
      return {
        goals: db.listGoals(),
        investigationsEnabled: true,
        goalParts: parts.summaries(),
        workSignals: parts.signals(),
      };
    },
    references: () => goalReferences(db, parts),
    resolveInboxItem: (item, body) => parts.resolveInboxItem(item, body),
  };
};
