import { ActionAlternatives, PlanningAssumptions } from './ActionAlternatives';
import { api } from '../api';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Play, Square, GitBranch } from 'lucide-react';
import {
  actionBasis,
  actionBusy,
  actionLabels,
  materialLabels,
  strategyFor,
  agentNames,
  automaticAction,
  goalEffects,
  planIsCurrent,
  type ActionPlan,
  type GoalEffect,
  type WorkRecord,
  type InvestigationAction,
  type Investigator,
} from '@rodeo/protocol';
import { Button } from './ui/button';
import { Orbit } from './ActivityMotion';
import { ReadingText } from './ReadingView';
import { UpgradeTimeline } from './UpgradeTimeline';
import { progressFor, statusText } from './actionGraph';
import './actions.css';

type Props = {
  data: WorkRecord;
  plan?: ActionPlan;
  busy: boolean;
  submit: (a: InvestigationAction) => Promise<void>;
  pick: (id?: string) => void;
  draft: () => void;
};
export function ActionBar({
  data,
  plan,
  pick,
  draft,
  busy,
  submit,
  submitting,
  review,
  openWork,
}: Props & { submitting: boolean; review: (round: number) => void; openWork: (id: string) => void }) {
  if (!plan) return null;
  const { states, next, count, inconclusive, linked, draft: prepared } = progressFor(data, plan);
  const live = actionBusy(plan);
  const current = planIsCurrent(data, plan);
  const proposal =
    next?.kind === 'design' && states.get(next.id) === 'approval' && next.attempts.at(-1)?.round;
  const ready = current && plan.actions.some((n) => states.get(n.id) === 'ready');
  return (
    <div className="ac-bar">
      <button onClick={() => pick()}>
        {live ? <Orbit /> : <GitBranch size={16} />}
        <b>
          {plan.status === 'planning'
            ? 'Planning steps'
            : live
              ? 'Running steps'
              : !current
                ? 'Previous plan'
                : plan.status === 'failed'
                  ? 'Planning failed'
                  : count +
                    ' of ' +
                    plan.actions.length +
                    ' complete' +
                    (inconclusive ? ' · ' + inconclusive + ' inconclusive' : '')}
        </b>
        <span>
          {plan.error ||
            (current && !next && plan.resultPlan ? 'Released · Track impact in Results' : undefined) ||
            (proposal ? 'Choose an approach to continue.' : next?.title) ||
            plan.focus ||
            'Action details'}
        </span>
      </button>
      {live ? (
        <Button
          disabled={plan.stop || submitting}
          onClick={() => submit({ action: 'stopActions', revision: data.revision, planId: plan.id })}
        >
          <Square />
          {plan.stop ? 'Stopping…' : 'Stop'}
        </Button>
      ) : !current || plan.status === 'failed' ? (
        <Button onClick={draft}>Plan again</Button>
      ) : ready ? (
        <Button
          disabled={busy}
          onClick={() => submit({ action: 'advanceActions', revision: data.revision, planId: plan.id })}
        >
          <Play />
          Run ready steps
        </Button>
      ) : proposal ? (
        <Button onClick={() => review(proposal)}>
          Review proposals <ArrowRight />
        </Button>
      ) : !next && plan.resultPlan ? (
        <Button
          onClick={() => {
            location.hash = '#results/' + data.id;
          }}
        >
          View results <ArrowRight />
        </Button>
      ) : linked && (next?.kind === 'implement' || next?.kind === 'evaluate') ? (
        <Button onClick={() => openWork(linked.id)}>
          {linked.running
            ? 'View build'
            : linked.evaluating
              ? 'View evaluation'
              : linked.reviewed
                ? 'Review prototype'
                : 'Open work plan'}{' '}
          <ArrowRight />
        </Button>
      ) : next ? (
        <Button onClick={() => pick(next.id)}>
          {next.kind === 'release'
            ? prepared
              ? 'Confirm launch'
              : 'Confirm release'
            : prepared && next.kind === 'evaluate'
              ? 'Review draft'
              : 'Next step'}{' '}
          <ArrowRight />
        </Button>
      ) : (
        <Button onClick={() => pick()}>View results</Button>
      )}
    </div>
  );
}

function DatabaseRetry({
  data,
  node,
  busy,
  submit,
}: Pick<Props, 'data' | 'busy' | 'submit'> & { node: ActionPlan['actions'][number] }) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let disposed = false;
    api
      .planningOptions(data.id)
      .then((options) => {
        if (!disposed) setAvailable(!!options.tools?.postgres);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [data.id, data.revision]);
  if (!available) return null;
  return (
    <section className="ac-supply">
      <strong>Project database settings found</strong>
      <small>
        Rodeo checks the connection first. If it succeeds, automatic checks resume using agent quota and this
        plan stays in History.
      </small>
      <Button
        disabled={busy}
        onClick={() =>
          submit({
            action: 'solve',
            revision: data.revision,
            startWith: 'postgres',
            focus:
              'Use project PostgreSQL aggregates where relevant to the original question. Check coverage and environment before drawing conclusions. Revisit the pending evidence request: ' +
              node.title,
          })
        }
      >
        {busy ? <Orbit /> : <Play />} {busy ? 'Checking connection…' : 'Check PostgreSQL'}
      </Button>
    </section>
  );
}

export function ActionPanel({
  data,
  plan,
  busy,
  submit,
  pick,
  draft,
  nodeId,
  provider,
  inspect,
  showRound,
  openWork,
}: Props & {
  nodeId?: string;
  provider: Investigator;
  inspect: (id: string) => void;
  showRound: (n: number) => void;
  openWork: (id: string) => void;
}) {
  const [focus, setFocus] = useState('');
  const [source, cite] = useState('');
  const [note, write] = useState('');
  const record = useRef<HTMLInputElement>(null);
  const [releaseDay, setReleaseDay] = useState(new Date().toISOString().slice(0, 10));
  const [effect, setEffect] = useState<GoalEffect>();
  const revision = data.revision;
  if (!plan && !actionBasis(data))
    return (
      <div className="sv-panel ac-panel">
        <h3>Check the evidence first</h3>
        <p>
          Rodeo needs a verified or partial answer with a cited source. Open Findings to check the latest
          evidence.
        </p>
      </div>
    );
  if (!plan)
    return (
      <div className="sv-panel ac-panel">
        <h3>{data.actionOrigin ? 'Revise this plan' : 'Create a goal action'}</h3>
        <p>
          {data.actionOrigin
            ? 'This action keeps the original evidence.'
            : 'Rodeo will open a separate action using this finding. You can check the problem again at any time.'}
        </p>
        <label>
          What should change? (optional)
          <textarea
            rows={3}
            maxLength={900}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder="Add a constraint or an outcome to pursue"
          />
        </label>
        {data.actionOrigin && data.rounds.at(-1)?.decision?.planId && (
          <p>A new design round will supersede the existing work plan. Preview the actions to check first.</p>
        )}
        {!!data.actionPlans?.length && (
          <small>Creating a plan keeps previous plans in History. Only the latest plan can run.</small>
        )}
        <small>
          Via {agentNames[provider]} · Uses agent quota. Rodeo reads connected reports and tracked code, then
          revisits proposals when the reviewer requests evidence. You choose an approach and approve any
          release separately.
        </small>
        <div className="fk-actions">
          <Button
            disabled={busy || !!data.dropReason}
            onClick={() => submit({ action: 'planActions', revision, focus, automatic: true })}
          >
            <Play />
            {data.actionOrigin ? 'Plan and run' : 'Create and run'}
          </Button>
          <Button
            variant="outline"
            disabled={busy || !!data.dropReason}
            onClick={() => submit({ action: 'planActions', revision, focus, automatic: false })}
          >
            Preview plan
          </Button>
        </div>
      </div>
    );
  const { states, linked, round, workId, draft: prepared, acceptedAt } = progressFor(data, plan);
  const materials = !!prepared || plan.workflow?.scope === 'materials';
  const names = materials ? materialLabels : actionLabels;
  const alternatives = (
    <ActionAlternatives
      options={plan.alternatives}
      selected={round?.decision && strategyFor(round, round.decision.choice)?.alternative}
    />
  );
  const live = actionBusy(plan);
  const current = live || planIsCurrent(data, plan);
  const node = plan.actions.find((n) => n.id === nodeId);
  const status = node && states.get(node.id)!;
  const label = (entry: ActionPlan['actions'][number]) => {
    const latest = entry.attempts.at(-1);
    return latest?.unavailable
      ? 'Inconclusive'
      : latest?.reused
        ? 'Reused'
        : latest?.reading
          ? 'Collected'
          : statusText[states.get(entry.id)!];
  };
  const button = (id: string) => {
    const entry = plan.actions.find((a) => a.id === id)!;
    return (
      <button className="ac-item" key={id} onClick={() => pick(id)}>
        <small>
          {names[entry.kind]} · {label(entry)}
        </small>
        <span>{entry.title}</span>
        <ArrowRight size={15} />
      </button>
    );
  };
  if (!node)
    return (
      <div className="sv-panel ac-panel">
        <small>
          Plan #{(data.actionPlans?.indexOf(plan) ?? 0) + 1} · {new Date(plan.at).toLocaleString()} ·{' '}
          {agentNames[plan.provider]}
        </small>
        {plan.workflow?.approach && (
          <details className="ac-options">
            <summary>Approach · {plan.workflow.approach.name}</summary>
            <p>{plan.workflow.approach.methodology}</p>
          </details>
        )}
        <h3>{plan.focus || data.title}</h3>
        {data.actionOrigin && (
          <small>
            Source finding · {new Date(data.actionOrigin.checkedAt).toLocaleString()} ·{' '}
            {data.actionOrigin.title}
          </small>
        )}
        <ReadingText text={plan.answer} />
        {plan.gap && (
          <section className="sv-claim">
            <strong>What remains uncertain</strong>
            <ReadingText text={plan.gap} />
          </section>
        )}
        {plan.workingModel && (
          <details className="ac-options">
            <summary>Assumptions behind this action</summary>
            <PlanningAssumptions model={plan.workingModel} />
          </details>
        )}
        {alternatives}
        {plan.error && <p role="alert">{plan.error}</p>}
        {!current && !live && <p>This is an earlier plan. Its inputs or workflow have changed.</p>}
        {plan.actions.length > 0 && (
          <section className="ac-list">{plan.actions.map((n) => button(n.id))}</section>
        )}
        {live && (
          <small>
            Rodeo runs ready investigations and design reviews in dependency order. External changes wait for
            you.
          </small>
        )}
        {!busy && !live && !data.dropReason && (
          <Button variant="outline" onClick={draft}>
            Plan again
          </Button>
        )}
        {!!plan.activity.length && (
          <UpgradeTimeline
            events={plan.activity}
            busy={live}
            startedAt={Date.parse(plan.at)}
            title="Action history"
            defaultExpanded={live}
          />
        )}
      </div>
    );
  const attempt = node.attempts.at(-1);
  const delivery = node.kind === 'implement' || node.kind === 'evaluate';
  const observation = node.kind === 'observe';
  const release = node.kind === 'release';
  const agent =
    (materials && node.kind === 'evaluate' && 'owner') ||
    (node.kind === 'implement' && linked?.provider) ||
    node.agent;
  return (
    <div className="sv-panel ac-panel">
      <div className="problem-line">
        <small>
          {names[node.kind]} · {label(node)} ·{' '}
          {node.read ? 'Rodeo' : agent === 'owner' ? 'You' : agentNames[agent]}
        </small>
        <Button size="sm" variant="outline" onClick={() => pick()}>
          All steps
        </Button>
      </div>
      <h3>{node.title}</h3>
      {!data.actionOrigin && current && node.kind === 'acquire' && status === 'approval' && (
        <DatabaseRetry {...{ data, node, busy, submit }} />
      )}
      <ReadingText text={node.instruction} />
      {node.read && (
        <section className="ac-query">
          <small>
            Q{plan.actions.indexOf(node) + 1} · Read only · {node.read.action}
          </small>
          {node.read.argument && <code>{node.read.argument}</code>}
          {attempt?.reused && (
            <small>
              From {attempt.reused.problem} · {new Date(attempt.reused.at).toLocaleString()}
            </small>
          )}
        </section>
      )}
      {node.kind === 'design' && round?.review && plan.actions.some((n) => n.kind === 'comparison') && (
        <section className="sv-claim">
          <strong>What changed</strong>
          <ReadingText text={round.review.changed} />
        </section>
      )}
      <section className="sv-claim">
        <strong>Success criteria</strong>
        <ReadingText text={node.criterion} />
      </section>
      {!current && <p>Historical plan · Read only</p>}
      {current && !busy && automaticAction(node) && ['ready', 'failed', 'blocked'].includes(status!) && (
        <Button
          onClick={() => submit({ action: 'advanceActions', revision, planId: plan.id, nodeId: node.id })}
        >
          <Play />
          {attempt ? 'Retry step' : 'Run this step'}
        </Button>
      )}
      {node.kind === 'design' && status === 'blocked' && round?.decision && (
        <p>
          Decision · {round.decision.choice} — {round.decision.reason}
        </p>
      )}
      {attempt?.round && (
        <Button onClick={() => showRound(attempt.round!)}>
          {node.kind === 'comparison'
            ? 'View earlier review'
            : round?.decision
              ? 'View decision'
              : round?.review
                ? 'Review proposals'
                : 'View activity'}{' '}
          <ArrowRight />
        </Button>
      )}
      {attempt?.passId && (
        <Button onClick={() => inspect(attempt.passId!)}>
          Inspect investigation <ArrowRight />
        </Button>
      )}
      {(node.kind === 'design' || node.kind === 'comparison') && alternatives}
      {prepared && (delivery || release) && (
        <section className="ac-supply">
          <div className="problem-line">
            <strong>{prepared.acceptedAt ? 'Accepted draft' : 'Draft for review'}</strong>
            {current && release && status === 'approval' && node.agent === 'owner' && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  record.current?.scrollIntoView({ block: 'center' });
                  record.current?.focus({ preventScroll: true });
                }}
              >
                Jump to launch form
              </Button>
            )}
          </div>
          <ReadingText text={prepared.text} />
          {round?.review && (
            <>
              <small>Reviewer’s objection</small>
              <ReadingText text={round.review.objection} />
              {round.review.nextStep && (
                <>
                  <small>Reviewer’s recommended next step</small>
                  <ReadingText text={round.review.nextStep} />
                </>
              )}
            </>
          )}
          {current && node.kind === 'evaluate' && status === 'approval' && (
            <>
              <small>Acceptance saves this version. Nothing is sent or published.</small>
              <Button
                disabled={busy}
                onClick={() => submit({ action: 'acceptDraft', revision, planId: plan.id })}
              >
                Accept draft
              </Button>
            </>
          )}
        </section>
      )}
      {delivery &&
        !prepared &&
        status !== 'waiting' &&
        (workId ? (
          <Button onClick={() => openWork(workId)}>
            Open work plan <ArrowRight />
          </Button>
        ) : (
          round?.review && (
            <Button onClick={() => showRound(plan.round)}>
              {round.decision ? 'View decision' : 'Choose an approach'} <ArrowRight />
            </Button>
          )
        ))}
      {delivery && linked && (
        <small>
          Implementation v{linked.attempt} ·{' '}
          {linked.acceptedAt
            ? 'Accepted'
            : linked.reviewed
              ? 'Reviewed'
              : linked.running
                ? 'Running'
                : 'Awaiting work or review'}
        </small>
      )}
      {current && node.agent === 'owner' && status === 'approval' && (
        <section className="ac-supply">
          <strong>
            {release
              ? prepared
                ? 'Record the launch'
                : 'Link an existing deployment'
              : observation
                ? 'Record the observed result'
                : 'Supply the missing evidence'}
          </strong>
          <small>
            {release
              ? prepared
                ? 'Record where and when this draft was used. Rodeo does not publish or send it.'
                : 'Confirm that the accepted work was deployed. This records the release without deploying code.'
              : observation
                ? 'Use comparable measurements. Include the baseline, dates and sample size.'
                : 'Add a reading or report. Omit credentials and personal data. Rodeo checks it before proceeding.'}
          </small>
          <label>
            {release ? (prepared ? 'Launch reference' : 'Deployment or commit reference') : 'Source'}
            <input ref={record} value={source} maxLength={240} onChange={(e) => cite(e.target.value)} />
          </label>
          {release && (
            <label>
              {prepared ? 'Launch date (UTC)' : 'Deployment date (UTC)'}
              <input
                type="date"
                min={acceptedAt?.slice(0, 10)}
                max={new Date().toISOString().slice(0, 10)}
                value={releaseDay}
                onChange={(e) => setReleaseDay(e.target.value)}
              />
            </label>
          )}
          <label>
            {release ? (prepared ? 'Audience and scope' : 'Rollout scope') : 'Evidence'}
            <textarea rows={4} maxLength={3000} value={note} onChange={(e) => write(e.target.value)} />
          </label>
          {observation && (
            <div className="fk-actions">
              {goalEffects.map((value) => (
                <Button
                  size="sm"
                  key={value}
                  variant={effect === value ? 'default' : 'outline'}
                  onClick={() => setEffect(value)}
                >
                  {value}
                </Button>
              ))}
            </div>
          )}
          {node.kind === 'acquire' && (
            <Button
              disabled={busy || !source.trim() || !note.trim()}
              onClick={() =>
                submit({
                  action: 'supplyAction',
                  revision,
                  planId: plan.id,
                  nodeId: node.id,
                  source,
                  note,
                  automatic: true,
                })
              }
            >
              <Play />
              Save and run ready actions
            </Button>
          )}
          <Button
            variant={node.kind === 'acquire' ? 'outline' : 'default'}
            disabled={
              busy || !source.trim() || !note.trim() || (release && !releaseDay) || (observation && !effect)
            }
            onClick={() =>
              submit({
                action: 'supplyAction',
                revision,
                planId: plan.id,
                nodeId: node.id,
                source,
                note,
                effect,
                releaseDay: release ? releaseDay : undefined,
              })
            }
          >
            <Check />
            {release
              ? prepared
                ? 'Confirm launch'
                : 'Confirm deployment'
              : observation
                ? 'Record effect'
                : 'Save evidence'}
          </Button>
        </section>
      )}
      {status === 'running' && attempt && (
        <UpgradeTimeline
          events={(attempt.round ? data.rounds[attempt.round - 1] : data.passes?.at(-1))?.activity ?? []}
          busy
          startedAt={Date.parse(attempt.at)}
          title="Live activity"
          defaultExpanded
        />
      )}
      {node.attempts
        .slice()
        .reverse()
        .map((t, i) => (
          <section key={i}>
            <small>
              {new Date(t.at).toLocaleString()} ·{' '}
              {t.unavailable ? 'Inconclusive' : t.reading ? 'Reading' : statusText[t.status]} {t.effect}
            </small>
            {i > 0 && t.round && (
              <Button size="sm" variant="outline" onClick={() => showRound(t.round!)}>
                View run #{t.round}
              </Button>
            )}
            {i > 0 && t.passId && (
              <Button size="sm" variant="outline" onClick={() => inspect(t.passId!)}>
                View earlier check
              </Button>
            )}
            {t.result && <ReadingText text={t.result} />}
          </section>
        ))}
      {!!node.dependsOn.length && (
        <section>
          <strong>Depends on</strong>
          {node.dependsOn.map(button)}
        </section>
      )}
      <section>
        <strong>Based on</strong>
        {plan.sources
          .filter((s) => node.evidence.includes(s.id))
          .map((s) => {
            const pass = data.actionOrigin && data.passes?.find((p) => p.id === s.passId);
            const reading =
              pass && [...pass.sources, pass.observation].find((r) => r && s.id.endsWith('/' + r.id));
            return reading ? (
              <details key={s.id}>
                <summary>
                  {s.id} · {s.label}
                </summary>
                <ReadingText text={reading.text} />
              </details>
            ) : (
              <button className="ac-item" key={s.id} onClick={() => inspect(s.passId)}>
                <small>{s.id}</small>
                <span>{s.label}</span>
                <ArrowRight size={15} />
              </button>
            );
          })}
      </section>
    </div>
  );
}
