import { useState } from 'react';
import type { ProjectSuggestion } from '@rodeo/protocol';
import { api } from '../api';
import { formatRelativeOnly } from '../utils/time';
import { ProjectEmblemIcon, RodeoIcon } from './Icons';
import { ActionButton, Button } from './ui/button';

const collapsedCount = 5;

export function ProjectSuggestions({ suggestions, refresh, notify }: {
  suggestions: ProjectSuggestion[];
  refresh: () => Promise<unknown>;
  notify: (message: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!suggestions.length) return null;
  const shown = expanded ? suggestions : suggestions.slice(0, collapsedCount);
  return (
    <section className="project-suggestions" aria-label="Suggested projects">
      <div className="section-bar" style={{ marginTop: 0 }}>
        <div className="section-title">
          <RodeoIcon name="project" size={15} style={{ color: 'var(--accent-bright)' }} />
          <span>Suggested from your sessions ({suggestions.length})</span>
        </div>
        <span className="section-hint">Repositories with past sessions and no project yet</span>
      </div>
      <div className="project-suggestion-list">
        {shown.map((s) => (
          <div className="project-suggestion" key={s.repoPath}>
            <div className="project-suggestion-main" style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <ProjectEmblemIcon icon={s.icon} size={16} />
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span className="card-title">{s.name}</span>
                <code className="mono">{s.repoPath}</code>
              </div>
            </div>
            <span className="project-suggestion-meta">
              {s.sessionCount} sessions · {formatRelativeOnly(s.lastActiveAt)}
              {s.githubRemote && <> · {s.githubRemote}</>}
            </span>
            <div className="project-suggestion-actions">
              <ActionButton
                size="sm"
                busyLabel="Adding…"
                onFailure={notify}
                action={async () => {
                  const { project, moved } = await api.acceptProjectSuggestion(s.repoPath);
                  await refresh();
                  notify(`Added ${project.name} and moved ${moved} past ${moved === 1 ? 'run' : 'runs'} into it`);
                }}
              >
                <RodeoIcon name="plus" size={13} /> Add project
              </ActionButton>
              <ActionButton
                variant="ghost"
                size="sm"
                title="Do not suggest this repository again"
                busyLabel="…"
                onFailure={notify}
                action={async () => {
                  await api.dismissProjectSuggestion(s.repoPath);
                  await refresh();
                }}
              >
                <RodeoIcon name="close" size={13} />
              </ActionButton>
            </div>
          </div>
        ))}
      </div>
      {suggestions.length > collapsedCount && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : `Show all ${suggestions.length}`}
        </Button>
      )}
    </section>
  );
}
