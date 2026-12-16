import { Toggle } from './Controls';
import React, { useState } from 'react';
import { hasCronSchedule, normalizeCronPreset, type Routine } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';

export function routineStatus(rt: Routine) {
  if (rt.triggerKind === 'event' || rt.triggerKind === 'check') {
    if (!rt.enabled) return 'Monitoring paused';
  } else if (!rt.runCount) return null;

  // Older records also store the switch state in the result field.
  if (/^(Armed|Armed on demand|Paused|Ready|Schedule on|Schedule off)$/i.test(rt.lastStatus))
    return null;
  return rt.lastStatus.replace(/^Armed at #/, 'Watching from #');
}

export function RoutineTrigger({
  routine,
  toggle,
}: {
  routine: Routine;
  toggle: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  switch (routine.triggerKind) {
    case 'manual':
      return (
        <span className="tag-soft">
          <RodeoIcon name="manual" size={13} />
          Manual
        </span>
      );
    case 'event':
      return (
        <span className="tag-soft">
          <RodeoIcon name="ci" size={13} />
          GitHub CI failure
        </span>
      );
    case 'check':
      return (
        <span className="tag-soft">
          <RodeoIcon name="check" size={13} />
          {routine.checkCommand || 'Health check'}
        </span>
      );
    case 'schedule':
      if (!hasCronSchedule(routine)) {
        return (
          <span className="tag-soft">
            <RodeoIcon name="cron" size={13} />
            Set a valid cron schedule in Edit
          </span>
        );
      }
      return (
        <div className="routine-schedule">
          <span className="tag-soft">
            <RodeoIcon name="cron" size={13} />
            <code>{normalizeCronPreset(routine.cronExpr)}</code>
          </span>
          <label
            className={routine.enabled ? 'toggle-pill on' : 'toggle-pill'}
            title="Controls scheduled runs. Run Now is always available."
          >
            <Toggle
              label={'Schedule for ' + routine.title}
              checked={routine.enabled}
              disabled={busy}
              onChange={async () => {
                setBusy(true);
                try {
                  await toggle();
                } finally {
                  setBusy(false);
                }
              }}
            />
            {routine.enabled ? 'Schedule on' : 'Schedule off'}
          </label>
          {routine.enabled && routine.catchUpOnWake && <span>Catch up on wake</span>}
        </div>
      );
  }
}
