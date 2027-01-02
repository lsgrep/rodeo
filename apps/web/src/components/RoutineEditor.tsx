import { useEffect, useRef, useState } from 'react';
import { ChartLine, ChevronDown, Inbox, Save, SlidersHorizontal } from 'lucide-react';
import type { Goal, Project, ProviderId, Routine } from '@rodeo/protocol';
import { api } from '../api';
import { uiText } from '../workspaceText';
import { agentOptions, Picker, projectOptions, Segments, TickBox } from './Controls';
import { RodeoIcon } from './Icons';
import { Choice, RoutineAdvanced, type FormProps } from './RoutineAdvanced';
import { messageOf } from './RoutineParts';
import { mentionChoices, resolveMentions, UpgradeMentions } from './UpgradeMentions';
import {
  draftedForm,
  emptyForm,
  isComplete,
  routineBody,
  routineForm,
  seededForm,
  type RoutineForm,
  type RoutineSeed,
} from './routineForm';
import { kindOf, metricChoices, writeSchedule, type Every, type RoutineKind } from './routineText';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

/** A routine to edit, a request to repeat, or neither for a new one. */
export type RoutineTarget = { kind: 'routine'; id?: string; seed?: RoutineSeed };

interface EditorProps {
  /** The routine to edit. Without one, the form creates it. */
  routine?: Routine;
  seed?: RoutineSeed;
  projects: Project[];
  goals: Goal[];
  defaultProject: Project | null;
  defaultAgent: ProviderId;
  close: () => void;
  saved: (routine: Routine, created: boolean) => void;
}

function startingForm({ routine, seed, projects, defaultProject, defaultAgent }: EditorProps) {
  if (routine) return routineForm(routine);
  const form = emptyForm(defaultProject?.id ?? 'all', defaultAgent);
  return seed ? seededForm(seed, projects, form) : form;
}

export function RoutineEditor(props: EditorProps) {
  const { routine, seed, projects, goals, close, saved } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState(() => startingForm(props));
  const [busy, setBusy] = useState<'filling' | 'saving'>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const described = !routine && !seed;
  const set = (next: Partial<RoutineForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setError('');
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLElement>(described ? '#routine-request' : '#routine-name')?.focus();
    return () => el.close();
  }, [described]);

  async function save() {
    if (busy || !isComplete(form)) return;
    setBusy('saving');
    setError('');
    try {
      const { routine: next } = await api.saveRoutine(routineBody(form, projects, routine));
      saved(next, !routine);
    } catch (err) {
      setError(messageOf(err));
      setBusy(undefined);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="modal definition-editor creation-editor rt-editor"
      aria-labelledby="editor-title"
      onCancel={(e) => {
        e.preventDefault();
        if (busy !== 'saving') close();
      }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="editor-heading">
          <h3 id="editor-title">
            <RodeoIcon name="routine" size={20} />
            {routine ? uiText('Edit routine') : uiText('New routine')}
          </h3>
          <fieldset disabled={!!busy}>
            <Picker
              label={uiText('Project')}
              className="compact-select"
              value={form.project}
              onChange={(project) => set({ project, goal: '', repo: '' })}
              options={[...projectOptions(projects), { value: 'all', label: uiText('All projects') }]}
            />
          </fieldset>
          <Button type="button" variant="ghost" size="sm" aria-label={uiText('Close')} disabled={busy === 'saving'} onClick={close}>
            <RodeoIcon name="close" />
          </Button>
        </div>
        <fieldset className="rt-fields" disabled={!!busy}>
          {described && (
            <Request
              form={form}
              projects={projects}
              goals={goals}
              busy={busy === 'filling'}
              setBusy={(filling) => setBusy(filling ? 'filling' : undefined)}
              set={set}
            />
          )}
          <Choice label={uiText('Name')}>
            <Input id="routine-name" aria-label={uiText('Name')} value={form.title} onChange={(e) => set({ title: e.target.value })} />
          </Choice>
          <Does form={form} set={set} keepsCi={!!routine && routine.triggerKind === 'event' && kindOf(routine) !== 'agent'} />
          <When form={form} set={set} />
          {form.does !== 'agent' && <OnFail form={form} set={set} />}
          <div className="creation-settings">
            <button type="button" aria-expanded={more} aria-controls="routine-advanced" onClick={() => setMore(!more)}>
              <SlidersHorizontal size={14} />
              {uiText('Advanced settings')}
              <ChevronDown size={15} />
            </button>
            {more && <RoutineAdvanced form={form} set={set} projects={projects} goals={goals} />}
          </div>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="editor-actions">
          <Button type="button" variant="ghost" disabled={busy === 'saving'} onClick={close}>
            {uiText('Cancel')}
          </Button>
          <Button type="submit" disabled={!!busy || !isComplete(form)} busyLabel={busy === 'saving' && uiText('Saving…')}>
            {routine ? uiText('Save') : uiText('Create routine')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** Says it in words. The agent fills in the form, and nothing is saved until the form is. */
function Request({
  form,
  set,
  projects,
  goals,
  busy,
  setBusy,
}: FormProps & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [filled, setFilled] = useState(false);
  const choices = mentionChoices({ projects, goals, routines: [], rules: [] }).filter(
    ({ kind }) => kind === 'project' || kind === 'goal'
  );
  const { selected, unresolved, hasRequest } = resolveMentions(text, choices);
  const named = selected.filter((c) => c.kind === 'project').map((c) => c.id);
  const linked = goals.filter((g) => selected.some((c) => c.kind === 'goal' && c.id === g.id));
  const places = new Set([...named, ...linked.map((g) => g.projectId)]);
  const issue = unresolved
    ? uiText('Choose an item from the @ menu or remove the unfinished mention.')
    : places.size > 1 || linked.length > 1
      ? uiText('Choose one project and at most one goal in that project.')
      : '';

  async function fill() {
    if (busy || issue || !hasRequest) return;
    setBusy(true);
    setError('');
    try {
      const draft = await api.draftDefinition('routine', text.trim());
      if (draft.kind !== 'routine') throw new Error(uiText('Could not fill in the form. Try other words.'));
      const [project = form.project] = places;
      const place = project === form.project ? {} : { project, repo: '', goal: '' };
      set(draftedForm({ ...form, ...place, ...(linked[0] && { goal: linked[0].id }) }, draft));
      setFilled(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rt-request">
      <UpgradeMentions
        inputId="routine-request"
        choices={choices}
        selected={selected}
        value={text}
        disabled={busy}
        placeholder={uiText('Say what should happen, and when. Or fill in the form.')}
        onChange={(next) => {
          setText(next);
          setError('');
          setFilled(false);
        }}
        onPreview={() => void fill()}
        composer={{
          message: '',
          label: uiText('What should happen, and when?'),
          onPaste: () => {},
          accessory: (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!!issue || !hasRequest}
              busyLabel={busy && uiText('Filling in…')}
              onClick={() => void fill()}
            >
              <RodeoIcon name="spark" size={13} /> {uiText('Fill in')}
            </Button>
          ),
        }}
      />
      {(issue || error) && <p role="alert">{issue || error}</p>}
      <span role="status" className="sr-only">
        {filled && uiText('The form is filled in. Nothing is saved yet.')}
      </span>
    </div>
  );
}

function Does({ form, set, keepsCi }: Pick<FormProps, 'form' | 'set'> & { keepsCi: boolean }) {
  // Only an agent starts when CI fails. A command that already does so keeps it.
  const choose = (does: RoutineKind) =>
    set({ does, when: form.when === 'event' && does !== 'agent' && !keepsCi ? 'manual' : form.when });
  return (
    <Choice label={uiText('Does')}>
      <Segments
        label={uiText('Does')}
        value={form.does}
        onChange={choose}
        options={[
          { value: 'command', label: uiText('Run a command'), icon: <RodeoIcon name="terminal" size={14} /> },
          { value: 'metrics', label: uiText('Read metrics'), icon: <ChartLine size={14} /> },
          { value: 'agent', label: uiText('Ask an agent'), icon: <RodeoIcon name="spark" size={14} /> },
        ]}
      />
      {form.does === 'command' && (
        <Input
          className="mono"
          aria-label={uiText('Command')}
          placeholder="npm test"
          value={form.command}
          onChange={(e) => set({ command: e.target.value })}
        />
      )}
      {form.does === 'metrics' && (
        <div className="rt-metrics">
          {metricChoices.map(([source, name, from]) => (
            <label key={source}>
              <TickBox
                label={uiText(name)}
                checked={form.sources.includes(source)}
                onChange={(on) =>
                  set({ sources: on ? [...form.sources, source] : form.sources.filter((s) => s !== source) })
                }
              />
              <span>
                {uiText(name)}
                <small>{from}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      {form.does === 'metrics' && form.project === 'all' && (
        <p role="alert">{uiText('Metrics belong to one project. Choose it above.')}</p>
      )}
      {form.does === 'agent' && (
        <Ask form={form} set={set} text={form.prompt} change={(prompt) => set({ prompt })} hint={uiText('What should the agent do?')} />
      )}
    </Choice>
  );
}

function Ask({
  form,
  set,
  text,
  change,
  hint,
}: Pick<FormProps, 'form' | 'set'> & { text: string; change: (text: string) => void; hint: string }) {
  return (
    <div className="rt-agent">
      <Picker label={uiText('Agent')} value={form.provider} onChange={(provider) => set({ provider })} options={agentOptions} />
      <Textarea
        rows={3}
        aria-label={uiText('Instruction')}
        placeholder={hint}
        value={text}
        onChange={(e) => change(e.target.value)}
      />
    </div>
  );
}

function When({ form, set }: Pick<FormProps, 'form' | 'set'>) {
  const often: Record<Every, string> = {
    hourly: uiText('Hourly'),
    daily: uiText('Daily'),
    weekdays: uiText('Weekdays'),
    weekly: uiText('Mondays'),
    custom: uiText('Custom'),
  };
  return (
    <Choice label={uiText('When')}>
      <Segments
        label={uiText('When')}
        value={form.when}
        onChange={(when) => set({ when })}
        options={[
          { value: 'manual', label: uiText('By hand'), icon: <RodeoIcon name="manual" size={14} /> },
          { value: 'schedule', label: uiText('On a schedule'), icon: <RodeoIcon name="cron" size={14} /> },
          ...(form.does === 'agent' || form.when === 'event'
            ? [{ value: 'event' as const, label: uiText('When CI fails'), icon: <RodeoIcon name="ci" size={14} /> }]
            : []),
        ]}
      />
      {form.when === 'schedule' && (
        <div className="rt-inline">
          <Picker
            label={uiText('How often')}
            value={form.every}
            onChange={(every) =>
              // A custom schedule starts from the one it replaces.
              set(every === 'custom' && form.every !== 'custom' ? { every, cron: writeSchedule(form.every, form.time) } : { every })
            }
            options={(Object.keys(often) as Every[]).map((value) => ({ value, label: often[value] }))}
          />
          {form.every === 'custom' && (
            <Input
              className="mono rt-cron"
              aria-label={uiText('Cron schedule')}
              title={uiText('Minute, hour, day, month, weekday')}
              value={form.cron}
              onChange={(e) => set({ cron: e.target.value })}
            />
          )}
          {form.every !== 'custom' && form.every !== 'hourly' && (
            <Input type="time" aria-label={uiText('Time')} value={form.time} onChange={(e) => set({ time: e.target.value })} />
          )}
        </div>
      )}
    </Choice>
  );
}

function OnFail({ form, set }: Pick<FormProps, 'form' | 'set'>) {
  return (
    <Choice label={uiText('If it fails')}>
      <Segments
        label={uiText('If it fails')}
        value={form.onFail}
        onChange={(onFail) => set({ onFail })}
        options={[
          { value: 'save', label: uiText('Just save it'), icon: <Save size={14} /> },
          { value: 'inbox', label: uiText('Tell me'), icon: <Inbox size={14} /> },
          { value: 'agent', label: uiText('Ask an agent'), icon: <RodeoIcon name="spark" size={14} /> },
        ]}
      />
      {form.onFail === 'agent' && (
        <Ask form={form} set={set} text={form.fix} change={(fix) => set({ fix })} hint={uiText('Find the cause and fix it.')} />
      )}
    </Choice>
  );
}
