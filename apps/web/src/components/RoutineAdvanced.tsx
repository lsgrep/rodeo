import { useRef, useState, type ReactNode } from 'react';
import type { Goal, Project, RsiBlueprint } from '@rodeo/protocol';
import { api } from '../api';
import { uiText } from '../workspaceText';
import { gateOptions, Picker, Toggle, workspaceOptions } from './Controls';
import { RodeoIcon } from './Icons';
import { messageOf } from './RoutineParts';
import { emptyBlueprint, repoOf, type RoutineForm } from './routineForm';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';

// The first step, the objective, is the instruction above.
const steps = [
  ['groundTruthHarvest', '2. Harvest Baseline'],
  ['traceForensics', '3. Forensics'],
  ['mutationRules', '4. Mutation Guardrails'],
  ['fitnessGates', '5. Verification Gates'],
  ['promotionGate', '6. Draft PR & Scorecard'],
] as const;

export interface FormProps {
  form: RoutineForm;
  set: (next: Partial<RoutineForm>) => void;
  projects: Project[];
  goals: Goal[];
}

export function Choice({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rt-choice">
      <span className="rt-choice-label">{label}</span>
      <div>{children}</div>
    </div>
  );
}

/** Settings most routines leave alone. Each one shows only where it has an effect. */
export function RoutineAdvanced({ form, set, projects, goals }: FormProps) {
  const agent = form.does === 'agent';
  const asks = agent || form.onFail === 'agent';
  const own = projects.filter((p) => form.project === 'all' || p.id === form.project);
  const repo = repoOf(form, projects);
  const repos = [...new Set([...own.flatMap((p) => p.repos), repo])].filter(Boolean);
  const linkable = goals.filter((g) => form.project === 'all' || g.projectId === form.project);
  return (
    <div className="rt-fields" id="routine-advanced">
      {linkable.length > 0 && (
        <Choice label={uiText('Goal')}>
          <Picker
            label={uiText('Goal')}
            value={form.goal}
            onChange={(goal) => set({ goal })}
            options={[
              { value: '', label: uiText('None (standalone)') },
              ...linkable.map((g) => ({ value: g.id, label: g.title })),
            ]}
          />
        </Choice>
      )}
      {form.does !== 'metrics' && repos.length > 1 && (
        <Choice label={uiText('Repository')}>
          <Picker
            label={uiText('Repository')}
            title={repo}
            value={repo}
            onChange={(next) => set({ repo: next })}
            options={repos.map((path) => ({ value: path, label: path.split('/').pop() || path, detail: path }))}
          />
        </Choice>
      )}
      {asks && (
        <>
          <Choice label={uiText('Workspace')}>
            <Picker
              label={uiText('Workspace')}
              value={form.workspace}
              onChange={(workspace) => set({ workspace })}
              options={workspaceOptions}
            />
          </Choice>
          <Choice label={uiText('Review')}>
            <Picker label={uiText('Review')} value={form.gate} onChange={(gate) => set({ gate })} options={gateOptions} />
          </Choice>
        </>
      )}
      {form.when === 'schedule' && (
        <Choice label={uiText('Catch up on wake')}>
          <Toggle label={uiText('Catch up on wake')} checked={form.catchUp} onChange={(catchUp) => set({ catchUp })} />
        </Choice>
      )}
      {agent && <Blueprint form={form} set={set} repo={repo} />}
    </div>
  );
}

function Blueprint({ form, set, repo }: Pick<FormProps, 'form' | 'set'> & { repo: string }) {
  // Switching it off and on again keeps the text.
  const kept = useRef<RsiBlueprint>(form.blueprint ?? emptyBlueprint);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const change = (blueprint: RsiBlueprint) => {
    kept.current = blueprint;
    set({ blueprint });
  };

  async function draft() {
    setBusy(true);
    setNote('');
    try {
      const hint = form.prompt.trim() || form.title.trim();
      const { blueprint, warning } = await api.draftRsiBlueprint({ title: form.title, targetRepo: repo, goalHint: hint });
      change(blueprint);
      if (!form.prompt.trim()) set({ prompt: blueprint.objective });
      if (warning) setNote(warning);
    } catch (err) {
      setNote(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Choice label={uiText('Blueprint')}>
        <Toggle
          label={uiText('6-Pillar Blueprint')}
          checked={!!form.blueprint}
          onChange={(on) => set({ blueprint: on ? kept.current : undefined })}
        />
        {!form.blueprint && <p>{uiText('Give the agent five more steps, from the baseline to a draft pull request.')}</p>}
      </Choice>
      {form.blueprint && (
        <div className="rt-blueprint">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!form.title.trim() && !form.prompt.trim()}
            busyLabel={busy && uiText('Drafting…')}
            onClick={() => void draft()}
          >
            <RodeoIcon name="spark" size={13} /> {uiText('Auto-Draft from Repo')}
          </Button>
          {note && <p role="alert">{note}</p>}
          {steps.map(([key, label]) => (
            <label key={key}>
              {uiText(label)}
              <Textarea
                rows={2}
                value={form.blueprint![key]}
                onChange={(e) => change({ ...form.blueprint!, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
    </>
  );
}
