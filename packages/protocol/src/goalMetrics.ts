import type { Goal } from './index.js';

export interface MetricTarget {
  metricLabel: string;
  baselineValue: string;
  targetValue: string;
  direction: 'higher' | 'lower';
}

export interface Measurement {
  metricLabel: string;
  value: string;
}

export interface MetricReading extends Measurement {
  firstValue: string;
  trendPoints: number[];
  at: string;
  source?: 'manual' | 'agent' | 'probe' | 'report';
}

export function metricKey(label: string) {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

const ansiPattern = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

export function stripAnsi(input: string): string {
  return input.replace(ansiPattern, '');
}

/** Parse a numeric measurement from command stdout (`{"value": 42.5}` or last finite number), ignoring ANSI escapes. */
export function parseMeasuredValue(output: string): number | undefined {
  const trimmed = stripAnsi(output).trim();
  if (!trimmed) return undefined;
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    const clean = line.trim();
    if (!clean) continue;
    if (clean.startsWith('{') && clean.endsWith('}')) {
      try {
        const parsed = JSON.parse(clean) as { value?: unknown };
        if (typeof parsed.value === 'number' && Number.isFinite(parsed.value)) return parsed.value;
      } catch {
        // fall through to numeric match
      }
    }
    const matches = clean.match(/[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi);
    if (matches?.length) {
      const value = Number(matches.at(-1));
      if (Number.isFinite(value)) return value;
    }
  }
  return undefined;
}

export function metricNumber(value: string) {
  const match = value.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return match ? Number(match[0]) : NaN;
}

export function metricTargets(goal: MetricTarget & { additionalMetrics?: MetricTarget[] }) {
  const { metricLabel, baselineValue, targetValue, direction } = goal;
  if (!metricLabel && !targetValue) return [];
  return [{ metricLabel, baselineValue, targetValue, direction }, ...(goal.additionalMetrics ?? [])];
}

// Keep measurements separate from versioned targets. A target change should
// immediately update progress without rewriting any observations.
export function goalMetrics(goal: Goal) {
  return metricTargets(goal).map((target, index) => {
    const reading = goal.metricReadings?.find(
      (r) => metricKey(r.metricLabel) === metricKey(target.metricLabel)
    );
    const currentValue = reading?.value ?? (index === 0 ? goal.currentValue : target.baselineValue);
    const baseline = target.baselineValue || reading?.firstValue || '';
    const trendPoints = reading?.trendPoints ?? (index === 0 ? goal.trendPoints : []);
    const [start, current, end] = [baseline, currentValue, target.targetValue].map(metricNumber);
    const lower = target.direction === 'lower';
    const strict = /^\s*[<>](?!=)/.test(target.targetValue);
    const reached = lower
      ? strict
        ? current < end
        : current <= end
      : strict
        ? current > end
        : current >= end;
    const progress = reached
      ? 100
      : ![start, current, end].every(Number.isFinite)
        ? undefined
        : (lower ? start <= end : start >= end)
          ? 0
          : Math.max(0, Math.min(99, Math.round(((current - start) / (end - start)) * 100)));
    return {
      ...target,
      currentValue,
      baseline,
      trendPoints,
      progress,
      reached,
      at: reading?.at,
      source: reading?.source,
    };
  });
}
