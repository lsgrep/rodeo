import { ArrowLeft, Flag, Pyramid, X } from 'lucide-react';
import { useState } from 'react';
import type { Goal, GoalPartsLive, GoalPartsView, GoalPartView, PartCheck, PartPlan } from '@rodeo/protocol';
import { DeleteItem } from '../../components/DeleteItem';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import { useChange, type Change } from './change';
import {
  formatGoalTarget,
  GoalDiffDialog,
  MisfitCard,
  ObservingCard,
  PivotCard,
  PlanCard,
  QuestionCard,
  RefutedCard,
  ResultCard,
  type Acting,
} from './Decision';
import { Checks, Delivered, History, Lessons, Measures, PastRuns, Relations, Resting, Section, Working } from './details';
import { fill, stateText } from './words';

export interface PanelProps extends Acting {
  view: GoalPartsView;
  goal?: Goal;
  live: GoalPartsLive;
  now: number;
  name: (id: string) => string;
  pick: (id?: string) => void;
  mark: (parts: string[]) => void;
  focusPart?: (id?: string) => void;
  selectRun?: (runId?: string) => void;
  openRun?: (id: string, tab?: 'transcript' | 'diff') => void;
  onSelectFile?: (path?: string) => void;
  inMainCanvas?: boolean;
}

function Head({
  title,
  state,
  note,
  kind,
  positiveControl,
  pick,
}: {
  title: string;
  state?: string;
  note: string;
  kind?: PartPlan['kind'];
  positiveControl?: GoalPartView['positiveControl'];
  pick: PanelProps['pick'];
}) {
  const kindLabel =
    kind === 'finding' ? uiText('Hypothesis') : kind === 'effect' ? uiText('External step') : undefined;
  const ctrlLabel =
    positiveControl === 'caught'
      ? uiText('Positive control passed')
      : positiveControl === 'missed'
        ? uiText('Positive control missed')
        : undefined;
  return (
    <header className="gp-head">
      <h2>{title}</h2>
      <button type="button" aria-label={uiText('Close')} title={uiText('Close')} onClick={() => pick()}>
        <X size={15} />
      </button>
      <div className="gp-head-meta">
        <small data-state={state}>{note}</small>
        {kindLabel && <span className="gp-badge">{kindLabel}</span>}
        {ctrlLabel && (
          <span className="gp-badge" data-tone={positiveControl === 'caught' ? 'good' : 'warn'}>
            {ctrlLabel}
          </span>
        )}
      </div>
    </header>
  );
}

export function Deliver({
  promise,
  paths,
  kind,
  whole,
  change,
}: Pick<PartPlan, 'promise' | 'paths' | 'kind'> & { whole?: boolean; change?: Change }) {
  const title =
    kind === 'finding' ? uiText('Hypothesis to test') : whole ? uiText('Objective') : uiText('Must deliver');
  return (
    <Section title={title} tool={change?.button('promise')}>
      {change?.form('promise') ?? <p className="gp-promise">{promise}</p>}
      {!!paths.length && (
        <p className="gp-paths">
          {uiText('Its files:')}{' '}
          {paths.map((path) => (
            <code key={path}>{path}</code>
          ))}
        </p>
      )}
    </Section>
  );
}

export function PlannedPanel({
  part,
  parts,
  name,
  pick,
}: Pick<PanelProps, 'name' | 'pick'> & {
  part: PartPlan;
  parts: PartPlan[];
}) {
  const usedBy = parts.filter((p) => p.needs.includes(part.id)).map((p) => p.id);
  return (
    <>
      <Head title={part.title} note={uiText('Proposed')} kind={part.kind} pick={pick} />
      <Deliver promise={part.promise} paths={part.paths} kind={part.kind} />
      <Relations needs={part.needs} usedBy={usedBy} name={name} pick={pick} />
      <Checks title={uiText('Verification checks')} checks={part.checks} />
      <Measures measures={part.measures} />
    </>
  );
}

export const lastCheck = ({ verdicts, state }: GoalPartView) =>
  verdicts.length && state !== 'done' && state !== 'refuted' ? uiText('Results of the last check') : undefined;

export function flattenParts(parts: GoalPartView[]): GoalPartView[] {
  return parts.flatMap((part) => [part, ...(part.children ? flattenParts(part.children) : [])]);
}

export function PartPanel({
  part,
  goalId,
  runId,
  archived,
  revision,
  live,
  now,
  name,
  pick,
  mark,
  focusPart,
  send,
  sending,
}: Omit<PanelProps, 'view'> & {
  part: GoalPartView;
  goalId?: string;
  runId?: string;
  archived?: boolean;
  revision?: number;
}) {
  const [diffFile, setDiffFile] = useState<string>();
  const acting = { send, sending };
  const names = (ids: string[]) => ids.map(name).join(', ');
  const change = useChange({ part, names, mark, ...acting });
  return (
    <>
      <Head
        title={part.title}
        state={part.state}
        note={stateText(part.state)}
        kind={part.kind}
        positiveControl={part.positiveControl}
        pick={pick}
      />
      {!archived && part.question && (
        <QuestionCard key={part.question.text} part={part} revision={revision} names={names} {...acting} />
      )}
      {!archived && part.state === 'observing' && <ObservingCard part={part} {...acting} />}
      {!!part.children?.length && focusPart && (
        <Section
          title={uiText('Sub-parts inside this claim')}
          aside={fill(uiText('%@ parts'), part.children.length)}
        >
          <Button size="sm" variant="outline" onClick={() => focusPart(part.id)}>
            <Pyramid size={13} /> {uiText('Inspect sub-parts')}
          </Button>
        </Section>
      )}
      <Working parts={[part]} live={live} now={now} name={name} />
      <Deliver promise={part.promise} paths={part.paths} kind={part.kind} change={!archived ? change : undefined} />
      <Relations needs={part.needs} usedBy={part.usedBy} name={name} pick={pick} />
      <Checks
        title={uiText('Verification checks')}
        checks={part.checks}
        verdicts={part.verdicts}
        note={lastCheck(part)}
        change={!archived ? change : undefined}
      >
        {part.sameVendor && (
          <p className="gp-objection">
            {uiText('Only its own vendor checked this part. Connect another agent for a second view.')}
          </p>
        )}
      </Checks>
      <Measures measures={part.measures} verdicts={part.measureVerdicts} />
      <Delivered part={part} onSelectFile={goalId ? (file) => setDiffFile(file) : undefined} />
      <History history={part.history} />
      {goalId && (
        <GoalDiffDialog
          goalId={goalId}
          runId={runId}
          open={diffFile !== undefined}
          initialFile={diffFile}
          onClose={() => setDiffFile(undefined)}
        />
      )}
    </>
  );
}

function Remove({ view, send }: Pick<PanelProps, 'view' | 'send'>) {
  return (
    <DeleteItem
      kind="parts"
      text={uiText('Delete the parts')}
      title={view.whole.title}
      description={uiText(
        'Everything built so far is deleted, except results you accepted. The goal stays, and you can divide it again.'
      )}
      remove={async () => {
        if (!(await send({ action: 'remove' }))) throw Error(uiText('Could not delete the parts.'));
      }}
    />
  );
}

export function hasNextDecision(view: GoalPartsView): boolean {
  if (view.status === 'refuted') return true;
  if (view.archived) return view.status === 'accepted' || view.status === 'ready';
  if (view.status === 'plan' || view.status === 'ready' || view.status === 'accepted') return true;
  const allNodes = [view.whole, ...flattenParts(view.parts)];
  return allNodes.some((part) => !!part.question || part.state === 'observing');
}

// The one thing to decide next. Rendered prominently in the main canvas on Overview.
export function NextDecision({
  view,
  goal,
  name,
  openRun,
  onSelectFile,
  send,
  sending,
}: Pick<PanelProps, 'view' | 'goal' | 'name' | 'openRun' | 'onSelectFile'> & Acting) {
  const acting = { send, sending };
  const names = (ids: string[]) => ids.map(name).join(', ');
  if (view.status === 'refuted') return <RefutedCard view={view} {...acting} />;
  if (view.archived) {
    if (view.status === 'accepted' || view.status === 'ready') {
      return <ResultCard view={view} goal={goal} openRun={openRun} onSelectFile={onSelectFile} {...acting} />;
    }
    return null;
  }
  if (view.status === 'plan') return <PlanCard key={view.revision} view={view} {...acting} />;
  if (view.status === 'ready' || view.status === 'accepted')
    return <ResultCard view={view} goal={goal} openRun={openRun} onSelectFile={onSelectFile} {...acting} />;
  const allNodes = [view.whole, ...flattenParts(view.parts)];
  const open = allNodes.filter((part) => part.question);
  if (!open.length) {
    const observing = allNodes.find((part) => part.state === 'observing');
    return observing ? <ObservingCard part={observing} {...acting} /> : null;
  }
  const [first] = open;
  const more = open.length - 1;
  return (
    <div>
      <QuestionCard
        key={first.id + first.question!.text}
        part={first}
        whole={first === view.whole}
        revision={view.revision}
        names={names}
        {...acting}
      />
      {more > 0 && (
        <p className="gp-more">
          {more === 1 ? uiText('1 more decision after this one') : fill(uiText('%@ more decisions after this one'), more)}
        </p>
      )}
    </div>
  );
}

export const joints = (checks: PartCheck[]) =>
  checks.map((check) => (check.source === 'joint' ? { ...check, source: undefined } : check));

export function WholePanel({
  view,
  goal,
  live,
  now,
  name,
  mark,
  selectRun,
  openRun,
  onSelectFile,
  inMainCanvas = false,
  send,
  sending,
}: Omit<PanelProps, 'pick'>) {
  const [localDiffFile, setLocalDiffFile] = useState<string>();
  const acting = { send, sending };
  const { whole, parts, plan, flow } = view;
  const names = (ids: string[]) => ids.map(name).join(', ');
  const change = useChange({ part: whole, whole: true, names, mark, ...acting });
  const divided = parts.length > 0;
  const multiPart = divided || !!plan;
  const hasChecks = divided || whole.checks.length > 1 || whole.verdicts.length > 0;
  const openDiff = onSelectFile ?? ((file?: string) => setLocalDiffFile(file ?? ''));
  const targetLabel = formatGoalTarget(goal);

  return (
    <>
      {!inMainCanvas && view.archived && selectRun && (
        <div className="gp-archived-bar">
          <span>{uiText('Viewing archived cycle')}</span>
          <Button size="sm" variant="outline" onClick={() => selectRun(undefined)}>
            <ArrowLeft size={13} /> {uiText('Back to current')}
          </Button>
        </div>
      )}
      {!inMainCanvas && (
        <>
          <NextDecision view={view} goal={goal} name={name} openRun={openRun} onSelectFile={openDiff} {...acting} />
          <PivotCard view={view} />
          <MisfitCard view={view} names={names} />
        </>
      )}
      <Section
        title={uiText('Execution specs')}
        aside={flow ? (flow.gate === 'autonomous' ? uiText('Autonomous') : uiText('Supervised')) : undefined}
      >
        <dl className="gp-spec-ledger">
          {flow && (
            <div>
              <dt>{uiText('Flow')}</dt>
              <dd>{flow.name}</dd>
            </div>
          )}
          <div>
            <dt>{uiText('Turn budget')}</dt>
            <dd className="gp-tabular">
              {view.used} / {view.limit}
            </dd>
          </div>
          <div>
            <dt>{uiText('Isolation')}</dt>
            <dd>{view.delivers === 'branch' ? uiText('Isolated branch') : uiText('Isolated snapshot')}</dd>
          </div>
          {targetLabel && (
            <div>
              <dt>{uiText('Goal target')}</dt>
              <dd className="gp-tabular">
                <Flag size={11} aria-hidden="true" /> {targetLabel}
              </dd>
            </div>
          )}
        </dl>
      </Section>
      {!inMainCanvas && (
        <>
          <Working parts={[whole, ...flattenParts(parts)]} whole={whole.id} live={live} now={now} name={name} />
          <Resting resting={view.resting} />
        </>
      )}
      <Deliver
        whole
        promise={whole.promise}
        paths={[]}
        change={!view.archived && (divided || whole.built) ? change : undefined}
      />
      {plan && <Checks title={uiText('How the parts have to fit')} checks={plan.fits} />}
      {(multiPart || !inMainCanvas) && hasChecks && (
        <Checks
          title={uiText('Verification checks')}
          checks={joints(whole.checks)}
          verdicts={whole.verdicts}
          note={lastCheck(whole)}
          change={!view.archived ? change : undefined}
        />
      )}
      {(multiPart || !inMainCanvas) && <Measures measures={whole.measures} verdicts={whole.measureVerdicts} />}
      {!divided && !inMainCanvas && <Delivered part={whole} onSelectFile={(file) => openDiff(file)} />}
      <Lessons lessons={view.lessonsCaptured} />
      <PastRuns runs={view.pastRuns} activeRunId={view.runId} selectRun={selectRun} />
      <History history={whole.history} />
      {!view.archived && <Remove view={view} send={send} />}
      {!onSelectFile && (
        <GoalDiffDialog
          goalId={view.goalId}
          runId={view.runId}
          open={localDiffFile !== undefined}
          initialFile={localDiffFile || undefined}
          acceptNote={
            view.delivers === 'branch'
              ? uiText('Accepting creates a new branch in your project. Nothing else in it changes.')
              : uiText('Accepting puts the result in a folder on this computer.')
          }
          onAccept={
            view.status === 'ready' && !view.archived && !view.result?.branch && !view.result?.folder
              ? () => send({ action: 'accept' })
              : undefined
          }
          accepting={sending === 'accept'}
          onClose={() => setLocalDiffFile(undefined)}
        />
      )}
    </>
  );
}
