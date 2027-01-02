import { uiText } from '../workspaceText';
import React, { useEffect, useState } from 'react';
import type { Project, ProjectVcs } from '@rodeo/protocol';
import { api } from '../api';
import { RodeoIcon } from './Icons';

export function useProjectVcs(projects: Project[], visible: boolean) {
  const [vcs, setVcs] = useState<ProjectVcs>();
  // Snapshots replace the project objects even when no paths have changed.
  const paths = visible && projects.length ? JSON.stringify(projects.map(p => p.repos)) : '';
  useEffect(() => {
    setVcs(undefined);
    if (!paths) return;
    let sequence = 0;
    async function refresh() {
      const request = ++sequence;
      const current = await api.getProjectVcs().catch(() => ({}));
      if (sequence === request) setVcs(current);
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      sequence++;
      window.removeEventListener('focus', refresh);
    };
  }, [paths]);
  return vcs;
}

function Checkout({ info }: { info?: ProjectVcs[string] }) {
  if (!info) return <>{uiText('Checking…')}</>;
  if (info.kind !== 'git') return <>{info.kind === 'none' ? uiText('No Git repository') : uiText('Unavailable')}</>;
  const { branch, remote } = info;
  return (
    <>
      {remote?.webUrl ? (
        <a href={remote.webUrl} target="_blank" rel="noopener noreferrer" title={remote.name}>
          {remote.webUrl.replace(/^https?:\/\//, '')}
        </a>
      ) : (
        <span>{remote ? `Remote · ${remote.name}` : uiText('No remote')}</span>
      )}
      <span className="project-branch mono">
        <RodeoIcon name="branch" size={12} />
        {branch || uiText('Detached HEAD')}
      </span>
    </>
  );
}

export function ProjectRepositories({ repos, vcs }: { repos: string[]; vcs?: ProjectVcs }) {
  return (
    <div className="project-repositories">
      <h3>{uiText('Repositories (')}{repos.length})</h3>
      {repos.map(path => (
        <div key={path} className="project-repository">
          <code className="mono">{path}</code>
          <div className="project-vcs">
            <Checkout info={vcs && (vcs[path] ?? { kind: 'unavailable' })} />
          </div>
        </div>
      ))}
    </div>
  );
}
