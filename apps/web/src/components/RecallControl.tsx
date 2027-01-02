import React from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowRight, RefreshCw } from 'lucide-react';
import type { MemoryRevision } from '@rodeo/protocol';
import { TickBox, Toggle } from './Controls';
import { RodeoIcon } from './Icons';

export type Recall = { rows: MemoryRevision[]; pending: number };
type State = { enabled: boolean; data?: Recall; error?: string; excluded: string[] };
type Props = State & {
  open: boolean;
  busy: boolean;
  sending: boolean;
  onOpen: (open: boolean) => void;
  onEnable: (enabled: boolean) => void;
  onExclude: (ids: string[]) => void;
  onRefresh: () => void;
  onManage: () => void;
};

export function recallSummary({ enabled, data, error, excluded }: State) {
  if (!enabled) return { label: 'Memory off', tone: 'quiet', hint: 'Memory is off for this task' } as const;
  if (error) return { label: 'Memory unavailable', tone: 'warn', hint: error } as const;
  const rows = data?.rows ?? [];
  if (!rows.length) return { label: 'Memory', tone: 'quiet', hint: 'No memories match this task' } as const;
  const count = rows.filter((m) => !excluded.includes(m.id)).length;
  const label = count + (count === 1 ? ' memory' : ' memories');
  return { label, tone: count ? undefined : 'quiet', hint: label + (count === 1 ? ' goes' : ' go') + ' with this task' } as const;
}

function note({ enabled, data, error }: State) {
  if (!enabled) return 'Off for this task. Agents start without saved memories.';
  if (error) return error;
  if (!data) return 'Matching…';
  return data.rows.length
    ? 'Checked text goes to the planner and agents and stays in run history.'
    : 'No approved memories match this task.';
}

// Memory for one Quick Launch: a quiet trigger beside the model picker, with the choices in a popover.
export function RecallControl(props: Props) {
  const { enabled, data, error, excluded, sending } = props;
  const summary = recallSummary(props);
  const rows = enabled && !error ? (data?.rows ?? []) : [];
  const pending = enabled ? (data?.pending ?? 0) : 0;
  const title = summary.hint + (pending ? ' · ' + pending + ' waiting for review' : '');
  const toggle = (id: string, on: boolean) => props.onExclude(on ? excluded.filter((other) => other !== id) : [...excluded, id]);
  return (
    <Popover.Root open={props.open} onOpenChange={props.onOpen}>
      <Popover.Trigger
        className="composer-model-trigger recall-trigger"
        data-tone={summary.tone}
        data-busy={props.busy || undefined}
        title={title}
        aria-label={'Memory. ' + title}
      >
        <RodeoIcon name="rules" size={14} />
        {summary.label}
        {pending > 0 && <i aria-hidden="true" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="ui-positioner" align="end" sideOffset={6} collisionPadding={10}>
          <Popover.Popup className="recall-popup">
            <header>
              <Popover.Title>Memory</Popover.Title>
              {rows.length > 0 && <span>{rows.length - rows.filter((m) => excluded.includes(m.id)).length} of {rows.length}</span>}
              <Toggle label="Use memory for this task" checked={enabled} disabled={sending} onChange={props.onEnable} />
            </header>
            <p role={enabled && error ? 'alert' : undefined}>{note(props)}</p>
            {rows.length > 0 && (
              <ul>
                {rows.map((m) => (
                  <li key={m.id} data-off={excluded.includes(m.id) || undefined}>
                    <label>
                      <TickBox label={m.text} checked={!excluded.includes(m.id)} disabled={sending} onChange={(on) => toggle(m.id, on)} />
                      <span>{m.text}</span>
                    </label>
                    <small>
                      {m.scope === 'personal' ? 'Personal' : 'Project'} · {m.pinned ? 'Pinned' : 'Task match'}
                      {m.source?.runId && <> · <a href={'#runs/' + encodeURIComponent(m.source.runId)}>Source run</a></>}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            <footer>
              {enabled ? (
                <button type="button" disabled={sending} onClick={props.onRefresh}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {error ? 'Try again' : 'Refresh'}
                </button>
              ) : <span />}
              <button type="button" data-accent={pending > 0 || undefined} onClick={props.onManage}>
                {pending ? 'Review ' + pending + ' pending' : 'Memory settings'}
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            </footer>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
