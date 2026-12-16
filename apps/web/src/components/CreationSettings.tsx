import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Button } from './ui/button';
import { Picker, Segments, Toggle, agentOptions, gateOptions, workspaceOptions } from './Controls';
import {
  type Routine,
  type RoutineTriggerKind,
  type RsiBlueprint,
} from '@rodeo/protocol';
import { RodeoIcon } from './Icons';

const blueprintFields = [
  ['objective', '1. Objective & Metric'],
  ['groundTruthHarvest', '2. Harvest Baseline'],
  ['traceForensics', '3. Forensics'],
  ['mutationRules', '4. Mutation Guardrails'],
  ['fitnessGates', '5. Verification Gates'],
  ['promotionGate', '6. Draft PR & Scorecard'],
] as const;

export const emptyBlueprint: RsiBlueprint = {
  objective: '',
  groundTruthHarvest: '',
  traceForensics: '',
  mutationRules: '',
  fitnessGates: '',
  promotionGate:
    'Never auto-merge or auto-deploy. Push the branch, open a Draft GitHub PR (`gh pr create --draft`), and emit Before/After Scorecard.',
};

export type RoutineFields = Pick<
  Routine,
  | 'triggerKind'
  | 'shape'
  | 'cronExpr'
  | 'catchUpOnWake'
  | 'checkCommand'
  | 'provider'
  | 'workspaceMode'
  | 'gateMode'
  | 'promptTemplate'
>;

export function RoutineSettings({
  routine,
  update,
  title,
  blueprint,
  setBlueprint,
  draftBlueprint,
}: {
  routine: RoutineFields;
  update: (fields: Partial<RoutineFields>) => void;
  title: string;
  blueprint: RsiBlueprint;
  setBlueprint: (next: RsiBlueprint) => void;
  draftBlueprint: () => Promise<void>;
}) {
  const { triggerKind, shape } = routine;
  const savedCheck = shape === 'saved_check';
  const usesCommand = savedCheck || triggerKind === 'check';
  return (
    <>
      {' '}
      <div className="editor-row">
        <label>
          Trigger
          <Picker
            name="trigger"
            value={triggerKind}
            onChange={(next) => update({ triggerKind: next as RoutineTriggerKind })}
            label="Trigger"
            options={[
              {
                value: 'event',
                label: 'GitHub CI failure',
                icon: <RodeoIcon name="ci" size={14} />,
              },
              {
                value: 'schedule',
                label: 'Cron schedule',
                icon: <RodeoIcon name="cron" size={14} />,
              },
              {
                value: 'check',
                label: 'Shell check fails',
                icon: <RodeoIcon name="check" size={14} />,
              },
              { value: 'manual', label: 'Manual', icon: <RodeoIcon name="manual" size={14} /> },
            ]}
          />
        </label>
        <label>
          Instruction Shape
          <Picker
            name="shape"
            value={shape}
            onChange={(next) => update({ shape: next as Routine['shape'] })}
            label="Instruction shape"
            options={[
              { value: 'prompt', label: 'Solo prompt' },
              { value: 'blueprint', label: '6-pillar blueprint' },
              { value: 'saved_check', label: 'Saved check snapshot' },
            ]}
          />
        </label>
      </div>
      {triggerKind === 'schedule' && (
        <div className="editor-row">
          <label>
            Cron Schedule
            <Input
              required
              name="cron"
              className="mono"
              value={routine.cronExpr ?? ''}
              onChange={(e) => update({ cronExpr: e.target.value })}
            />
          </label>
          <label className="editor-checkbox">
            <Toggle
              name="catchUp"
              label="Catch up on wake"
              checked={routine.catchUpOnWake}
              onChange={(catchUpOnWake) => update({ catchUpOnWake })}
            />
            Catch up on wake
          </label>
        </div>
      )}
      {usesCommand && (
        <label>
          {savedCheck ? 'Saved Check Command' : 'Trigger Command'}
          <Textarea
            required
            name="command"
            rows={3}
            className="mono"
            value={routine.checkCommand ?? ''}
            onChange={(e) => update({ checkCommand: e.target.value })}
          />
        </label>
      )}
      {!savedCheck && (
        <div className="editor-row">
          <label>
            Provider
            <Picker
              name="provider"
              value={routine.provider}
              onChange={(provider) => update({ provider })}
              label="Provider"
              options={agentOptions}
            />
          </label>
          <label>
            Workspace
            <Picker
              name="workspace"
              value={routine.workspaceMode}
              onChange={(next) => update({ workspaceMode: next as Routine['workspaceMode'] })}
              label="Workspace"
              options={workspaceOptions}
            />
          </label>
          <label>
            Inbox Gate
            <Picker
              name="gate"
              value={routine.gateMode}
              onChange={(next) => update({ gateMode: next as Routine['gateMode'] })}
              label="Inbox gate"
              options={gateOptions}
            />
          </label>
        </div>
      )}
      {shape === 'prompt' && (
        <label>
          Agent Instruction
          <Textarea
            name="prompt"
            rows={5}
            required
            value={routine.promptTemplate}
            onChange={(e) => update({ promptTemplate: e.target.value })}
          />
        </label>
      )}
      {shape === 'blueprint' && (
        <>
          <div className="editor-heading">
            <strong>6-Pillar Blueprint</strong>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!title.trim()}
              onClick={draftBlueprint}
            >
              <RodeoIcon name="spark" size={13} />
              Auto-Draft from Repo
            </Button>
          </div>
          <div className="editor-blueprint">
            {blueprintFields.map(([key, label]) => (
              <label key={key}>
                {label}
                <Textarea
                  rows={3}
                  value={blueprint[key]}
                  onChange={(e) => setBlueprint({ ...blueprint, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
        </>
      )}
    </>
  );
}
