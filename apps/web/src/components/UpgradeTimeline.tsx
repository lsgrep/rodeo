import { uiText } from '../workspaceText';
import { useEffect, useId, useRef, useState } from 'react';
import type { UpgradeActivity } from '@rodeo/protocol';
import { ChevronDown, CircleAlert, CheckCircle2, FileText, Circle } from 'lucide-react';
import { ProviderTag } from './Icons';
import { Orbit, RunWave } from './ActivityMotion';

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

export function UpgradeTimeline({
  events,
  startedAt,
  busy,
  title = 'Upgrade activity',
  defaultExpanded = true,
}: {
  events: UpgradeActivity[];
  startedAt: number;
  busy: boolean;
  title?: string;
  defaultExpanded?: boolean;
}) {
  const uniqueId = useId();
  const feedId = title === 'Upgrade activity' ? 'upgrade-events' : uniqueId;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [elapsed, setElapsed] = useState(0);
  const feed = useRef<HTMLOListElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (!busy) return;
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [busy, startedAt]);
  useEffect(() => {
    const node = feed.current;
    if (node && expanded && following.current && (busy || defaultExpanded))
      node.scrollTop = node.scrollHeight;
  }, [events, expanded, busy, defaultExpanded]);
  const last = events.at(-1);
  const state = busy ? 'Live' : last?.kind === 'error' ? 'Stopped' : 'Complete';
  return (
    <section className="upgrade-timeline" aria-label={title}>
      <button
        className="activity-header"
        aria-expanded={expanded}
        aria-controls={feedId}
        onClick={() => setExpanded((v) => !v)}
      >
        <ChevronDown size={15} aria-hidden="true" />
        <strong>{title}</strong>
        {busy && last && title !== 'Upgrade activity' && (
          <span className="supervisor-phase" role="status">
            {last.kind === 'agent' ? uiText('Writing the draft') : last.title}
          </span>
        )}
        <span className={'activity-status ' + state.toLowerCase()}>
          {busy && !expanded && <RunWave />} {state}
        </span>
        <span className="mono">{clock(busy ? elapsed : (last?.elapsedMs ?? 0))}</span>
      </button>
      <ol
        id={feedId}
        className="activity-list"
        hidden={!expanded}
        ref={feed}
        tabIndex={0}
        aria-label={title === 'Upgrade activity' ? uiText('Upgrade steps') : title + ' steps'}
        onScroll={(e) => {
          const node = e.currentTarget;
          following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 30;
        }}
      >
        {events.map((event, index) => {
          const live = busy && index === events.length - 1;
          const Icon =
            event.kind === 'error' || event.kind === 'warning'
              ? CircleAlert
              : live
                ? Orbit
                : event.kind === 'complete'
                  ? CheckCircle2
                  : event.kind === 'evidence'
                    ? FileText
                    : Circle;
          return (
            <li
              key={event.key ?? index}
              className={'activity-event ' + event.kind + (live ? ' running' : '')}
            >
              <span className="mono">{clock(event.elapsedMs)}</span>
              <Icon size={Icon === Circle ? 9 : 14} aria-hidden="true" />
              {event.kind === 'agent' ? (
                <div>
                  <ProviderTag provider={event.provider ?? 'claude'} />
                  <p>{event.detail}</p>
                </div>
              ) : event.detail && event.kind === 'warning' && event.provider && event.title.endsWith(' could not finish') ? (
                <div>
                  <strong>{event.title}</strong>
                  <p>{event.detail}</p>
                </div>
              ) : event.detail ? (
                <details>
                  <summary>{event.title}</summary>
                  <pre>{event.detail}</pre>
                </details>
              ) : (
                <span>{event.title}</span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
