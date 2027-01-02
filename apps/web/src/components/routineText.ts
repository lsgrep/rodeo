import {
  agentName,
  agentNames,
  hasCronSchedule,
  normalizeCronPreset,
  savesReadings,
  type InboxItem,
  type ReportMetric,
  type ReportSnapshot,
  type ReportSource,
  type Routine,
  type RoutineReading,
  type RunRecord,
} from '@rodeo/protocol';
import { referenceHref } from '../routing';
import { uiText } from '../workspaceText';

export type RoutineKind = 'command' | 'metrics' | 'agent';
export function kindOf({ shape }: Pick<Routine, 'shape'>): RoutineKind {
  return shape === 'command' || shape === 'metrics' ? shape : 'agent';
}

export const metricChoices: [ReportSource, string, string][] = [
  ['supabase', 'Signups', 'Supabase'],
  ['ga4', 'Users and sessions', 'GA4'],
  ['searchConsole', 'Search clicks', 'Search Console'],
  ['chatSessions', 'Sessions with chat', 'GA4'],
];

/** What the routine does, in one line. */
export function subtitle(routine: Routine) {
  if (routine.shape === 'command') return routine.checkCommand ?? '';
  if (routine.shape === 'metrics')
    return metricChoices
      .filter(([source]) => routine.reportSources?.includes(source))
      .map(([, name]) => uiText(name))
      .join(' · ');
  return routine.description || routine.promptTemplate;
}

/** Who hears about a failure. An agent routine reports its own. */
export function failText(routine: Pick<Routine, 'shape' | 'onFail' | 'provider'>) {
  if (!savesReadings(routine) || routine.onFail === 'save') return '';
  return routine.onFail === 'agent' ? agentNames[routine.provider] : uiText('Inbox');
}

const days = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const split = (cron?: string) => normalizeCronPreset(cron)?.split(/\s+/) ?? [];

function stepOf(field: string, size: number) {
  const step = field === '*' ? 1 : field === '0,30' ? 30 : Number(/^\*\/(\d+)$/.exec(field)?.[1]);
  return size % step === 0 ? String(step) : undefined;
}

function cronText(parts: string[]) {
  const [minute, hour, date, month, day] = parts;
  if (date === '*' && month === '*') {
    if (day === '*' && hour === '*') {
      if (minute === '0') return uiText('Hourly');
      const step = stepOf(minute, 60);
      if (step) return uiText('Every %@ min').replace('%@', step);
    } else if (day === '*' && minute === '0' && hour.startsWith('*')) {
      const step = stepOf(hour, 24);
      if (step) return uiText('Every %@ hours').replace('%@', step);
    }
    const name = day === '*' ? 'Daily' : day === '1-5' ? 'Weekdays' : /^[0-7]$/.test(day) && days[Number(day) % 7];
    if (name && /^\d+$/.test(minute) && /^\d+$/.test(hour))
      return uiText(name) + ' ' + Number(hour) + ':' + minute.padStart(2, '0');
  }
  return parts.join(' ');
}

export function whenText(routine: Pick<Routine, 'triggerKind' | 'cronExpr'>) {
  if (routine.triggerKind === 'manual') return uiText('By hand');
  if (routine.triggerKind === 'event') return uiText('When CI fails');
  return hasCronSchedule(routine) ? cronText(split(routine.cronExpr)) : uiText('No valid schedule');
}

export type Every = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom';
const weekdays = { daily: '*', weekdays: '1-5', weekly: '1' };

export function readSchedule(cron?: string): { every: Every; time: string } {
  const [minute, hour, date, month, day] = split(cron);
  const every = (['daily', 'weekdays', 'weekly'] as const).find((name) => weekdays[name] === day);
  if (date === '*' && month === '*') {
    if (day === '*' && hour === '*' && minute === '0') return { every: 'hourly', time: '09:00' };
    if (every && /^\d+$/.test(minute) && /^\d+$/.test(hour))
      return { every, time: hour.padStart(2, '0') + ':' + minute.padStart(2, '0') };
  }
  return { every: 'custom', time: '09:00' };
}

export function writeSchedule(every: Exclude<Every, 'custom'>, time: string) {
  if (every === 'hourly') return '0 * * * *';
  const [hour, minute] = time.split(':').map(Number);
  return [minute, hour, '*', '*', weekdays[every]].join(' ');
}

const totals: [ReportMetric, string][] = [
  ['visitors', '%@ users'],
  ['sessions', '%@ sessions'],
  ['signups', '%@ signups'],
  ['clicks', '%@ search clicks'],
  ['chatSessions', '%@ sessions with chat'],
  ['impressions', '%@ impressions'],
  ['accounts', '%@ accounts'],
];

export function resultText(routine: Pick<Routine, 'shape'>, reading: RoutineReading) {
  const failed = reading.status === 'warn';
  if (routine.shape === 'metrics') {
    if (failed) return uiText('Incomplete');
    const [metric, text] = totals.find(([name]) => reading.report?.totals[name] !== undefined) ?? [];
    if (metric && text) return uiText(text).replace('%@', reading.report!.totals[metric]!.toLocaleString());
  }
  return reading.summary.trim() || (failed ? uiText('Failed') : uiText('Completed'));
}

/** The main number, day by day. */
export function lastDays(report?: ReportSnapshot) {
  if (!report) return;
  const rows = Object.keys(report.daily).sort().map((day) => report.daily[day]);
  for (const [metric] of totals) {
    const points = rows.flatMap((row) => row[metric] ?? []);
    if (points.length > 1) return { metric, points };
  }
}

export function recentText(readings: RoutineReading[]) {
  if (!readings.length) return '';
  const good = readings.filter((r) => r.status === 'ok').length;
  return uiText('%@ of the last %@ runs went well')
    .replace('%@', String(good))
    .replace('%@', String(readings.length));
}

export const waitingItem = (reading: RoutineReading, inbox: InboxItem[]) =>
  reading.runId ? inbox.find((item) => item.runId === reading.runId) : undefined;

/** Where a result leads: to the agent that is fixing it, or to the Inbox item that waits for someone. */
export function nextStep(
  routine: Pick<Routine, 'shape'>,
  reading: RoutineReading,
  runs: RunRecord[],
  inbox: InboxItem[]
) {
  const failure = savesReadings(routine);
  const run = failure && runs.find((r) => r.id === reading.runId);
  if (run && run.status === 'running')
    return {
      text: uiText('%@ is fixing it').replace('%@', run.provider === 'shell' ? 'Rodeo' : agentName(run.provider)),
      href: referenceHref({ kind: 'run', id: run.id }),
    };
  const item = waitingItem(reading, inbox);
  return (
    item && {
      text: failure ? uiText('Fix in Inbox') : uiText('Waiting in Inbox'),
      href: referenceHref({ kind: 'inbox', id: item.id }),
    }
  );
}

/** What a CI routine has seen. The result of every other routine is in its history. */
export function routineStatus(routine: Pick<Routine, 'triggerKind' | 'enabled' | 'lastStatus'>) {
  if (routine.triggerKind !== 'event') return '';
  if (!routine.enabled) return uiText('Monitoring paused');
  // Older records also store the switch state in the result field.
  if (/^(Armed|Armed on demand|Paused|Ready|Schedule on|Schedule off)$/i.test(routine.lastStatus)) return '';
  return routine.lastStatus.replace(/^Armed at #/, 'Watching from #');
}
