import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Goal, Measurement, ServerWsMessage } from '@rodeo/protocol';
import { goalProgress, type RodeoDb } from '../db/database.js';
import { measuredFields, validateTargets } from '../services/goalMetrics.js';

export function registerGoalRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  broadcast: (message: ServerWsMessage) => void,
  onDeleteGoal?: (id: string) => void,
  onMeasured?: (goalId: string, measurements: Measurement[], source: string) => void
) {
  app.post<{
    Body: Partial<Goal> & { title: string; projectId: string };
  }>('/api/goals', async (req, reply) => {
    const now = new Date().toISOString();
    const existing = req.body.id ? db.getGoal(req.body.id) : undefined;
    if (req.body.id && !existing) return reply.code(404).send({ error: 'Goal not found' });
    if (!db.getProject(req.body.projectId))
      return reply.code(409).send({ error: 'Project unavailable. Choose another project.' });
    const id = existing?.id || `goal-${crypto.randomUUID().slice(0, 8)}`;
    const metricLabel = req.body.metricLabel?.trim() ?? existing?.metricLabel ?? (req.body.targetValue ? 'Target Metric' : '');
    if (!metricLabel && (req.body.targetValue?.trim() || req.body.additionalMetrics?.length))
      return reply.code(400).send({ message: 'Give the first metric a name.' });
    const additionalMetrics = validateTargets(metricLabel, req.body.additionalMetrics ?? existing?.additionalMetrics);
    const baseVal = req.body.baselineValue?.trim() ?? existing?.baselineValue ?? (additionalMetrics || !metricLabel ? '' : '0');
    const curVal = req.body.currentValue?.trim() || existing?.currentValue || baseVal;
    const goal: Goal = {
      id,
      projectId: req.body.projectId,
      title: req.body.title.trim(),
      brief: req.body.brief?.trim() || existing?.brief || req.body.title.trim(),
      metricLabel,
      additionalMetrics,
      metricReadings: existing?.metricReadings,
      baselineValue: baseVal,
      currentValue: curVal,
      targetValue: metricLabel ? req.body.targetValue?.trim() || existing?.targetValue || '100' : '',
      direction: req.body.direction || existing?.direction || 'higher',
      progressPct: req.body.progressPct ?? existing?.progressPct ?? 0,
      trendPoints: req.body.trendPoints || existing?.trendPoints || [],
      metricProbeCommand: req.body.metricProbeCommand ?? existing?.metricProbeCommand,
      checklist: req.body.checklist || existing?.checklist || [],
      links: req.body.links || existing?.links || [],
      status: req.body.status || existing?.status || 'active',
      routineId: req.body.routineId ?? existing?.routineId,
      ledger: req.body.ledger || existing?.ledger || [],
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    if (
      req.body.progressPct === undefined &&
      (!existing || goal.currentValue !== existing.currentValue || goal.baselineValue !== existing.baselineValue ||
        goal.targetValue !== existing.targetValue ||
        goal.direction !== existing.direction)
    ) {
      goal.progressPct = goalProgress(goal);
    }
    db.versions.commit(`${existing ? 'Updated' : 'Created'} goal · ${goal.title}`, () =>
      db.upsertGoal(goal)
    );
    broadcast({ type: 'state.updated' });
    return { goal };
  });

  app.post<{ Params: { id: string }; Body: { values: unknown } }>(
    '/api/goals/:id/measurements',
    async (req, reply) => {
      const goal = db.getGoal(req.params.id);
      if (!goal) return reply.code(404).send({ error: 'Goal not found.' });
      const values = req.body?.values;
      const measurements = measuredFields(goal, values);
      if (!measurements.length || measurements.length !== Object.keys(values as object).length)
        return reply.code(400).send({ error: 'Enter numeric values for the current metrics.' });
      db.logGoalMeasurements(goal.id, measurements);
      onMeasured?.(goal.id, measurements, 'manual');
      broadcast({ type: 'state.updated' });
      return { ok: true };
    }
  );

  app.delete<{ Params: { id: string }; Querystring: { version?: string } }>(
    '/api/goals/:id',
    async (req, reply) => {
      const goal = db.getGoal(req.params.id);
      if (!goal) return reply.code(404).send({ message: 'Goal not found.' });
      if (req.query.version !== undefined && Number(req.query.version) !== db.versions.current())
        return reply.code(409).send({ message: 'Configuration changed. Close this dialog and try again.' });
      onDeleteGoal?.(goal.id);
      db.versions.commit('Deleted goal · ' + goal.title, () => db.deleteGoal(goal.id));
      broadcast({ type: 'state.updated' });
      return { ok: true };
    }
  );

  app.post<{
    Params: { id: string };
    Body: { goalId?: string | null };
  }>('/api/runs/:id/goal', async (req, reply) => {
    const run = db.getRun(req.params.id);
    if (!run) return reply.code(404).send({ error: 'Run not found' });
    db.assignRunGoal(run.id, req.body.goalId || null);
    broadcast({ type: 'state.updated' });
    return { ok: true, run: db.getRun(run.id) };
  });

  app.post<{
    Params: { id: string };
    Body: { measuredValue: string; summary?: string; metricLabel?: string };
  }>('/api/runs/:id/metric', async (req, reply) => {
    const run = db.getRun(req.params.id);
    if (!run) return reply.code(404).send({ error: 'Run not found' });
    const goal = run.goalId ? db.getGoal(run.goalId) : undefined;
    const measurements = goal?.additionalMetrics?.length
      ? measuredFields(goal, { [req.body.metricLabel ?? '']: req.body.measuredValue }) : undefined;
    if (measurements && !measurements.length)
      return reply.code(400).send({ error: 'Select a goal metric and enter a numeric value.' });
    const now = new Date().toISOString();
    const updated = {
      ...run,
      measuredValue: req.body.measuredValue.trim(),
      outcomeSummary: req.body.summary?.trim() || run.outcomeSummary,
      updatedAt: now,
    };
    if (updated.goalId) {
      const recorded = db.recordGoalMetric(updated.goalId, {
        measurements,
        runId: updated.id,
        sessionId: updated.sessionId,
        title: updated.title,
        measuredValue: updated.measuredValue,
        prUrl: updated.prUrl,
        summary: updated.outcomeSummary,
        createdAt: now,
      });
      if (recorded?.measuredValue) updated.measuredValue = recorded.measuredValue;
      const numeric = Number(updated.measuredValue);
      const wakeMeasurements: Measurement[] | undefined =
        measurements ??
        (goal?.metricLabel && Number.isFinite(numeric)
          ? [{ metricLabel: goal.metricLabel, value: String(numeric) }]
          : undefined);
      if (wakeMeasurements?.length) {
        onMeasured?.(updated.goalId, wakeMeasurements, 'run');
      }
    }
    db.upsertRun(updated);
    broadcast({ type: 'state.updated' });
    return { ok: true, run: updated };
  });
}
