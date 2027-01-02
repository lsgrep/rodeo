import {
  savesReadings,
  type AgentRunStatus,
  type Project,
  type ReportSource,
  type RoutineView,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { reportSettings, setupNeeded } from './productReport.js';

const shown = 15;
const working = (status: AgentRunStatus) => status === 'running' || status === 'collaborating';

/** Every routine with its latest results, whatever it does. */
export function routineViews(db: RodeoDb, projects: Project[], isRunning: (id: string) => boolean): RoutineView[] {
  const routines = db.listRoutines();
  if (!routines.length) return [];
  const readingsByRoutine = db.listRecentReadingsByRoutine(shown, true);
  const runsByRoutine = db.listRecentRoutineRunsByRoutine(shown);
  const settings = new Map<string, ReturnType<typeof reportSettings>>();
  function missing(projectId: string, sources: ReportSource[]) {
    let found = settings.get(projectId);
    if (!found) {
      found = reportSettings(projectId, projects.find((p) => p.id === projectId));
      settings.set(projectId, found);
    }
    return setupNeeded(found, sources);
  }
  return routines.map((routine) => {
    if (!savesReadings(routine)) {
      const runs = runsByRoutine.get(routine.id) ?? [];
      // A run that was stopped has no result.
      const done = runs.filter((run) => !working(run.status) && run.status !== 'idle');
      return {
        ...routine,
        running: runs.some((run) => working(run.status)),
        readings: done.map((run) => ({
          id: run.id,
          routineId: routine.id,
          runId: run.id,
          summary: run.summary ?? '',
          measuredValue: run.measuredValue ?? undefined,
          status: run.status === 'error' ? 'warn' : 'ok',
          createdAt: run.createdAt,
        })),
      };
    }
    return {
      ...routine,
      readings: readingsByRoutine.get(routine.id) ?? [],
      running: isRunning(routine.id),
      setupNeeded: routine.reportSources && missing(routine.projectId, routine.reportSources),
    };
  });
}
