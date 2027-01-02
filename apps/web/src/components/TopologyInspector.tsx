import { uiText } from '../workspaceText';
import type { ReactNode } from 'react';
import {
  agentName, isAcp,
  type AgentDefaults,
  type ProviderId,
  type RunProvider,
  type PipelineStage,
  type PipelineStageKind,
  type PipelineTaskProvider,
  type StageGateMode,
  type StageWorkspacePolicy,
} from '@rodeo/protocol';
import { Picker, agentOptions, type Choice } from './Controls';
import { RodeoIcon } from './Icons';
import { PipelineAgentModelPicker } from './LaunchOptions';
import { stageLocked } from './topologyLayout';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

const DEFERRED_OPTION: Choice<PipelineTaskProvider> = {
  value: 'deferred',
  get label() { return uiText('Decide Judge Later'); },
  icon: <RodeoIcon name="pauseGate" size={14} />,
  get detail() { return uiText('Pause after solutions finish so you can choose who judges.'); },
};

const WORKSPACE_POLICY_OPTIONS: { value: StageWorkspacePolicy; label: string }[] = [
  { value: 'readonly', get label() { return uiText('Read-Only Analysis'); } },
  { value: 'isolated_worktrees', get label() { return uiText('Isolated Worktrees'); } },
  { value: 'integration_worktree', get label() { return uiText('Integration Worktree'); } },
  { value: 'shared_worktree', get label() { return uiText('Shared Worktree'); } },
];

const STAGE_GATE_OPTIONS: { value: StageGateMode; label: string }[] = [
  { value: 'auto', get label() { return uiText('Auto-continue'); } },
  { value: 'pause_before', get label() { return uiText('Pause before stage'); } },
  { value: 'pause_after', get label() { return uiText('Pause after stage'); } },
];

export const STAGE_KIND_OPTIONS: { value: PipelineStageKind; label: string }[] = [
  { value: 'work', get label() { return uiText('Solve / Analyze'); } },
  { value: 'judge', get label() { return uiText('Judge / Audit'); } },
  { value: 'integrate', get label() { return uiText('Integrate'); } },
  { value: 'synthesize', get label() { return uiText('Synthesize'); } },
];

export type TopologySelection =
  | { type: 'brief' }
  | { type: 'stage'; stageId: string }
  | { type: 'task'; stageId: string; taskId: string };

export type TopologyEditor = {
  taskOptions?: Choice<RunProvider>[];
  agentDefaults?: AgentDefaults;
  agentModels?: Partial<Record<ProviderId, string[]>>;
  stages: PipelineStage[];
  objective: string;
  criteria: string[];
  checks: string[];
  availableChecks: string[];
  briefLocked: boolean;
  setObjective: (value: string) => void;
  setCriteria: (next: string[]) => void;
  setChecks: (next: string[]) => void;
  updateStage: (sIdx: number, fn: (stage: PipelineStage) => PipelineStage) => void;
  addTask: (sIdx: number) => string;
  addStage: (kind: PipelineStageKind) => string;
  removeStage: (sIdx: number) => void;
};

type PanelProps = { editor: TopologyEditor; select: (next: TopologySelection) => void };

export function TopologyInspector({
  editor,
  selection,
  select,
}: PanelProps & { selection: TopologySelection }) {
  const sIdx =
    selection.type === 'brief' ? -1 : editor.stages.findIndex((s) => s.id === selection.stageId);
  const stage = editor.stages[sIdx];
  const tIdx =
    selection.type === 'task' && stage ? stage.tasks.findIndex((t) => t.id === selection.taskId) : -1;

  return (
    <aside className="topology-inspector" aria-label={uiText('Topology details')}>
      {selection.type === 'task' && stage && tIdx >= 0 ? (
        <TaskPanel editor={editor} select={select} sIdx={sIdx} tIdx={tIdx} />
      ) : selection.type !== 'brief' && stage ? (
        <StagePanel editor={editor} select={select} sIdx={sIdx} />
      ) : (
        <BriefPanel editor={editor} />
      )}
    </aside>
  );
}

function PanelHead({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div className="topology-inspector-head">
      <span className="pipeline-eyebrow">{eyebrow}</span>
      <strong>{title}</strong>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="topology-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function BriefPanel({ editor }: { editor: TopologyEditor }) {
  const { criteria, checks } = editor;
  return (
    <>
      <PanelHead eyebrow="Brief" title={uiText('Problem statement & evaluation criteria')} />
      <Field label={uiText('Problem statement')}>
        <Textarea
          rows={4}
          value={editor.objective}
          disabled={editor.briefLocked}
          onChange={(e) => editor.setObjective(e.target.value)}
        />
      </Field>

      <div className="topology-field">
        <span>{uiText('Evaluation criteria')}</span>
        {criteria.map((crit, cIdx) => (
          <div key={cIdx} className="topology-criterion">
            <span className="mono">{cIdx + 1}.</span>
            <Textarea
              rows={3}
              className="min-h-0"
              aria-label={`Criterion ${cIdx + 1}`}
              value={crit}
              onChange={(e) =>
                editor.setCriteria(criteria.map((x, i) => (i === cIdx ? e.target.value : x)))
              }
            />
            {criteria.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove criterion ${cIdx + 1}`}
                onClick={() => editor.setCriteria(criteria.filter((_, i) => i !== cIdx))}
              >
                <RodeoIcon name="close" size={13} />
              </Button>
            )}
          </div>
        ))}
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => editor.setCriteria([...criteria, 'New acceptance criterion'])}
          >
            <RodeoIcon name="plus" size={12.5} /> {uiText('Add Criterion')}</Button>
        </div>
      </div>

      {editor.availableChecks.length > 0 && (
        <div className="topology-field">
          <span>{uiText('Automated verification checks')}</span>
          <div className="topology-pills">
            {editor.availableChecks.map((cmd) => {
              const active = checks.includes(cmd);
              return (
                <button
                  key={cmd}
                  type="button"
                  className="pipeline-pill mono"
                  data-active={active}
                  onClick={() =>
                    editor.setChecks(active ? checks.filter((c) => c !== cmd) : [...checks, cmd])
                  }
                >
                  {active ? '✓ ' : '+ '}
                  {cmd}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function StagePanel({ editor, select, sIdx }: PanelProps & { sIdx: number }) {
  const stage = editor.stages[sIdx];
  const locked = stageLocked(stage);
  const update = (fn: (s: PipelineStage) => PipelineStage) => editor.updateStage(sIdx, fn);
  return (
    <>
      <PanelHead eyebrow={`Stage ${sIdx + 1}`} title={stage.title} />
      {locked && <span className="tag-soft">{uiText('Locked (')}{stage.status})</span>}
      <Field label={uiText('Title')}>
        <Input
          value={stage.title}
          disabled={locked}
          onChange={(e) => update((s) => ({ ...s, title: e.target.value }))}
        />
      </Field>
      {!locked && (
        <>
          <Field label={uiText('Kind')}>
            <Picker
              className="compact-select"
              label={uiText('Kind')}
              value={stage.kind}
              onChange={(kind) =>
                update((s) => ({
                  ...s,
                  kind: kind as PipelineStageKind,
                  visibility:
                    kind === 'judge' ? 'blinded_anonymized' : kind === 'work' ? 'blinded' : 'upstream',
                  workspacePolicy:
                    kind === 'judge'
                      ? 'readonly'
                      : kind === 'synthesize' || kind === 'integrate'
                        ? 'integration_worktree'
                        : s.workspacePolicy,
                }))
              }
              options={STAGE_KIND_OPTIONS}
            />
          </Field>
          <Field label={uiText('Workspace')}>
            <Picker
              className="compact-select"
              label={uiText('Workspace')}
              value={stage.workspacePolicy}
              onChange={(ws) => update((s) => ({ ...s, workspacePolicy: ws as StageWorkspacePolicy }))}
              options={WORKSPACE_POLICY_OPTIONS}
            />
          </Field>
          <Field label={uiText('Gate')}>
            <Picker
              className="compact-select"
              label={uiText('Gate')}
              value={stage.gate}
              onChange={(g) => update((s) => ({ ...s, gate: g as StageGateMode }))}
              options={STAGE_GATE_OPTIONS}
            />
          </Field>
          <div className="topology-pills">
            {sIdx < editor.stages.length - 1 && (
              <button
                type="button"
                className="pipeline-pill"
                data-active={Boolean(stage.dynamicExpand)}
                onClick={() =>
                  update((s) => ({
                    ...s,
                    dynamicExpand: !s.dynamicExpand,
                    dynamicPolicy: !s.dynamicExpand ? 'pause_for_approval' : undefined,
                  }))
                }
              >
                {stage.dynamicExpand ? uiText('⚡ Dynamic Adapt On') : uiText('+ Dynamic Adapt')}
              </button>
            )}
          </div>
          <div className="topology-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                select({ type: 'task', stageId: stage.id, taskId: editor.addTask(sIdx) })
              }
            >
              <RodeoIcon name="plus" size={12.5} /> {uiText('Add Agent')}</Button>
            {editor.stages.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  editor.removeStage(sIdx);
                  select({ type: 'brief' });
                }}
              >
                <RodeoIcon name="trash" size={13} /> {uiText('Delete Stage')}</Button>
            )}
          </div>
        </>
      )}
    </>
  );
}

function TaskPanel({ editor, select, sIdx, tIdx }: PanelProps & { sIdx: number; tIdx: number }) {
  const stage = editor.stages[sIdx];
  const task = stage.tasks[tIdx];
  const options: Choice<RunProvider>[] = editor.taskOptions ?? agentOptions;
  const choice = options.find(option => option.value === task.provider);
  const reason = isAcp(task.provider) && !choice
    ? agentName(task.provider) + ' is disconnected. Connect it in System → Overview or choose another agent.'
    : choice?.disabled ? choice.detail : undefined;
  const locked = stageLocked(stage);
  const patchTask = (patch: Partial<typeof task>) =>
    editor.updateStage(sIdx, (s) => ({
      ...s,
      tasks: s.tasks.map((t, i) => (i === tIdx ? { ...t, ...patch } : t)),
    }));
  return (
    <>
      <PanelHead eyebrow={`Stage ${sIdx + 1} · Agent ${tIdx + 1}`} title={task.label} />
      <Field label={uiText('Agent & model')}>
        <PipelineAgentModelPicker
          layout="stacked"
          label={uiText('Agent')}
          disabled={locked}
          provider={(task.provider || 'claude') as PipelineTaskProvider}
          providerChoices={stage.kind === 'judge' ? [...options, DEFERRED_OPTION] : options}
          agentDefaults={editor.agentDefaults}
          agentModels={editor.agentModels}
          options={task.agentOptions}
          onProviderChange={(prov) =>
            editor.updateStage(sIdx, (s) => ({
              ...s,
              gate: prov === 'deferred' && s.gate === 'auto' ? 'pause_before' : s.gate,
              tasks: s.tasks.map((t, i) =>
                i === tIdx
                  ? {
                      ...t,
                      provider: prov,
                      agentOptions: undefined,
                      label:
                        prov === 'deferred'
                          ? uiText('Judge (Choose Later)')
                          : stage.kind === 'judge'
                            ? `${agentName(prov)} Judge`
                            : `${agentName(prov)} Contender`,
                    }
                  : t
              ),
            }))
          }
          onOptionsChange={(next) =>
            patchTask({
              agentOptions: next.model || next.effort ? next : undefined,
            })
          }
        />
      </Field>
      {reason && <p className="section-hint" role="alert">{reason}</p>}
      <Field label={uiText('Role')}>
        <Input
          value={task.label}
          disabled={locked}
          onChange={(e) => patchTask({ label: e.target.value })}
        />
      </Field>
      <Field label={uiText('Instruction')}>
        <Textarea
          rows={8}
          disabled={locked}
          value={task.instruction}
          onChange={(e) => patchTask({ instruction: e.target.value })}
          placeholder={uiText('Assigned perspective, role directive, or scope…')}
        />
      </Field>
      {stage.kind === 'work' && (
        <Field label={uiText('File scope')}>
          <Input
            disabled={locked}
            value={(task.allowedPaths || []).join(', ')}
            onChange={(e) => {
              const paths = e.target.value
                .split(',')
                .map((p) => p.trim())
                .filter(Boolean);
              patchTask({ allowedPaths: paths.length ? paths : undefined });
            }}
            placeholder={uiText('Optional globs (e.g. apps/server/**, docs/**)')}
          />
        </Field>
      )}
      {!locked && stage.tasks.length > 1 && (
        <div className="topology-actions">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              editor.updateStage(sIdx, (s) => ({
                ...s,
                tasks: s.tasks.filter((_, i) => i !== tIdx),
              }));
              select({ type: 'stage', stageId: stage.id });
            }}
          >
            <RodeoIcon name="trash" size={13} /> {uiText('Remove Agent')}</Button>
        </div>
      )}
    </>
  );
}
