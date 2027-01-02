import { uiText } from '../workspaceText';
import { agentNames, metricTargets } from '@rodeo/protocol';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Picker, projectOptions } from './Controls';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GoalSettings, type GoalFields } from './CreationSettings';
import { ChevronDown, FolderOpen, SlidersHorizontal } from 'lucide-react';
import { getDesktopBridge } from '../desktop';
import { UpgradeMentions, mentionChoices, resolveMentions } from './UpgradeMentions';
import type { Goal, ProviderId, Project, ShipCommand } from '@rodeo/protocol';
import { api } from '../api';
import { RodeoIcon } from './Icons';

export type EditorTarget = { kind: 'project' } | { kind: 'goal' } | { kind: 'rule' };

interface EditorProps {
  target: EditorTarget;
  projects: Project[];
  goals: Goal[];
  defaultProject: Project | null;
  defaultAgent: ProviderId;
  onClose: () => void;
  onSaved: (projectId?: string, goalId?:string) => void;
}

const labels = {
  project: 'Project',
  goal: 'Goal',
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
            const saved = await save((name) => String(data.get(name) ?? '').trim());
            const goalId = target.kind==='goal' && saved && typeof saved==='object' && 'goal' in saved
              ? (saved.goal as Goal).id : undefined;
            onSaved(undefined,goalId);
          } catch (err) {
            composer?.showSettings();
            setError(err instanceof Error ? err.message : uiText('Could not save changes.'));
            setSaving(false);
          }
        }}
      >
        <div className="editor-heading">
          <h3 id="editor-title">
            {composer && <RodeoIcon name="goal" size={20} />}
            {uiText('New')} {labels[target.kind]}
          </h3>
          {composer && <fieldset disabled={saving || drafting}>{composer.project}</fieldset>}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={uiText('Close')}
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
            {uiText('Cancel')}</Button>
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
    case 'goal':
      return <GoalEditor {...props} />;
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
            {uiText('Rule Title')}<Input name="title" required />
          </label>
          <label>
            {uiText('Markdown Rule')}<Textarea name="body" className="mono" rows={5} defaultValue={'- '} required />
          </label>
          <label>
            {uiText('Impact')}<Input name="impact" />
          </label>
          <p>
            {uiText('Sync separately to update files in')} <code>{repo}</code>.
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
            label: uiText('Commit & Push'),
            kind: 'git_commit_push',
            icon: 'ship',
            command: 'git commit && git push origin HEAD',
            cwd: primaryRepo,
          },
        ];
        if (value('deploy')) {
          shipCommands.push({
            id: 'deploy',
            label: uiText('Deploy'),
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
        {uiText('Project Name')}<Input name="name" required />
      </label>
      <label>
        <span className="field-label-row">
          <span>{uiText('Repository Paths · primary first, one per line')}</span>
          {getDesktopBridge() && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async (e) => {
                const folder = await getDesktopBridge()?.pickFolder();
                if (!folder) return;
                const form = e.currentTarget.form;
                const reposEl = form?.elements.namedItem('repos') as HTMLTextAreaElement | null;
                if (reposEl) {
                  const existing = reposEl.value.split('\n').map((s) => s.trim()).filter(Boolean);
                  if (!existing.includes(folder)) {
                    reposEl.value = [...existing, folder].join('\n');
                  }
                }
                const nameEl = form?.elements.namedItem('name') as HTMLInputElement | null;
                if (nameEl && !nameEl.value.trim()) {
                  const base = folder.split(/[\\/]/).filter(Boolean).at(-1);
                  if (base) nameEl.value = base;
                }
              }}
            >
              <FolderOpen size={13} />
              {uiText('Choose folder…')}
            </Button>
          )}
        </span>
        <Textarea className="mono" rows={3} name="repos" required />
        <span className="section-hint">{uiText('Rodeo detects the Git remote and branch for each path.')}</span>
      </label>
      <label>
        {uiText('GitHub Actions Remote (optional)')}<Input name="github" placeholder="owner/repo" />
      </label>
      <label>
        {uiText('Optional Deploy Command')}<Input name="deploy" className="mono" placeholder="npm run deploy" />
      </label>
    </EditorForm>
  );
}

function GoalEditor(props: EditorProps) {
  const { projects, defaultProject } = props;
  const [project, setProject] = useState(defaultProject?.id ?? '');
  const [prompt, setPrompt] = useState('');
  const [previewed, setPreviewed] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState<GoalFields>({
    metricLabel: '',
    baselineValue: '',
    targetValue: '',
    direction: 'higher',
    brief: '',
  });
  const choices = mentionChoices({ projects, goals: [], routines: [], rules: [] });
  const { selected, unresolved, hasRequest } = resolveMentions(prompt, choices);
  const projectRefs = selected.filter((c) => c.kind === 'project');
  const pinned = projectRefs[0]?.id;
  const projectId = pinned ?? project;
  const issue = unresolved
    ? 'Choose an item from the @ menu or remove the unfinished mention.'
    : projectRefs.length > 1
      ? 'Choose one project and at most one goal in that project.'
      : !projects.some((p) => p.id === projectId)
        ? 'Select a project before continuing.'
        : '';
  const request = prompt.trim();
  const needsPreview = !!request && request !== previewed;
  const preview = needsPreview || (!request && !open && !title.trim());
  const disabled = !!issue || (preview && !hasRequest);
  const showSummary = !open && !needsPreview && !!title.trim();

  async function draft() {
    if (disabled || busy || !needsPreview) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.draftDefinition('goal', request);
      if (result.kind !== 'goal') throw new Error('Unexpected draft type. Try again.');
      const { title, kind, ...fields } = result;
      setTitle(title);
      setGoal(fields);
      setPreviewed(request);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Could not prepare a preview.'));
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const name = required(title.trim(), 'a goal title');
    return api.saveGoal({
      projectId,
      title: name,
      brief: goal.brief.trim() || name,
      metricLabel: goal.targetValue.trim() ? required(goal.metricLabel.trim(), 'a metric name') : goal.metricLabel.trim(),
      baselineValue: goal.baselineValue.trim(),
      targetValue: goal.metricLabel.trim() ? required(goal.targetValue.trim(), 'a target') : '',
      additionalMetrics: goal.additionalMetrics?.map((m) => ({
        ...m,
        metricLabel: required(m.metricLabel.trim(), 'a name for every metric'),
        targetValue: required(m.targetValue.trim(), 'a target for every metric'),
      })),
      direction: goal.direction,
    });
  }
  return (
    <EditorForm
      {...props}
      onSaved={(_,goalId) => props.onSaved(projectId,goalId)}
      save={save}
      drafting={busy}
      composer={{
        action: preview ? (previewed ? 'Update preview' : 'Preview goal') : 'Create ' + labels.goal,
        disabled,
        preview,
        onPreview: draft,
        showSettings: () => setOpen(true),
        project: (
          <Picker
            label={uiText('Project')}
            name="project"
            value={projectId}
            disabled={!!pinned}
            title={pinned ? uiText('Set by your @ mention') : uiText('Project')}
            onChange={(next) => setProject(next)}
            className="compact-select"
            options={projectOptions(projects)}
          />
        ),
      }}
    >
      <div className="creation-prompt">
        <UpgradeMentions
          inputId="creation-request"
          label={uiText('What do you want to achieve?')}
          placeholder={uiText('Reach 1,500 registered users and 50 daily active users.')}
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
        <section className="creation-summary" aria-label={uiText('Preview')} aria-live="polite">
          <strong>{title}</strong>
          {!metricTargets(goal).length && <p>{uiText('You can add measurements later.')}</p>}
          {metricTargets(goal).map((metric, i) => (
            <div className="goal-metric-line preview-metric" key={i}>
              <span>{metric.metricLabel}</span>
              <strong>
                {metric.baselineValue && metric.baselineValue + ' → '}
                {metric.direction === 'higher' ? '↑' : '↓'} {metric.targetValue}
              </strong>
            </div>
          ))}
          {metricTargets(goal).some((m) => !m.baselineValue) && (
            <small>{uiText('Each missing baseline starts with its first measurement.')}</small>
          )}
          {goal.brief && goal.brief.replace(/[.!]$/, '') !== title && <p>{goal.brief}</p>}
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
          {uiText('Advanced settings')}<ChevronDown size={15} />
        </button>
        {open && (
          <div id="creation-fields">
            {needsPreview && (
              <div className="manual-option">
                <p>{uiText('Generating a preview replaces the draft fields below.')}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setTitle(title || request.split('\n')[0].slice(0, 80));
                    setGoal({ ...goal, brief: request });
                    setProject(projectId);
                    setPrompt('');
                    setPreviewed('');
                    setError('');
                  }}
                >
                  {uiText('Use text directly')}</Button>
              </div>
            )}
            <label>
              {labels.goal} {uiText('Title')}<Input name="title" required value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <GoalSettings goal={goal} setGoal={setGoal} />
          </div>
        )}
      </div>
      <p className="creation-hint">
        {preview
          ? 'Include one or more targets. Baselines are optional. Complex requests use ' + agentNames[props.defaultAgent] + '.'
          : 'Creating this goal saves a new system version.'}
      </p>
    </EditorForm>
  );
}
