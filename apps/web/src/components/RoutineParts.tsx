import { useState } from 'react';
import { ChartLine, Check, CircleAlert, Inbox } from 'lucide-react';
import {
  hasCronSchedule,
  type InboxItem,
  type RoutineReading,
  type RoutineView,
  type RunRecord,
} from '@rodeo/protocol';
import { api } from '../api';
import { uiText } from '../workspaceText';
import { Toggle } from './Controls';
import { ProviderGlyph, RodeoIcon } from './Icons';
import { MetricsLine } from './MetricsReport';
import { kindOf, lastDays, recentText, resultText, waitingItem } from './routineText';

/** What a routine needs from the rest of the workspace. */
export interface RoutineContext {
  runs: RunRecord[];
  inbox: InboxItem[];
  refresh: () => Promise<unknown>;
  notify: (message: string) => void;
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : uiText('Something went wrong'));

export function KindIcon({ routine, size = 16 }: { routine: RoutineView; size?: number }) {
  const kind = kindOf(routine);
  if (kind === 'agent') return <ProviderGlyph provider={routine.provider} size={size} tinted />;
  return kind === 'metrics' ? <ChartLine size={size} /> : <RodeoIcon name="terminal" size={size} />;
}

/** The latest results at a glance: a line for metrics, one mark per run for everything else. */
export function Recent({ routine }: { routine: RoutineView }) {
  const report = routine.readings[0]?.report;
  if (report && lastDays(report)) return <MetricsLine report={report} />;
  const last = routine.readings.slice(0, 10).reverse();
  if (!last.length) return null;
  const label = recentText(last);
  return (
    <span className="rt-ticks" role="img" aria-label={label} title={label}>
      {last.map((r) => (
        <i key={r.id} className={r.status === 'ok' ? '' : 'bad'} />
      ))}
    </span>
  );
}

export function Outcome({
  routine,
  reading,
  inbox,
  size = 14,
}: {
  routine: RoutineView;
  reading: RoutineReading;
  inbox: InboxItem[];
  size?: number;
}) {
  const yours = kindOf(routine) === 'agent' && !!waitingItem(reading, inbox);
  const good = reading.status === 'ok';
  const Icon = yours ? Inbox : good ? Check : CircleAlert;
  const state = yours ? uiText('Waiting in Inbox') : good ? uiText('Passed') : uiText('Failed');
  return (
    <span className={'rt-state ' + (yours ? 'yours' : good ? 'ok' : 'bad')}>
      <Icon size={size} role="img" aria-label={state} />
      <span>{resultText(routine, reading)}</span>
    </span>
  );
}

/** Only what starts by itself can be switched off. */
export function AutoSwitch({
  routine,
  refresh,
  notify,
}: Pick<RoutineContext, 'refresh' | 'notify'> & { routine: RoutineView }) {
  const [busy, setBusy] = useState(false);
  if (routine.triggerKind !== 'event' && !hasCronSchedule(routine)) return null;
  return (
    <Toggle
      label={uiText('Run %@ automatically').replace('%@', () => routine.title)}
      checked={routine.enabled}
      disabled={busy}
      onChange={async () => {
        setBusy(true);
        try {
          await api.toggleRoutine(routine.id);
          await refresh();
        } catch (err) {
          notify(messageOf(err));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
