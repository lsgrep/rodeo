import { uiText } from '../workspaceText';
import React from 'react';
import type { IntegrationId } from '@rodeo/protocol';
import { workApps, type workQueueEntries } from '../workQueue';
import { RodeoIcon } from './Icons';

export function AppsNav({ entries, active, rail = false, onSelect }: {
  entries: ReturnType<typeof workQueueEntries>;
  active?: keyof typeof workApps;
  rail?: boolean;
  onSelect: (target: IntegrationId) => void;
}) {
  if (!entries.length) return null;
  return (
    <nav aria-labelledby="apps-label">
      <div id="apps-label" className="nav-group-label">{uiText('Apps')}</div>
      {entries.map(({ id, target, count, failed, summary }) => (
        <button
          key={id}
          className={`nav-item ${active === id ? 'active' : ''}`}
          aria-current={active === id ? 'page' : undefined}
          title={rail && !summary.startsWith(workApps[id].title) ? `${workApps[id].title}: ${summary}` : summary}
          onClick={() => onSelect(target)}
        >
          <span className="nav-left">
            <RodeoIcon name={workApps[id].icon} size={16} className="nav-icon" />
            <span>{workApps[id].title}</span>
          </span>
          {count > 0 && <span className={`nav-count ${failed ? 'urgent' : ''}`}>{count}</span>}
        </button>
      ))}
    </nav>
  );
}
