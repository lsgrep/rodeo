import { z } from 'zod';
import { metricKey, metricTargets, metricNumber, type Measurement, type Goal } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';

export const targetSchema = z
  .object({
    metricLabel: z.string().trim().min(1).max(300),
    baselineValue: z.string().trim().max(200).default(''),
    targetValue: z.string().trim().min(1).max(200),
    direction: z.enum(['higher', 'lower']),
  })
  .strict();

export const extraTargets = z.array(targetSchema).max(11);

export function validateTargets(first: string, additional: unknown) {
  const parsed = extraTargets.safeParse(additional ?? []);
  if (!parsed.success) fail('Use up to 12 metrics, each with a name, target and direction.', 422);
  const names = [first, ...parsed.data.map((m) => m.metricLabel)].map(metricKey);
  if (new Set(names).size !== names.length) fail('Give each metric a distinct name.', 422);
  return parsed.data.length ? parsed.data : undefined;
}

export function measuredFields(goal: Goal, input: unknown): Measurement[] {
  const obj = z.record(z.union([z.number().finite(), z.string().trim().min(1).max(200)])).safeParse(input);
  if (!obj.success) return [];
  const entries = Object.entries(obj.data);
  return metricTargets(goal).flatMap(({ metricLabel }) => {
    const hit = entries.find(([key]) => metricKey(key) === metricKey(metricLabel));
    if (!hit || !Number.isFinite(metricNumber(String(hit[1])))) return [];
    return [{ metricLabel, value: String(hit[1]) }];
  });
}

export function metricSummary(measurements: Measurement[]) {
  return measurements.map((m) => m.metricLabel + ' ' + m.value).join(' · ');
}

export function agentMeasurements(goal: Goal, text: string) {
  const match = text.match(/^\s*`?RODEO_METRICS:[ \t]*(\{[^\n]*\})/im);
  if (!match) return [];
  try {
    return measuredFields(goal, JSON.parse(match[1]));
  } catch {
    return [];
  }
}

export function metricInstructions(goal: Goal) {
  const example = Object.fromEntries(metricTargets(goal).map((m) => [m.metricLabel, '<value>']));
  return (
    'Every target must be met. Show a separate result for each. Only report metrics you actually measured. Omit unknowns. For this goal replace any single RODEO_METRIC line with one JSON line using these exact keys: RODEO_METRICS: ' +
    JSON.stringify(example)
  );
}
