import type { LearnedRule, Routine, SavedCheckSeries } from '@rodeo/protocol';
import type { RodeoDb } from '../src/db/database.js';

// These tests exercise edits to a linked routine, check and shared rule.
export function addCheckAndRule(db: RodeoDb) {
  const project = db.listProjects(false)[0];
  const now = new Date().toISOString();
  const routine: Routine = {
    id: 'daily', title: 'Morning check', description: 'Check the workspace',
    projectId: project.id, targetRepo: project.primaryRepo, shape: 'saved_check',
    triggerKind: 'schedule', cronExpr: '0 9 * * *', catchUpOnWake: false, enabled: true,
    checkCommand: 'echo original', promptTemplate: '', provider: 'codex',
    workspaceMode: 'in-place', gateMode: 'auto', runCount: 0, lastStatus: 'Ready',
    createdAt: now, updatedAt: now,
  };
  const check: SavedCheckSeries = {
    id: 'daily-results', title: routine.title, routineId: routine.id, projectId: project.id,
    command: routine.checkCommand, entries: [], trendSummary: '',
  };
  const rule: LearnedRule = {
    id: 'testing', title: 'Testing', source: 'User', targetRepo: project.primaryRepo,
    ruleContent: '- Run the tests before committing.', targets: ['AGENTS.md'],
    impact: 'Check changes', status: 'proposed', createdAt: now,
  };
  db.versions.commit('Configure check and rule', () => {
    db.upsertRoutine(routine);
    db.upsertSavedCheckSeries(check);
    db.upsertRule(rule);
  });
  return { routine, check, rule };
}
