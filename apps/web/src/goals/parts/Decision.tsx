import {
  ArrowUpRight,
  Check,
  CircleHelp,
  Clock,
  Copy,
  FileDiff,
  Flag,
  Layers,
  MessageSquarePlus,
  RefreshCw,
  Unlink,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { agentNames, type Goal } from '@rodeo/protocol';
import {
  claimFlowFor,
  claimFlows,
  defaultPartsLimit,
  recommendClaimFlow,
  type ClaimRunSummary,
  type FlowTrackRecord,
  type GoalPartsDiff,
  type GoalPartsView,
  type GoalPartView,
  type Investigator,
  type MeasureCriterion,
  type PartCheck,
  type PartQuestion,
} from '@rodeo/protocol/pro';
import { api } from '../../api';
import { LoadingScene } from '../../components/ActivityMotion';
import { Picker, Segments, type Choice } from '../../components/Controls';
import { ProviderGlyph } from '../../components/Icons';
import { DiffViewer, goalPartsDiffToSummary } from '../../components/WorkspaceDiff';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { uiText } from '../../workspaceText';
import { Turns, Words } from './fields';
import { FlowBlueprint } from './FlowBlueprint';
import { ReportMarkdown } from './ReportMarkdown';
import type { GoalPartsState } from './useGoalParts';
import { clock, fill } from './words';

export type Acting = Pick<GoalPartsState, 'send' | 'sending'>;

const icons = { you: CircleHelp, good: Check, bad: Unlink, info: RefreshCw, observe: Clock };

function Card({
  tone,
  tag,
  badge,
  title,
  children,
}: {
  tone: keyof typeof icons;
  tag: string;
  badge?: ReactNode;
  title: string;
  children: ReactNode;
}) {
  const Icon = icons[tone];
  return (
    <section className="gp-card" data-tone={tone}>
      <div className="gp-card-top">
        <span className="gp-tag">
          <Icon size={14} /> {tag}
        </span>
        {badge}
      </div>
      <strong>{title}</strong>
      {children}
    </section>
  );
}

const brief = ({ title, brief: words }: Pick<Goal, 'title' | 'brief'>) =>
  words && words !== title ? title + '\n\n' + words : title;

function formatFlowTrack(rec: FlowTrackRecord): string {
  const interventions =
    rec.meanInterventions !== undefined && rec.meanInterventions > 0
      ? ` · avg ${rec.meanInterventions} interventions`
      : '';
  return `${rec.verified}/${rec.runs} verified · avg ${rec.meanTurns} turns${interventions}`;
}

function buildFlowChoices(trackRecords?: FlowTrackRecord[]): readonly Choice[] {
  return claimFlows.map((f) => {
    const rec = trackRecords?.find((t) => t.flowKey === f.key && t.runs > 0);
    const stat = rec ? `${formatFlowTrack(rec)} — ` : '';
    return {
      value: f.key,
      label: f.name,
      detail: stat + f.summary,
    };
  });
}

function finiteOrEmpty(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.replace(/[^0-9.+-eE]/g, '');
  const n = Number(cleaned);
  return cleaned && Number.isFinite(n) ? String(n) : '';
}

function flowRoadmap(flowKey: string): { title: string; detail: string }[] {
  switch (flowKey) {
    case 'direct-verify':
      return [
        {
          title: uiText('Build in an isolated container'),
          detail: uiText('One agent builds the full deliverable without touching your checkout.'),
        },
        {
          title: uiText('Independent cross-vendor check'),
          detail: uiText('A second vendor runs checks and verifies the diff; splits only if direct build fails.'),
        },
        {
          title: uiText('Review diff & accept'),
          detail: uiText('Stops for your review before saving a branch in your project.'),
        },
      ];
    case 'compete-select':
      return [
        {
          title: uiText('Run parallel candidates'),
          detail: uiText('Distinct agents build competing solutions in isolated containers.'),
        },
        {
          title: uiText('Judge & challenge'),
          detail: uiText('Grades checks, metrics, and near-miss challenges to pick the strongest patch.'),
        },
        {
          title: uiText('Review winner & accept'),
          detail: uiText('Presents the winning diff for your sign-off before creating a branch.'),
        },
      ];
    case 'cherny-flow':
      return [
        {
          title: uiText('Auto-split into scoped parts'),
          detail: uiText('Decomposes the objective into verifiable parts with clear file boundaries.'),
        },
        {
          title: uiText('Adversarial verification'),
          detail: uiText('Challenges each part for near-misses and rotates failed turns across vendors.'),
        },
        {
          title: uiText('Integrate & review'),
          detail: uiText('Combines verified parts and pauses for your final diff review.'),
        },
      ];
    case 'hill-climb':
      return [
        {
          title: uiText('Freeze baseline score'),
          detail: uiText('Runs your measurement command on the starting commit to lock the baseline.'),
        },
        {
          title: uiText('Mutate & score candidates'),
          detail: uiText('Evaluates parallel changes against your target metric and guardrails.'),
        },
        {
          title: uiText('Review top patch & accept'),
          detail: uiText('Presents the highest-scoring verified diff for your review.'),
        },
      ];
    case 'supervised-parts':
      return [
        {
          title: uiText('Propose plan (pauses for you)'),
          detail: uiText('Divides the goal into verifiable parts and waits for your approval first.'),
        },
        {
          title: uiText('Parallel build & integration'),
          detail: uiText('Builds approved parts in isolated containers and checks how they fit together.'),
        },
        {
          title: uiText('Review diff & accept'),
          detail: uiText('Stops for your final diff review before saving a branch.'),
        },
      ];
    default:
      return [
        {
          title: uiText('Test the premise'),
          detail: uiText('Verifies whether the hypothesis or problem is real before writing code.'),
        },
        {
          title: uiText('Build & cross-verify'),
          detail: uiText('Splits work if needed, builds in isolated containers, and verifies across vendors.'),
        },
        {
          title: uiText('Review diff & accept'),
          detail: uiText('Stops for your diff review before saving a branch in your project.'),
        },
      ];
  }
}

type StartGoal = Pick<Goal, 'title' | 'brief'> &
  Partial<
    Pick<
      Goal,
      | 'status'
      | 'metricLabel'
      | 'baselineValue'
      | 'currentValue'
      | 'targetValue'
      | 'additionalMetrics'
      | 'direction'
      | 'metricProbeCommand'
    >
  >;

export function formatGoalTarget(goal?: StartGoal): string | undefined {
  if (!goal) return undefined;
  const label = goal.metricLabel?.trim() || goal.additionalMetrics?.[0]?.metricLabel?.trim();
  const target = goal.targetValue?.trim() || goal.additionalMetrics?.[0]?.targetValue?.trim();
  if (!label || !target) return undefined;
  const from =
    (goal.metricLabel?.trim() ? goal.currentValue?.trim() || goal.baselineValue?.trim() : undefined) ||
    goal.additionalMetrics?.[0]?.baselineValue?.trim();
  return from ? `${label}: ${from} → ${target}` : `${label}: ${target}`;
}

export function StartCard({
  metricsPanel,
  goal,
  trackRecords,
  pastRuns,
  onSelectRun,
  send,
  sending,
}: Acting & {
  goal: StartGoal;
  metricsPanel?: ReactNode;
  trackRecords?: FlowTrackRecord[];
  pastRuns?: ClaimRunSummary[];
  onSelectRun?: (runId: string) => void;
}) {
  const [promise, write] = useState(() => brief(goal));
  const [limit, setLimit] = useState(defaultPartsLimit);
  const [flowKey, setFlowKey] = useState(() => recommendClaimFlow(goal).key);
  const [contractOpen, setContractOpen] = useState(false);
  const [checkCmd, setCheckCmd] = useState('');
  const [faultCmd, setFaultCmd] = useState('');
  const [metricName, setMetricName] = useState(() => goal.metricLabel?.trim() ?? '');
  const [measureCmd, setMeasureCmd] = useState(() => goal.metricProbeCommand?.trim() ?? '');
  const [baselineOverride, setBaseline] = useState<string>();
  const baseline = baselineOverride ?? (finiteOrEmpty(goal.currentValue) || finiteOrEmpty(goal.baselineValue));
  const [target, setTarget] = useState(() => finiteOrEmpty(goal.targetValue));
  const [direction, setDirection] = useState<'higher' | 'lower'>(() =>
    goal.direction === 'lower' ? 'lower' : 'higher'
  );

  const flow = claimFlowFor(flowKey) ?? claimFlows[0];
  const choices = buildFlowChoices(trackRecords);
  const activeTrack = trackRecords?.find((t) => t.flowKey === flow.key && t.runs > 0);
  const autonomous = flow.gate === 'autonomous';
  const showContract = contractOpen || flow.key === 'hill-climb';
  const steps = flowRoadmap(flow.key);
  const targetLabel = formatGoalTarget(goal);

  function launch() {
    const checks: PartCheck[] = [];
    if (checkCmd.trim()) {
      checks.push({
        id: 'owner-cmd-1',
        text: `Passes verification command: ${checkCmd.trim()}`,
        command: checkCmd.trim(),
        source: 'owner',
        ...(faultCmd.trim() ? { positiveControl: { faultCommand: faultCmd.trim() } } : {}),
      });
    }
    const measures: MeasureCriterion[] = [];
    if (measureCmd.trim() && metricName.trim()) {
      const baseNum = baseline.trim() !== '' ? Number(baseline) : undefined;
      const targetNum = target.trim() !== '' ? Number(target) : undefined;
      measures.push({
        id: 'primary-metric',
        metric: metricName.trim(),
        command: measureCmd.trim(),
        direction,
        ...(baseNum !== undefined && Number.isFinite(baseNum) ? { baseline: baseNum } : {}),
        ...(targetNum !== undefined && Number.isFinite(targetNum) ? { target: targetNum } : {}),
      });
    }
    void send({
      action: 'build',
      promise: promise.trim(),
      limit,
      flow: flow.key,
      gate: flow.gate,
      ...(checks.length ? { checks } : {}),
      ...(measures.length ? { measures } : {}),
    });
  }

  return (
    <div className="gp-launch-grid">
      <section className="gp-card gp-launch-card" data-tone="start">
        <div className="gp-card-top">
          <span className="gp-badge">
            {pastRuns?.length ? fill(uiText('Cycle %@'), pastRuns.length + 1) : uiText('Cycle 1')}
          </span>
          {targetLabel && (
            <span className="gp-target-pill">
              <Flag size={11} aria-hidden="true" /> {targetLabel}
            </span>
          )}
        </div>
        <strong>{uiText('Run composed agents on this goal')}</strong>
        <p>
          {uiText(
            'Agents test the premise, divide or compete in isolated containers, and cross-verify across vendors.'
          )}
        </p>
        <div className="gp-field">
          <label>{uiText('Flow')}</label>
          <Picker
            label={uiText('Choose Flow')}
            value={flowKey}
            options={choices}
            onChange={setFlowKey}
          />
          <small className="gp-flow-summary">
            {activeTrack ? `${formatFlowTrack(activeTrack)} · ${flow.summary}` : flow.summary}
          </small>
          {flow.key === 'hill-climb' && !measureCmd.trim() && (
            <small className="gp-flow-warn">
              {uiText(
                'Add a local measurement command below to score parallel mutations; for external outcomes (e.g. stars, DAU), use Autonomous Deep Solve.'
              )}
            </small>
          )}
        </div>
        <Words label={uiText('What must this cycle deliver or prove?')} value={promise} write={write} rows={5} />
        <Turns label={uiText('Agent turns it may use')} value={limit} write={setLimit} />
        <details
          className="gp-contract-details"
          open={showContract || undefined}
          onToggle={(e) => setContractOpen(e.currentTarget.open)}
        >
          <summary>{uiText('Checks & metric targets (optional)')}</summary>
          {showContract && (
            <div className="gp-contract-grid">
              <div className="gp-field">
                <label>{uiText('Verification command')}</label>
                <Input
                  placeholder="npm test"
                  value={checkCmd}
                  onChange={(e) => setCheckCmd(e.target.value)}
                />
              </div>
              {!!checkCmd.trim() && (
                <div className="gp-field">
                  <label>{uiText('Positive-control fault command (optional)')}</label>
                  <Input
                    placeholder={uiText('Command that plants a fault this check must catch')}
                    value={faultCmd}
                    onChange={(e) => setFaultCmd(e.target.value)}
                  />
                </div>
              )}
              <div className="gp-field">
                <label>{uiText('Metric name & direction')}</label>
                <div className="gp-contract-row">
                  <Input
                    placeholder={uiText('e.g. Latency (ms)')}
                    value={metricName}
                    onChange={(e) => setMetricName(e.target.value)}
                  />
                  <Segments
                    label={uiText('Metric direction')}
                    value={direction}
                    options={[
                      { value: 'higher', label: uiText('Higher') },
                      { value: 'lower', label: uiText('Lower') },
                    ]}
                    onChange={setDirection}
                  />
                </div>
              </div>
              <div className="gp-field">
                <label>{uiText('Measurement command (prints number or {"value": N})')}</label>
                <Input
                  placeholder="node scripts/bench.mjs"
                  value={measureCmd}
                  onChange={(e) => setMeasureCmd(e.target.value)}
                />
              </div>
              <div className="gp-contract-row">
                <div className="gp-field">
                  <label>{uiText('Baseline')}</label>
                  <Input
                    type="number"
                    step="any"
                    placeholder="—"
                    value={baseline}
                    onChange={(e) => setBaseline(e.target.value)}
                  />
                </div>
                <div className="gp-field">
                  <label>{uiText('Target')}</label>
                  <Input
                    type="number"
                    step="any"
                    placeholder="—"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}
        </details>
        <div className="gp-buttons">
          <Button
            disabled={!promise.trim() || !limit}
            busyLabel={sending && uiText('Starting…')}
            onClick={launch}
          >
            {autonomous ? uiText('Launch autonomous flow') : uiText('Divide into parts')}
          </Button>
        </div>
        <p className="gp-launch-note">
          {autonomous
            ? uiText('Interrupts you only for external actions, taste ties, exhausted budget, or final sign-off.')
            : uiText('You see the parts first. Nothing is built until you agree.')}
        </p>
      </section>

      <div className="gp-launch-aside">
        {metricsPanel}
        <section className="gp-surface-card gp-blueprint-card">
          <h3>
            {uiText('How this flow runs')}
            <em>{autonomous ? uiText('Autonomous') : uiText('Supervised')}</em>
          </h3>
          <FlowBlueprint flow={flow} />
          <ol className="gp-roadmap">
            {steps.map((step, index) => (
              <li key={index}>
                <span className="gp-roadmap-num">{index + 1}</span>
                <div>
                  <b>{step.title}</b>
                  <small>{step.detail}</small>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {targetLabel && !measureCmd.trim() && (
          <section className="gp-surface-card">
            <h3>{uiText('Goal target')}</h3>
            <p className="gp-target-explain">
              <b>{targetLabel}</b> —{' '}
              {uiText(
                'Each cycle builds and verifies a concrete deliverable on a branch. After shipping or measuring externally, start the next cycle until the target is met.'
              )}
            </p>
          </section>
        )}

        {!!pastRuns?.length && onSelectRun && (
          <section className="gp-surface-card">
            <h3>
              {uiText('Previous cycles')}
              <em>{fill(uiText('%@ recorded'), pastRuns.length)}</em>
            </h3>
            <div className="gp-past-list">
              {pastRuns.slice(0, 6).map((r) => (
                <button key={r.id} type="button" className="gp-past-pill" onClick={() => onSelectRun(r.id)}>
                  <Layers size={12} />
                  <span>
                    {r.flowName ?? uiText('Cycle')}
                    {(r.status === 'failed' || r.status === 'stopped') &&
                      ` · ${uiText(r.status === 'failed' ? 'Failed' : 'Stopped')}`}
                  </span>
                  <small>{clock(r.finishedAt)}</small>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function PlanCard({ view, send, sending }: Acting & { view: GoalPartsView }) {
  const [changing, change] = useState(false);
  const [note, write] = useState('');
  const { summary, objections } = view.plan ?? {};
  return (
    <Card tone="you" tag={uiText('Before it starts')} title={uiText('Are these the right parts?')}>
      {summary && <p>{summary}</p>}
      {objections && (
        <p className="gp-objection">
          <b>{uiText('Another agent still objects:')}</b> {objections}
        </p>
      )}
      {view.delivers === 'folder' && (
        <p>{uiText('This project has no Git commits, so the work starts from an empty folder.')}</p>
      )}
      {changing && <Words label={uiText('What should be different?')} value={note} write={write} />}
      <div className="gp-buttons">
        {changing ? (
          <Button
            disabled={!note.trim() || !!sending}
            busyLabel={sending === 'replan' && uiText('Sending…')}
            onClick={() => send({ action: 'replan', note: note.trim(), revision: view.revision })}
          >
            {uiText('Divide it again')}
          </Button>
        ) : (
          <Button
            disabled={!!sending}
            busyLabel={sending === 'approve' && uiText('Starting…')}
            onClick={() => send({ action: 'approve', revision: view.revision })}
          >
            {uiText('Start building')}
          </Button>
        )}
        <Button variant="outline" disabled={!!sending} onClick={() => change(!changing)}>
          {changing ? uiText('Cancel') : uiText('Change the parts')}
        </Button>
      </div>
      <p>{uiText('Click any part below to inspect what it delivers and how it is checked.')}</p>
    </Card>
  );
}

function wording(kind: PartQuestion['kind']) {
  switch (kind) {
    case 'agent':
      return { label: uiText('Your answer'), go: uiText('Send answer') };
    case 'effect':
      return { label: uiText('Approval note (optional)'), go: uiText('Approve external step') };
    case 'unsure':
      return { label: uiText('What would help to check it?'), go: uiText('Check again') };
    case 'fit':
      return { label: uiText('What should be different?'), go: uiText('Divide it again') };
    case 'limit':
      return { label: uiText('More turns'), go: uiText('Add turns') };
    default:
      return { label: uiText('What should the next try do differently?'), go: uiText('Try again') };
  }
}

function Proof({ kind, detail }: Pick<PartQuestion, 'kind' | 'detail'>) {
  if (!detail) return null;
  if (kind === 'limit' || kind === 'lost' || kind === 'effect') return <p>{detail}</p>;
  return (
    <details>
      <summary>{uiText('What was found')}</summary>
      <pre>{detail}</pre>
    </details>
  );
}

export function QuestionCard({
  part,
  whole,
  revision,
  names,
  send,
  sending,
}: Acting & {
  part: GoalPartView;
  whole?: boolean;
  revision?: number;
  names: (ids: string[]) => string;
}) {
  const [note, write] = useState('');
  const [turns, setTurns] = useState(20);
  const { question } = part;
  if (!question) return null;
  const { kind, text, detail, options = [] } = question;
  const { label, go } = wording(kind);
  const limit = kind === 'limit';
  const words = note.trim();
  const complete = limit ? turns > 0 : kind !== 'agent' || !!words;
  const answer = (more: { turns?: number; pass?: boolean }) =>
    send({
      action: 'answer',
      part: part.id,
      note: words || undefined,
      expectedKind: kind,
      ...(revision !== undefined ? { revision } : {}),
      ...more,
    });
  return (
    <Card
      tone="you"
      tag={uiText('Needs you')}
      badge={!whole ? <span className="gp-badge">{part.title}</span> : undefined}
      title={text}
    >
      <Proof kind={kind} detail={detail} />
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className="gp-option"
          aria-pressed={words === option}
          onClick={() => write(option)}
        >
          {option}
        </button>
      ))}
      {limit ? (
        <Turns label={label} value={turns} write={setTurns} />
      ) : (
        <Words label={label} value={note} write={write} rows={2} />
      )}
      <div className="gp-buttons">
        <Button
          disabled={!complete || !!sending}
          busyLabel={sending === 'answer' && uiText('Sending…')}
          onClick={() => answer(limit ? { turns } : kind === 'effect' ? { pass: true } : {})}
        >
          {go}
        </Button>
        {kind === 'effect' && (
          <Button variant="outline" disabled={!!sending} onClick={() => answer({ pass: false })}>
            {uiText('Hold for now')}
          </Button>
        )}
        {part.built && kind !== 'agent' && kind !== 'effect' && (
          <Button
            variant="outline"
            disabled={!!sending}
            title={uiText('Counts as checked, and the record says that you decided it.')}
            onClick={() => answer({ pass: true })}
          >
            {uiText('It’s right as it is')}
          </Button>
        )}
        {whole && (kind === 'lost' || kind === 'stuck' || kind === 'fit') && (
          <Button
            variant="outline"
            disabled={!!sending}
            busyLabel={sending === 'archive' && uiText('Archiving…')}
            onClick={() => send({ action: 'archive' })}
          >
            {uiText('Archive and start fresh')}
          </Button>
        )}
      </div>
      {!!part.affects.length && <p>{fill(uiText('Checked again afterwards: %@'), names(part.affects))}</p>}
      {!whole && !limit && <p>{uiText('Everything else goes on while you decide.')}</p>}
    </Card>
  );
}

export function ObservingCard({ part, send, sending }: Acting & { part: GoalPartView }) {
  const [evidence, setEvidence] = useState('');
  const [observed, setObserved] = useState('');
  if (part.state !== 'observing') return null;
  const spec = part.observe;
  const hasMeasures = !!part.measures?.length;
  const cleanEvidence = evidence.trim() || uiText('Recorded by owner during observation window.');
  const parsedReading = observed.trim() !== '' && Number.isFinite(Number(observed)) ? Number(observed) : undefined;

  const submit = (pass?: boolean) =>
    send({
      action: 'observe',
      part: part.id,
      evidence: cleanEvidence,
      ...(parsedReading !== undefined ? { observed: parsedReading } : {}),
      ...(pass !== undefined ? { pass } : {}),
    });

  return (
    <Card
      tone="info"
      tag={uiText('Observing window · 0 seats held')}
      title={spec?.description ?? uiText('Waiting on post-release outcome signal')}
    >
      {spec?.untilAt && <small>{fill(uiText('Scheduled wake: %@'), clock(spec.untilAt))}</small>}
      {spec?.command && <pre>{'$ ' + spec.command}</pre>}
      {hasMeasures && (
        <div className="gp-field">
          <label>{uiText('Observed metric reading (optional)')}</label>
          <Input
            type="number"
            step="any"
            placeholder="—"
            value={observed}
            onChange={(e) => setObserved(e.target.value)}
          />
        </div>
      )}
      <Words label={uiText('Observation evidence')} value={evidence} write={setEvidence} rows={2} />
      <div className="gp-buttons">
        {spec?.command ? (
          <Button
            disabled={!!sending}
            busyLabel={sending === 'observe' && uiText('Waking…')}
            onClick={() => submit(undefined)}
          >
            {uiText('Wake & run check')}
          </Button>
        ) : (
          <Button
            disabled={!!sending}
            busyLabel={sending === 'observe' && uiText('Saving…')}
            onClick={() => submit(parsedReading !== undefined && hasMeasures ? undefined : true)}
          >
            {uiText('Verify outcome')}
          </Button>
        )}
        <Button variant="outline" disabled={!!sending} onClick={() => submit(false)}>
          {uiText('Flag regression')}
        </Button>
      </div>
    </Card>
  );
}

export function PivotCard({ view }: { view: GoalPartsView }) {
  if (!view.pivots?.length) return null;
  const latest = view.pivots.at(-1)!;
  return (
    <Card tone="info" tag={uiText('What changed our mind')} title={latest.reason}>
      {latest.fromPromise !== latest.toPromise && <p className="gp-promise">{latest.toPromise}</p>}
      {view.pivots.length > 1 && <small>{fill(uiText('%@ autonomous reframes recorded'), view.pivots.length)}</small>}
    </Card>
  );
}

export function RefutedCard({ view, send, sending }: Partial<Acting> & { view: GoalPartsView }) {
  if (view.status !== 'refuted') return null;
  return (
    <Card tone="good" tag={uiText('Closed · Not real')} title={uiText('Proved with positive-control check')}>
      {view.whole.report && (
        <div className="gp-report-box">
          <ReportMarkdown content={view.whole.report} files={view.whole.files} />
        </div>
      )}
      {view.whole.reopenIf && (
        <p>
          <b>{uiText('Reopen if:')}</b> {view.whole.reopenIf}
        </p>
      )}
      <p>{uiText('Baseline passed and a synthetic planted fault tripped the check, confirming no code patch is needed.')}</p>
      {!view.archived && send && (
        <div className="gp-buttons">
          <Button
            variant="outline"
            disabled={!!sending}
            busyLabel={sending === 'archive' && uiText('Archiving…')}
            onClick={() => send({ action: 'archive' })}
          >
            {uiText('Start next cycle')}
          </Button>
        </div>
      )}
    </Card>
  );
}

export function MisfitCard({ view, names }: { view: GoalPartsView; names: (ids: string[]) => string }) {
  const off = view.parts.filter((part) => part.misfit);
  if (!off.length) return null;
  const found = view.whole.verdicts.find((verdict) => verdict.status === 'fail')?.evidence;
  return (
    <Card tone="bad" tag={uiText('Parts that don’t fit')} title={names(off.map((part) => part.id))}>
      {found && <p className="gp-found">{found}</p>}
      <p>
        {uiText(
          'Every part passed its own checks, and the check on the whole caught this. Rodeo is fixing it and keeps the new check:'
        )}
      </p>
      {off.map((part) => (
        <p key={part.id} className="gp-promise">
          {part.checks.findLast((check) => check.source === 'joint')?.text}
        </p>
      ))}
    </Card>
  );
}

function Place({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="gp-place"
      title={uiText('Copy')}
      onClick={() => {
        void navigator.clipboard?.writeText(path).then(() => setCopied(true));
      }}
    >
      <code>{path}</code> {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

export function GoalDiffDialog({
  goalId,
  runId,
  open,
  initialFile,
  acceptNote,
  onAccept,
  accepting,
  onClose,
}: {
  goalId: string;
  runId?: string;
  open: boolean;
  initialFile?: string;
  acceptNote?: string;
  onAccept?: () => void;
  accepting?: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [diff, setDiff] = useState<GoalPartsDiff>();
  const [loadedKey, setLoadedKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const key = `${goalId}:${runId ?? ''}`;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    if (!open) {
      setLoadedKey('');
      return;
    }
    if (loadedKey === key) return;
    let cancelled = false;
    setLoading(true);
    setErr('');
    api
      .goalPartsDiff(goalId, runId)
      .then((res) => {
        if (cancelled) return;
        setDiff(res);
        setLoadedKey(key);
      })
      .catch((reason: Error) => {
        if (!cancelled) setErr(reason.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, goalId, runId, key, loadedKey]);

  const summary = useMemo(() => (diff ? goalPartsDiffToSummary(diff) : undefined), [diff]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      className="gp-diff-dialog"
      aria-label={uiText('Preview diff')}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <header className="gp-diff-dialog-head">
        <div className="gp-diff-dialog-title">
          <FileDiff size={15} aria-hidden="true" />
          <strong>{uiText('Preview diff')}</strong>
          {diff?.stat && <span className="gp-diff-stat">{diff.stat}</span>}
        </div>
        <Button variant="ghost" size="sm" aria-label={uiText('Close')} onClick={onClose}>
          <X size={15} />
        </Button>
      </header>
      <div className="gp-diff-dialog-body">
        {loading && <LoadingScene>{uiText('Loading diff…')}</LoadingScene>}
        {err && (
          <p className="gp-objection" role="alert">
            {err}
          </p>
        )}
        {!loading && !err && loadedKey === key && summary && diff && (
          <DiffViewer
            diff={summary}
            initialSelected={initialFile || undefined}
            previewUrl={runId ? undefined : path =>
              `/api/goals/${encodeURIComponent(goalId)}/parts/diff/preview?${new URLSearchParams({ commit: diff.headCommit, path })}`
            }
          />
        )}
      </div>
      {onAccept && (
        <footer className="gp-diff-dialog-foot">
          {acceptNote && <small>{acceptNote}</small>}
          <div className="gp-diff-dialog-actions">
            <Button variant="ghost" size="sm" disabled={accepting} onClick={onClose}>
              {uiText('Close')}
            </Button>
            <Button
              size="sm"
              disabled={accepting}
              busyLabel={accepting && uiText('Accepting…')}
              onClick={() => {
                onAccept();
                onClose();
              }}
            >
              {uiText('Accept')}
            </Button>
          </div>
        </footer>
      )}
    </dialog>
  );
}

function DiffPreview({
  goalId,
  runId,
  fileCount,
  acceptNote,
  onAccept,
  accepting,
  onOpenExternal,
}: {
  goalId: string;
  runId?: string;
  fileCount?: number;
  acceptNote?: string;
  onAccept?: () => void;
  accepting?: boolean;
  onOpenExternal?: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gp-diff-trigger"
        onClick={() => (onOpenExternal ? onOpenExternal() : setOpen(true))}
      >
        <FileDiff size={13} aria-hidden="true" />
        <span>{uiText('Preview diff')}</span>
        {fileCount ? <span className="gp-diff-count">{fileCount}</span> : null}
      </Button>
      {!onOpenExternal && (
        <GoalDiffDialog
          goalId={goalId}
          runId={runId}
          open={open}
          acceptNote={acceptNote}
          onAccept={onAccept}
          accepting={accepting}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function flattenDecisionParts(parts: GoalPartView[]): GoalPartView[] {
  return parts.flatMap((part) => [part, ...(part.children ? flattenDecisionParts(part.children) : [])]);
}

function VerificationBadges({ whole }: { whole: GoalPartView }) {
  const builder = whole.builtBy;
  const verifiers = [
    ...new Set(
      whole.verdicts
        .filter((v) => v.status === 'pass' && v.by !== 'rodeo' && v.by !== 'owner')
        .map((v) => v.by as Investigator)
    ),
  ];
  if (!builder && !verifiers.length) {
    return (
      <span className="gp-badge" data-tone="good">
        <Check size={11} /> {uiText('Checks passed')}
      </span>
    );
  }
  return (
    <span className="gp-provenance">
      {builder && (
        <span className="gp-badge">
          <ProviderGlyph provider={builder} size={11} tinted />
          {fill(uiText('Built by %@'), agentNames[builder])}
        </span>
      )}
      {verifiers.map((v) => (
        <span key={v} className="gp-badge" data-tone="good">
          <ProviderGlyph provider={v} size={11} tinted />
          {fill(uiText('Checked by %@'), agentNames[v])}
        </span>
      ))}
    </span>
  );
}

export function ResultCard({
  view,
  goal,
  openRun,
  onSelectFile,
  send,
  sending,
}: Acting & {
  view: GoalPartsView;
  goal?: StartGoal;
  openRun?: (id: string, tab?: 'transcript' | 'diff') => void;
  onSelectFile?: (path?: string) => void;
}) {
  const [openingStudio, setOpeningStudio] = useState(false);
  const [studioError, setStudioError] = useState('');
  const [revising, setRevising] = useState(false);
  const [targetPartId, setTargetPartId] = useState(view.whole.id);
  const [revisionNote, setRevisionNote] = useState('');
  const [extraCheck, setExtraCheck] = useState('');

  const { result, delivers, total } = view;
  const place = result?.branch ?? result?.folder;
  const targetLabel = goal?.status !== 'achieved' ? formatGoalTarget(goal) : undefined;
  const allParts = useMemo(() => flattenDecisionParts(view.parts), [view.parts]);
  const fileCount =
    view.whole.files?.length ||
    allParts.reduce((sum, p) => sum + (p.files?.length ?? 0), 0) ||
    undefined;

  if (place)
    return (
      <Card
        tone="good"
        tag={uiText('Accepted')}
        badge={<VerificationBadges whole={view.whole} />}
        title={result?.branch ? uiText('It is in this branch') : uiText('It is in this folder')}
      >
        <Place path={place} />
        {view.whole.report && (
          <div className="gp-report-box">
            <ReportMarkdown content={view.whole.report} files={view.whole.files} onSelectFile={onSelectFile} />
          </div>
        )}
        {result?.branch && (
          <p>{uiText('Your own branches and files are as they were. Merge it when you want to.')}</p>
        )}
        {studioError && <small className="gp-objection">{studioError}</small>}
        <div className="gp-buttons">
          {!view.archived && openRun && result?.branch && (
            <Button
              size="sm"
              disabled={openingStudio || !!sending}
              busyLabel={openingStudio && uiText('Opening…')}
              onClick={async () => {
                setOpeningStudio(true);
                setStudioError('');
                try {
                  const res = await api.openGoalPartsStudio(view.goalId);
                  openRun(res.runId, 'diff');
                } catch (e) {
                  setStudioError((e as Error).message);
                } finally {
                  setOpeningStudio(false);
                }
              }}
            >
              {uiText('Open in Studio')} <ArrowUpRight size={13} />
            </Button>
          )}
          <DiffPreview
            goalId={view.goalId}
            runId={view.runId}
            fileCount={fileCount}
            onOpenExternal={onSelectFile ? () => onSelectFile('') : undefined}
          />
          {!view.archived && (
            <Button
              size="sm"
              variant="outline"
              disabled={!!sending}
              busyLabel={sending === 'archive' && uiText('Archiving…')}
              onClick={() => send({ action: 'archive' })}
            >
              {uiText('Start next cycle')}
            </Button>
          )}
        </div>
      </Card>
    );

  const headline = total
    ? fill(uiText('%@ parts, built and checked'), total)
    : uiText('Built and independently checked');
  const acceptNote =
    delivers === 'branch'
      ? uiText('Accepting creates a new branch in your project. Nothing else in it changes.')
      : uiText('Accepting puts the result in a folder on this computer.');

  const targetChoices: Choice[] = [
    { value: view.whole.id, label: uiText('Entire goal') },
    ...allParts.map((p) => ({ value: p.id, label: p.title })),
  ];
  const chosenPart = allParts.find((p) => p.id === targetPartId) ?? view.whole;
  const canSubmitRevision = !!(revisionNote.trim() || extraCheck.trim()) && !sending;

  async function submitRevision() {
    const cleanNote = revisionNote.trim();
    const cleanCheck = extraCheck.trim();
    if (!cleanNote && !cleanCheck) return;
    const updatedPromise = cleanNote
      ? `${chosenPart.promise.trim()}\n\nRequested changes:\n${cleanNote}`
      : undefined;
    const ok = await send({
      action: 'change',
      part: chosenPart.id,
      ...(updatedPromise ? { promise: updatedPromise } : {}),
      ...(cleanCheck ? { check: cleanCheck } : {}),
    });
    if (ok) {
      setRevisionNote('');
      setExtraCheck('');
      setRevising(false);
    }
  }

  return (
    <Card
      tone="you"
      tag={uiText('Ready for review')}
      badge={<VerificationBadges whole={view.whole} />}
      title={headline}
    >
      {view.whole.report && (
        <div className="gp-report-box">
          <ReportMarkdown content={view.whole.report} files={view.whole.files} onSelectFile={onSelectFile} />
        </div>
      )}
      <p className="gp-accept-note">
        {acceptNote}
        {targetLabel ? ` ${fill(uiText('Goal target (%@) stays open until achieved.'), targetLabel)}` : ''}
      </p>
      <div className="gp-buttons">
        {!view.archived && (
          <Button
            size="sm"
            busyLabel={sending === 'accept' && uiText('Accepting…')}
            disabled={!!sending}
            onClick={() => send({ action: 'accept' })}
          >
            {uiText('Accept')}
          </Button>
        )}
        <DiffPreview
          goalId={view.goalId}
          runId={view.runId}
          fileCount={fileCount}
          acceptNote={acceptNote}
          onAccept={!view.archived ? () => send({ action: 'accept' }) : undefined}
          accepting={sending === 'accept'}
          onOpenExternal={onSelectFile ? () => onSelectFile('') : undefined}
        />
        {!view.archived && (
          <Button
            size="sm"
            variant="outline"
            disabled={!!sending}
            onClick={() => setRevising((open) => !open)}
          >
            <MessageSquarePlus size={13} aria-hidden="true" />
            <span>{revising ? uiText('Cancel') : uiText('Request changes')}</span>
          </Button>
        )}
      </div>
      {!view.archived && revising && (
        <div className="gp-revise-box">
          {allParts.length > 0 && (
            <div className="gp-field">
              <label>{uiText('Scope to revise')}</label>
              <Picker
                label={uiText('Scope to revise')}
                value={targetPartId}
                options={targetChoices}
                onChange={setTargetPartId}
              />
            </div>
          )}
          <Words
            label={uiText('What should change?')}
            value={revisionNote}
            write={setRevisionNote}
            rows={3}
          />
          <div className="gp-field">
            <label>{uiText('Add a verification check (optional)')}</label>
            <Input
              placeholder={uiText('e.g. Passes integration script or includes migration note')}
              value={extraCheck}
              onChange={(e) => setExtraCheck(e.target.value)}
            />
          </div>
          <div className="gp-buttons">
            <Button
              size="sm"
              disabled={!canSubmitRevision}
              busyLabel={sending === 'change' && uiText('Sending…')}
              onClick={submitRevision}
            >
              {uiText('Send revision')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!sending}
              onClick={() => setRevising(false)}
            >
              {uiText('Cancel')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
