import { uiText } from '../workspaceText';
import React, { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import type { Project, ProjectWorktrees, WorktreeRecipe } from '@rodeo/protocol';
import { api } from '../api';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Picker, Segments, TickBox, Toggle } from './Controls';

type Repository = ProjectWorktrees['repositories'][number];

export function WorktreeRecipeEditor({ project, repo }: { project: string; repo: Repository }) {
  const [saved, setSaved] = useState(repo.recipe);
  const [enabled, setEnabled] = useState(!!saved);
  const [install, setInstall] = useState(saved ? !!saved.install : !!repo.install);
  const [commands, setCommands] = useState(saved?.commands.join('\n') ?? '');
  const [names, setNames] = useState(saved?.variables.join(', ') ?? '');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const variables = [...new Set(names.split(/[,\s]+/).filter(Boolean))];
  const recipe: WorktreeRecipe | null = enabled ? {
    install: install ? repo.install : undefined,
    commands: commands.split('\n').map(line => line.trim()).filter(Boolean),
    variables,
  } : null;
  const steps = recipe ? [recipe.install, ...recipe.commands].filter(Boolean) : [];
  const invalid = variables.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  const changed = JSON.stringify(recipe) !== JSON.stringify(saved ?? null);
  return (
    <div className="worktree-form">
      <label className="worktree-line">
        <Toggle label={uiText('Enable worktree setup')} checked={enabled} onChange={setEnabled} />
        {uiText('Set up new isolated Solo and pipeline worktrees')}</label>
      {enabled && <>
        {saved?.install && saved.install !== repo.install && (
          <p role="alert">{uiText('The saved install (')}{saved.install}{uiText(') no longer matches this repository. Review the preview and save again.')}</p>
        )}
        {repo.install ? (
          <label className="worktree-line">
            <TickBox label={uiText('Install dependencies')} checked={install} onChange={setInstall} />
            {uiText('Install dependencies from')} <code>{repo.lockfile}</code>
          </label>
        ) : <p>{repo.warning}</p>}
        <label>{uiText('Custom commands · one shell command per line')}<Textarea className="mono" value={commands} placeholder="npm run build" onChange={e => setCommands(e.target.value)} />
        </label>
        <label>{uiText('Required variables · names only')}<Input className="mono" value={names} placeholder="API_KEY, DATABASE_URL" onChange={e => setNames(e.target.value)} />
        </label>
        {invalid && <p role="alert">{uiText('Enter variable names without values.')}</p>}
        <p>{uiText('Rodeo reads values from the host first, then the repository’s .env. Only pass names the setup and agent need. Keep secrets out of commands.')}</p>
        <div className="worktree-preview">
          <strong>{uiText('Setup preview')}</strong>
          {steps.length ? <ol>{steps.map((command, i) => <li key={i}><code>{command}</code></li>)}</ol>
            : <p>{uiText('No commands selected.')}</p>}
          {!invalid && !!variables.length && <p>{uiText('Pass')} {variables.join(', ')}</p>}
        </div>
        <p>{uiText('Commands and package scripts run with your user permissions in each new checkout. Only enable this for trusted repositories.')}</p>
      </>}
      {(enabled || saved) && <div className="worktree-line">
        <ActionButton busyLabel="Saving…" disabled={!changed || (enabled && (invalid || !steps.length && !variables.length))}
          onFailure={setError} action={async () => {
            await api.saveWorktreeRecipe(project, repo.repo, recipe);
            setSaved(recipe ?? undefined);
            setError('');
            setNotice(recipe ? uiText('Saved for new worktrees and setup retries.') : uiText('Setup disabled.'));
          }}>
          {enabled ? uiText('Save recipe') : uiText('Disable setup')}
        </ActionButton>
        {error ? <p role="alert">{error}</p> : !changed && <p role="status">{notice}</p>}
      </div>}
      {!enabled && !saved && <p role="status">{uiText('Setup is off. Enable it to preview the install command and add custom steps.')}</p>}
    </div>
  );
}

export function WorktreeRetention({ project, initial }: {
  project: string; initial: ProjectWorktrees['autoCleanupDays'];
}) {
  const [saved, setSaved] = useState(initial);
  const [days, setDays] = useState(initial);
  const [message, setMessage] = useState('');
  return <div className="worktree-form">
    <strong>{uiText('Automatic cleanup')}</strong>
    <p>{uiText('Rodeo checks finished Solo worktrees hourly while running. This includes existing checkouts. After cleanup, you can read the session history but can’t resume the session.')}</p>
    <div className="worktree-line">
      <Picker label={uiText('Remove inactive worktrees')} value={days?.toString() ?? 'off'}
        options={[{ value: 'off', label: uiText('Off') }, { value: '7', label: uiText('After 7 days') },
          { value: '14', label: uiText('After 14 days') }, { value: '30', label: uiText('After 30 days') }]}
        onChange={value => {
          setDays(value === '7' ? 7 : value === '14' ? 14 : value === '30' ? 30 : null);
          setMessage('');
        }} />
      <ActionButton disabled={days === saved} busyLabel="Saving…" onFailure={setMessage} action={async () => {
        await api.setWorktreeRetention(project, days);
        setSaved(days);
        setMessage(days ? uiText('Automatic cleanup enabled.') : uiText('Automatic cleanup disabled.'));
      }}>{uiText('Save cleanup settings')}</ActionButton>
    </div>
    {message && <p role="status">{message}</p>}
  </div>;
}

function CleanupRow({ project, tree }: { project: string; tree: ProjectWorktrees['worktrees'][number] }) {
  const [result, setResult] = useState('');
  const [removed, setRemoved] = useState(false);
  return (
    <div className="worktree-row">
      <div>
        <strong>{tree.title}</strong>
        <code>{tree.branch}</code>
        <p role="status">{result || tree.reason || tree.path}</p>
      </div>
      {!removed && <ActionButton variant="outline" size="sm" disabled={!!tree.reason} busyLabel="Checking…"
        onFailure={setResult} action={async () => {
          const outcome = await api.cleanWorktree(project, tree.path);
          setRemoved(outcome.removed);
          setResult(outcome.removed ? 'Removed · branch kept' : 'Skipped · ' + outcome.reason);
        }}>{uiText('Clean up')}</ActionButton>}
    </div>
  );
}

function WorktreePanel({ project }: { project: Project }) {
  const [tab, setTab] = useState<'setup' | 'cleanup'>('setup');
  const [data, setData] = useState<ProjectWorktrees>();
  const [repo, setRepo] = useState(project.primaryRepo);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.getProjectWorktrees(project.id).then(value => {
      if (active) setData(value);
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [project.id]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">{uiText('Checking repositories…')}</p>;
  return <>
    <Segments label={uiText('Worktrees')} value={tab} onChange={setTab} options={[
      { value: 'setup', label: uiText('Setup') }, { value: 'cleanup', label: uiText('Cleanup') },
    ]} />
    <div hidden={tab !== 'setup'}>
      {data.repositories.length > 1 ?
        <Picker label={uiText('Repository')} value={repo} onChange={setRepo}
          options={data.repositories.map(r => ({ label: r.repo, value: r.repo }))} /> : <code>{repo}</code>}
      {data.repositories.map(r => (
        <div key={r.repo} hidden={r.repo !== repo}><WorktreeRecipeEditor project={project.id} repo={r} /></div>
      ))}
    </div>
    <div hidden={tab !== 'cleanup'}>
      <p>{uiText('Rodeo removes finished, clean and merged checkouts, including ignored node_modules. Branches and run history stay available.')}</p>
      <WorktreeRetention project={project.id} initial={data.autoCleanupDays} />
      {!data.worktrees.length && <p>{uiText('No Rodeo worktrees for this project.')}</p>}
      {data.worktrees.map(tree => <CleanupRow key={tree.path} tree={tree} project={project.id} />)}
    </div>
  </>;
}

export function ProjectWorktreeButton({ project }: { project: Project }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger render={<Button variant="outline" size="sm" />}>{uiText('Worktrees')}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal worktree-panel">
          <header className="worktree-line">
            <Dialog.Title>{uiText('Worktrees ·')} {project.name}</Dialog.Title>
            <Dialog.Close render={<Button variant="ghost" size="sm" />}>{uiText('Close')}</Dialog.Close>
          </header>
          <WorktreePanel project={project} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
