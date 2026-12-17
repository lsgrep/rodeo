import { splitGoalItems, workSignals } from '@rodeo/protocol';
import type { RegisterServerExtension } from '../extension.js';
import { registerProblemRoutes } from '../problemRoutes.js';
import { goalReferences } from './references.js';
import { registerGoalRoutes } from './routes.js';

export const registerGoals: RegisterServerExtension = ({
  app, db, git, orchestrator, broadcast, refreshReport,
}) => {
  const problems = registerProblemRoutes(app, db, git, orchestrator, broadcast, { refreshReport });
  registerGoalRoutes(app, db, broadcast, (id) => problems.checks.abort(id));
  return {
    busy: problems.busy,
    snapshot(solos) {
      const items = problems.list();
      return {
        goals: db.listGoals(),
        investigationsEnabled: true,
        ...splitGoalItems(items),
        goalResults: problems.results(),
        goalChecks: problems.checks.list(),
        workSignals: workSignals(items, solos, problems.operations()),
        suggestions: problems.suggestions(),
        problemTrash: problems.trash(),
        independentInvestigationSteps: true,
      };
    },
    references: () => goalReferences(db, problems),
  };
};
