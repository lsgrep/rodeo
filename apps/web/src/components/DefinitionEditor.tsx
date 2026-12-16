import { agentNames } from '@rodeo/protocol';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Picker, projectOptions } from './Controls';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  RoutineSettings,
  emptyBlueprint,
  type RoutineFields,
} from './CreationSettings';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { UpgradeMentions, mentionChoices, resolveMentions } from './UpgradeMentions';
import type { ProviderId, Project, SearchHit, ShipCommand } from '@rodeo/protocol';
import { api } from '../api';
import { RodeoIcon } from './Icons';

export type EditorTarget =
  { kind: 'project' } | { kind: 'routine'; hit?: SearchHit } | { kind: 'rule' };

interface EditorProps {
  target: EditorTarget;
  projects: Project[];
  defaultProject: Project | null;
  defaultAgent: ProviderId;
  onClose: () => void;
  onSaved: (projectId?: string) => void;
}

const labels = {
  project: 'Project',
  routine: 'Routine',
  rule: 'Shared Rule',
};

type FieldValue = (name: string) => string;

function EditorForm({
  target,
  onClose,
  onSaved,
  save,
  children,
  drafting,
  composer,
}: Pick<EditorProps, 'target' | 'onClose' | 'onSaved'> & {
  save: (value: FieldValue) => Promise<unknown>;
  children: ReactNode;
  drafting?: boolean;
  composer?: {
    project: ReactNode;
    action: string;
    disabled: boolean;
    preview: boolean;
    onPreview: () => Promise<void>;
    showSettings: () => void;
  };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLTextAreaElement>('#creation-request')?.focus();
    return () => el.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="editor-title"
      className={'modal definition-editor' + (composer ? ' creation-editor' : '')}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form
        noValidate={!!composer}
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving || drafting || composer?.disabled) return;
          if (composer?.preview) {
            setError('');
            await composer.onPreview();
            return;
          }
          const data = new FormData(event.currentTarget);
          setError('');
          setSaving(true);
          try {
            await save((name) => String(data.get(name) ?? '').trim());
            onSaved();
          } catch (err) {
            composer?.showSettings();
            setError(err instanceof Error ? err.message : 'Could not save changes.');
            setSaving(false);
          }
        }}
      >
        <div className="editor-heading">
          <h3 id="editor-title">
            {composer && <RodeoIcon name="routine" size={20} />}
            New {labels[target.kind]}
          </h3>
          {composer && <fieldset disabled={saving || drafting}>{composer.project}</fieldset>}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Close"
            disabled={saving}
            onClick={onClose}
          >
            <RodeoIcon name="close" />
          </Button>
        </div>
        <fieldset disabled={saving || drafting} onChange={() => setError('')}>
          {children}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="editor-actions">
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="default"
            disabled={composer?.disabled}
            busyLabel={saving ? 'Saving…' : drafting && 'Drafting…'}
          >
            {composer?.preview && <RodeoIcon name="spark" size={14} />}
            {composer?.action ?? `Create ${labels[target.kind]}`}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function required(value: string, label: string) {
  if (!value) throw new Error(`Enter ${label}.`);
  return value;
}

export function DefinitionEditor(props: EditorProps) {
  const { target, defaultProject } = props;
  switch (target.kind) {
    case 'routine':
      return (
        <CreationEditor
          {...props}
          kind={target.kind}
          hit={target.hit}
        />
      );
    case 'project':
      return <ProjectEditor {...props} />;
    case 'rule': {
      const repo = defaultProject?.primaryRepo;
      return (
        <EditorForm
          {...props}
          save={(value) => {
            const body = {
              title: required(value('title'), 'a rule title'),
              ruleContent: required(value('body'), 'a rule'),
              impact: value('impact'),
            };
            return api.createRule({ ...body, targetRepo: repo });
          }}
        >
          <label>
            Rule Title
            <Input name="title" required />
          </label>
          <label>
            Markdown Rule
            <Textarea name="body" className="mono" rows={5} defaultValue={'- '} required />
          </label>
          <label>
            Impact
            <Input name="impact" />
          </label>
          <p>
            Sync separately to update files in <code>{repo}</code>.
          </p>
        </EditorForm>
      );
    }
  }
}

function ProjectEditor(props: EditorProps) {
  return (
    <EditorForm
      {...props}
      save={(value) => {
        const paths = [
          ...new Set(
            value('repos')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
          ),
        ];
        const primaryRepo = required(paths[0], 'at least one repository path');
        const shipCommands: ShipCommand[] = [
          {
            id: 'commit-push',
            label: 'Commit & Push',
            kind: 'git_commit_push',
            icon: 'ship',
            command: 'git commit && git push origin HEAD',
            cwd: primaryRepo,
          },
        ];
        if (value('deploy')) {
          shipCommands.push({
            id: 'deploy',
            label: 'Deploy',
            icon: 'deploy',
            kind: 'shell',
            command: value('deploy'),
            cwd: primaryRepo,
          });
        }
        const githubRemote = value('github');
        if (githubRemote && !/^[\w.-]+\/[\w.-]+$/.test(githubRemote)) {
          throw new Error('Enter the GitHub remote as owner/repo.');
        }
        return api.saveProject({
          name: required(value('name'), 'a project name'),
          primaryRepo,
          repos: paths,
          githubRemote,
          shipCommands,
        });
      }}
    >
      <label>
        Project Name
        <Input name="name" required />
      </label>
      <label>
        Repository Paths · primary first, one per line
        <Textarea className="mono" rows={3} name="repos" required />
      </label>
      <label>
        GitHub Remote
        <Input name="github" placeholder="owner/repo" />
      </label>
      <label>
        Optional Deploy Command
        <Input name="deploy" className="mono" placeholder="npm run deploy" />
      </label>
    </EditorForm>
  );
}

function describeTrigger(routine: RoutineFields) {
  switch (routine.triggerKind) {
    case 'manual':
      return 'On demand';
    case 'event':
      return 'When GitHub CI fails';
    case 'check':
      return 'When the shell check fails';
    case 'schedule': {
      const cron = routine.cronExpr?.trim() || '';
      const parts = cron.match(/^(\d+)\s+(\d+)\s+\*\s+\*\s+(\*|1-5|[0-7])$/);
      if (!parts) return cron || 'No schedule';
      const [, minute, hour, day] = parts;
      const days =
        day === '*'
          ? 'Daily'
          : day === '1-5'
            ? 'Weekdays'
            : ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][
                Number(day) % 7
              ];
      return days + ' at ' + hour.padStart(2, '0') + ':' + minute.padStart(2, '0') + ' local time';
    }
  }
}

function CreationEditor(props: EditorProps & { kind: 'routine'; hit?: SearchHit }) {
  const { projects, defaultProject, kind, hit } = props;
  const matched =
    hit?.cwd &&
    projects.find((p) =>
      p.repos.some((repo) => hit.cwd === repo || hit.cwd?.startsWith(repo + '/'))
    );
  const [project, setProject] = useState((matched || defaultProject)?.id ?? 'all');
  const [targetRepo, setTargetRepo] = useState('');
  const [prompt, setPrompt] = useState(hit?.subtitle || hit?.title || '');
  const [previewed, setPreviewed] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [title, setTitle] = useState(hit?.title.slice(0, 60) ?? '');
  const [routine, setRoutine] = useState<RoutineFields>({
    triggerKind: 'schedule',
    cronExpr: '0 9 * * 1-5',
    catchUpOnWake: true,
    shape: 'prompt',
    provider: props.defaultAgent,
    workspaceMode: 'worktree',
    gateMode: 'worktree_inbox',
    promptTemplate: hit?.subtitle || hit?.title || '',
  });
  const [blueprint, setBlueprint] = useState(emptyBlueprint);
  const choices = mentionChoices({
    projects,
    routines: [],
    rules: [],
    savedChecks: [],
  });
  const { selected, unresolved, hasRequest } = resolveMentions(prompt, choices);
  const projectRefs = selected.filter((c) => c.kind === 'project');
  const pinned = projectRefs[0]?.id;
  const projectId = pinned ?? project;
  const currentProject = projects.find((p) => p.id === projectId);
  const repos =
    projectId === 'all'
      ? [...new Set(projects.flatMap((p) => p.repos))]
      : (currentProject?.repos ?? []);
  const repo = repos.includes(targetRepo) ? targetRepo : (currentProject?.primaryRepo ?? repos[0]);
  const issue = unresolved
    ? 'Choose an item from the @ menu or remove the unfinished mention.'
    : projectRefs.length > 1
      ? 'Choose one project.'
      : !currentProject && projectId !== 'all'
        ? 'Select a project before continuing.'
        : '';
  const request = prompt.trim();
  const needsPreview = !!request && request !== previewed;
  const { triggerKind, shape } = routine;
  const savedCheck = shape === 'saved_check';
  const usesCommand = savedCheck || triggerKind === 'check';
  const preview = needsPreview || (!request && !open && !title.trim());
  const disabled = !!issue || (preview && !hasRequest);
  const showSummary = !open && !needsPreview && !!title.trim();
  const update = (changes: Partial<RoutineFields>) => setRoutine((r) => ({ ...r, ...changes }));

  async function draft() {
    if (disabled || busy || !needsPreview) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.draftDefinition(kind, request);
      if (result.kind !== kind) throw new Error('Unexpected draft type. Try again.');
      setTitle(result.title);
      const { title: _title, kind: _kind, ...fields } = result;
      update(fields);
      setPreviewed(request);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not prepare a preview.');
    } finally {
      setBusy(false);
    }
  }

  const draftBlueprint = async () => {
    setBusy(true);
    setError('');
    try {
      const draft = await api.draftRsiBlueprint({
        title,
        targetRepo: repo,
        objectiveHint: title,
      });
      setBlueprint(draft.blueprint);
      if (draft.warning) setError(draft.warning);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not draft blueprint.');
    } finally {
      setBusy(false);
    }
  };

  function save() {
    const name = required(title.trim(), 'a ' + kind + ' title');
    const checkCommand = usesCommand
      ? required(routine.checkCommand?.trim() || '', 'a shell command')
      : undefined;
    const instruction =
      shape === 'prompt'
        ? required(routine.promptTemplate.trim(), 'an instruction')
        : shape === 'blueprint'
          ? required(blueprint.objective.trim(), 'a blueprint objective')
          : checkCommand!;
    return api.saveRoutine({
      title: name,
      projectId,
      targetRepo: required(repo || '', 'a repository'),
      triggerKind,
      shape,
      provider: routine.provider,
      workspaceMode: routine.workspaceMode,
      gateMode: routine.gateMode,
      cronExpr:
        triggerKind === 'schedule'
          ? required(routine.cronExpr?.trim() || '', 'a schedule')
          : undefined,
      catchUpOnWake: triggerKind === 'schedule' ? routine.catchUpOnWake : undefined,
      checkCommand,
      description: instruction.slice(0, 180),
      promptTemplate: instruction,
      blueprint: shape === 'blueprint' ? blueprint : undefined,
    });
  }
  return (
    <EditorForm
      {...props}
      onSaved={() => props.onSaved(projectId)}
      save={save}
      drafting={busy}
      composer={{
        action: preview ? (previewed ? 'Update preview' : 'Preview ' + kind) : 'Create ' + labels[kind],
        disabled,
        preview,
        onPreview: draft,
        showSettings: () => setOpen(true),
        project: (
          <Picker
            label="Project"
            name="project"
            value={projectId}
            disabled={!!pinned}
            title={pinned ? 'Set by your @ mention' : 'Project'}
            onChange={(next) => {
              setProject(next);
              setTargetRepo('');
            }}
            className="compact-select"
            options={
              [...projectOptions(projects), { value: 'all', label: 'All projects' }]
            }
          />
        ),
      }}
    >
      <div className="creation-prompt">
        <UpgradeMentions
          inputId="creation-request"
          label="What should happen, and when?"
          placeholder={
            'Every weekday at 9 AM, have Codex review open PRs and summarize blockers in my inbox.'
          }
          choices={choices}
          selected={selected}
          value={prompt}
          disabled={busy}
          onChange={(v) => {
            setPrompt(v);
            setError('');
            if (!v.trim()) setPreviewed('');
          }}
          onPreview={() => void draft()}
        />
      </div>
      {issue && <p role="alert">{issue}</p>}
      {error && <p role="alert">{error}</p>}
      {showSummary && (
        <section className="creation-summary" aria-label="Preview" aria-live="polite">
          <strong>{title}</strong>
              <div>
                {describeTrigger(routine)}
                {triggerKind === 'schedule' && routine.catchUpOnWake ? ' · Catch up on wake' : ''}
              </div>
              <p>{repo}</p>
              {usesCommand && <pre>{routine.checkCommand}</pre>}
              {!savedCheck && (
                <>
                  <p>
                    {agentNames[routine.provider]} ·{' '}
                    {routine.workspaceMode === 'worktree' ? 'Isolated worktree' : 'In-place repo'} ·{' '}
                    {
                      {
                        auto: 'Auto',
                        worktree_inbox: 'Queue diff in inbox',
                        plan_inbox: 'Pause plan in inbox',
                      }[routine.gateMode]
                    }
                  </p>
                  <p>{shape === 'blueprint' ? blueprint.objective : routine.promptTemplate}</p>
                </>
              )}
        </section>
      )}
      <div className="creation-settings">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="creation-fields"
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontal size={14} />
          Advanced settings
          <ChevronDown size={15} />
        </button>
        {open && (
          <div id="creation-fields">
            {needsPreview && (
              <div className="manual-option">
                <p>Generating a preview replaces the draft fields below.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setTitle(title || request.split('\n')[0].slice(0, 80));
                      update({
                        promptTemplate: request,
                        triggerKind: previewed ? triggerKind : 'manual',
                      });
                    setProject(projectId);
                    setPrompt('');
                    setPreviewed('');
                    setError('');
                  }}
                >
                  Use text directly
                </Button>
              </div>
            )}
            <label>
              {labels[kind]} Title
              <Input name="title" required value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
                <label>
                  Target Repository
                  <Picker
                    value={repo}
                    onChange={(next) => setTargetRepo(next)}
                    className="mono"
                    label="Target repository"
                    title={repo}
                    options={repos.map((path) => ({
                      value: path,
                      label: path.split('/').pop() || path,
                      detail: path,
                    }))}
                  />
                </label>
                <RoutineSettings
                  routine={routine}
                  update={update}
                  title={title}
                  blueprint={blueprint}
                  setBlueprint={setBlueprint}
                  draftBlueprint={draftBlueprint}
                />
          </div>
        )}
      </div>
      <p className="creation-hint">
        {preview
          ? agentNames[props.defaultAgent] + ' drafts a preview. Nothing is saved until you create it.'
          : 'Creating this ' + kind + ' saves a new system version.'}
      </p>
    </EditorForm>
  );
}
