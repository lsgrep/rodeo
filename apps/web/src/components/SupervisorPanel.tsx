import { useScreenshot } from '../localAccess';
import { outcomes, stepObservation, decisionLabel } from './decisionFlow';
import { useState } from 'react';
import { investigationNext } from './investigationStatus';
import { ArrowRight, CheckCircle2, FileSearch, ShieldCheck, GitBranch, Plus } from 'lucide-react';
import {
  availableReports,
  agentNames,
  investigators,
  reviewProviders,
  canAnswer,
  pendingPass,
  sessionPartial,
  currentAnswer,
  type WorkRecord,
  type InvestigationAction,
  type SupervisorPass,
  type Investigator,
  type EvidenceSource,
} from '@rodeo/protocol';
import type { AgentInventory } from './InvestigationTeam';
import { Button } from './ui/button';
import { Picker } from './Controls';
import { ProviderGlyph } from './Icons';
import { UpgradeTimeline } from './UpgradeTimeline';
import { PlanningOptions } from './PlanningOptions';
import { Orbit } from './ActivityMotion';
import { ReadingText } from './ReadingView';

const progress = { plan: 'Choosing a step', collect: 'Collecting evidence', verify: 'Checking the claim' };
type Route = NonNullable<SupervisorPass['route']>;
export function Source({ source, open = false }: { source: EvidenceSource; open?: boolean }) {
  const screenshot = useScreenshot(source.screenshotId);
  return (
    <details className="sv-source" open={open}>
      <summary>
        <b>{source.id}</b> {source.label}
      </summary>
      {screenshot && (
        <a
          className="sv-screenshot"
          href={screenshot}
          target="_blank"
          rel="noreferrer"
        >
          <img
            loading="lazy"
            src={screenshot}
            alt={source.label + ' screenshot'}
          />
          Open full screenshot ↗
        </a>
      )}
      {source.caution && !source.text.includes(source.caution) && <p role="alert">{source.caution}</p>}
      <div>{source.text}</div>
    </details>
  );
}

function stepLabel(p: SupervisorPass) {
  if (p.loop?.comparison) return 'Compare approaches · Run #' + p.loop.comparison;
  return p.route ? decisionLabel(p.route) : 'Choose a direction';
}
function SolveProgress({
  data,
  job,
  submit,
  busy,
  onHistory,
  viewReview,
}: {
  data: WorkRecord;
  job: SupervisorPass;
  submit: (a: InvestigationAction) => Promise<void>;
  busy: boolean;
  onHistory: (id: string) => void;
  viewReview: () => void;
}) {
  const loop = job.loop!;
  const [reply, setReply] = useState('');
  const next = loop.outcome === 'input' || loop.outcome === 'blocked' ? investigationNext(data) : undefined;
  const request = next?.action === 'respond' && job === pendingPass(data) ? next : undefined;
  const question = request?.kind === 'input';
  const replyLimit = question ? 2999 - (job.route?.argument.length ?? 0) : 3000;
  const live = job.status === 'running';
  const steps = data.passes!.filter((p) => p.loop?.id === loop.id);
  const round = loop.comparison ? data.rounds[loop.comparison - 1] : undefined;
  const answer = canAnswer(data, job) && loop.outcome === 'answer' && pendingPass(data) === job;
  const v = job.verification;
  const events = round?.activity ?? job.activity;
  const checks = steps.filter((s) => s.verification).length;
  return (
    <div className="sv-panel">
      <section className="sv-result">
        <div className="problem-line">
          <strong role="status">
            {live ? (
              <>
                <Orbit />{' '}
                {loop.stopRequested
                  ? loop.session
                    ? 'Stopping session'
                    : 'Stopping after this action'
                  : round
                    ? 'Comparing approaches'
                    : loop.session && job.stage === 'plan'
                      ? 'Investigating'
                      : progress[job.stage]}
              </>
            ) : loop.outcome ? (
              sessionPartial(job) ? (
                'Partial answer'
              ) : (
                (request?.title ?? outcomes[loop.outcome])
              )
            ) : (
              'Interrupted'
            )}
          </strong>
          {live ? (
            <Button
              size="sm"
              variant="outline"
              disabled={loop.stopRequested}
              onClick={() => submit({ action: 'stopSolve', revision: data.revision, loopId: loop.id })}
            >
              Stop
            </Button>
          ) : (
            <small>
              {steps.length} {steps.length === 1 ? 'step' : 'steps'}
            </small>
          )}
        </div>

        {live ? (
          <>
            <small>
              Step {loop.step} · {agentNames[job.provider]} · {checks} independent{' '}
              {checks === 1 ? 'check' : 'checks'}
              {loop.budgetMinutes && ' · ' + loop.budgetMinutes + ' min budget'}
            </small>
            {loop.pivot && <ReadingText text={loop.pivot} />}
            {events.at(-1)?.title !== loop.pivot && <small>{events.at(-1)?.title}</small>}
            {job.route && <p>{job.route.reason}</p>}
          </>
        ) : (
          <>
            {request ? (
              <>
                <ReadingText text={request.detail} />
                <label htmlFor="sv-response">
                  {question ? 'Your answer' : 'What should Rodeo try instead?'}
                </label>
                <textarea
                  id="sv-response"
                  aria-label={question ? 'Reply to Rodeo' : 'Direction for Rodeo'}
                  rows={3}
                  value={reply}
                  maxLength={replyLimit}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder={
                    question
                      ? 'Answer this question to continue…'
                      : 'Suggest another source or narrow the question…'
                  }
                />
                <div className="problem-line">
                  <small>
                    Resumes automatic checks using provider quota
                    {loop.budgetMinutes && ' · ' + loop.budgetMinutes + ' min budget'}
                  </small>
                  <Button
                    disabled={busy || !reply.trim()}
                    onClick={() =>
                      submit({
                        action: 'solve',
                        revision: data.revision,
                        budgetMinutes: loop.budgetMinutes,
                        focus: question ? job.focus : reply.trim(),
                        reply: question ? reply.trim() : undefined,
                      })
                    }
                  >
                    {question ? 'Reply and continue' : 'Continue with direction'} <ArrowRight />
                  </Button>
                </div>
                {!question && v?.assessment && (
                  <details className="sv-list">
                    <summary>Why Rodeo paused</summary>
                    <ReadingText text={v.assessment.gap} />
                    <ReadingText text={v.assessment.answer} />
                  </details>
                )}
              </>
            ) : loop.outcome === 'limit' ? (
              <>
                <p>
                  This run paused under the old step limit. Rodeo can now follow new evidence until it
                  verifies the answer or gets stuck.
                </p>
                <Button
                  disabled={busy}
                  onClick={() => submit({ action: 'solve', revision: data.revision, focus: job.focus })}
                >
                  Continue with saved evidence <ArrowRight />
                </Button>
                <small>Uses installed agents and provider quota. You can stop at any time.</small>
              </>
            ) : loop.outcome === 'blocked' && v?.assessment ? (
              <>
                <strong>What Rodeo found</strong>
                <ReadingText text={v.assessment.answer} />
                <strong>What remains open</strong>
                <ReadingText text={v.assessment.gap} />
                <strong>Next check</strong>
                <ReadingText text={v.assessment.next} />
              </>
            ) : (
              <ReadingText text={loop.reason ?? events.at(-1)?.title ?? 'Open the step for details.'} />
            )}
            {answer && v && (
              <>
                <small>
                  Checked by {agentNames[v.provider]} · {v.limit}
                </small>
                {[...(job.observation ? [job.observation] : []), ...job.sources]
                  .filter((s) => v.citations.includes(s.id))
                  .map((s) => (
                    <Source key={s.id} source={s} />
                  ))}
                <Button
                  disabled={busy}
                  onClick={() =>
                    submit({
                      revision: data.revision,
                      action: 'recordEvidence',
                      passId: job.id,
                      resolved: true,
                      note: 'Accepted the verified answer.',
                    })
                  }
                >
                  <CheckCircle2 /> Mark answered
                </Button>
              </>
            )}
            {round?.review && (
              <Button onClick={viewReview}>
                View review <ArrowRight />
              </Button>
            )}
            {!answer && v && v.conclusion !== loop.reason && (
              <details className="sv-list">
                <summary>Full verification</summary>
                <ReadingText text={v.conclusion} />
              </details>
            )}
          </>
        )}
      </section>
      <div className="sv-trail">
        {steps.map((p) => {
          const comparison = p.loop?.comparison && data.rounds[p.loop.comparison - 1];
          const detail = comparison
            ? (comparison.review?.nextStep ?? comparison.activity.at(-1)?.title)
            : p.status === 'failed' || p.activity.at(-1)?.kind === 'warning'
              ? p.activity.at(-1)?.title
              : (p.verification?.conclusion ??
                p.observation?.label ??
                p.route?.question ??
                p.activity.at(-1)?.title);
          return (
            <button key={p.id} disabled={p.status === 'running'} onClick={() => onHistory(p.id)}>
              <span>{p.loop?.step}</span>
              <div>
                <b>
                  {stepLabel(p)} · {agentNames[p.provider]}
                </b>
                {p.loop?.pivot && <small>{p.loop.pivot}</small>}
                <small>{detail}</small>
              </div>
              {p.status === 'running' ? <Orbit /> : <ArrowRight size={14} />}
            </button>
          );
        })}
      </div>
      {live && (
        <UpgradeTimeline
          key={job.id + job.stage + (loop.comparison ?? '')}
          title="Rodeo activity"
          events={events}
          busy
          defaultExpanded={false}
          startedAt={Date.parse(round?.at ?? job.stageAt ?? job.at)}
        />
      )}
    </div>
  );
}

export function SupervisorPanel({
  data,
  passId,
  sourceId,
  showTools,
  busy,
  submit,
  runtimes,
  agentDefaults,
  explore,
  addClue,
  focus,
  editFocus,
  onLatest,
  onHistory,
  viewReview,
}: AgentInventory & {
  data: WorkRecord;
  passId?: string;
  sourceId?: string;
  showTools?: boolean;
  busy: boolean;
  submit: (a: InvestigationAction) => Promise<void>;
  explore: (route: Route) => void;
  addClue: () => void;
  focus: string;
  editFocus: (v: string) => void;
  onLatest: () => void;
  onHistory: (id: string) => void;
  viewReview: () => void;
}) {
  const [note, setNote] = useState('');
  const [choice, select] = useState<Investigator>();
  const passes = data.passes ?? [];
  const p = passId ? passes.find((x) => x.id === passId) : passes.at(-1);
  const revision = data.revision;

  const verifiers = reviewProviders(investigators.filter((id) => (runtimes[id]?.vmAuthConfigured ?? runtimes[id]?.installed)), p?.provider);
  const verifier = choice && verifiers.includes(choice) ? choice : verifiers[0];
  const route = p?.route,
    v = p?.verification,
    obs = p && stepObservation(data, p);
  const live = p?.status === 'running';
  const actionable = p && pendingPass(data) === p && !live && !passId && !data.dropReason;
  const report = p?.sources.find((s) => s.id === route?.argument);
  const snapshot = sourceId && (obs?.id === sourceId ? obs : p?.sources.find((s) => s.id === sourceId));
  const canResolve = p && canAnswer(data, p);
  const planning = !passId && !live && !data.dropReason && (
    <PlanningOptions
      data={data}
      agentDefaults={agentDefaults}
      busy={busy}
      submit={submit}
      focus={focus}
      editFocus={editFocus}
    />
  );
  const old = p && pendingPass(data) !== p && !currentAnswer(data);
  if (
    p?.loop &&
    !passId &&
    !p.recorded &&
    (live ||
      ((p.loop.comparison ?? p.round) === data.rounds.length &&
        (p.basis === data.basis || p.loop.outcome === 'changed')))
  ) {
    return (
      <div className="sv-panel">
        <SolveProgress key={p.loop.id} {...{ data, job: p, submit, busy, onHistory, viewReview }} />
        {planning && (
          <details
            className="sv-options"
            open={
              p.loop.outcome !== 'answer' &&
              p.loop.outcome !== 'review' &&
              p.loop.outcome !== 'input' &&
              p.loop.outcome !== 'blocked'
            }
          >
            <summary>Investigation options</summary>
            {planning}
          </details>
        )}
      </div>
    );
  }
  if (!p || (old && !passId && !live))
    return (
      <div className="sv-panel">
        {planning}
        {p && (
          <div className="sv-previous">
            <div className="problem-line">
              <b>Previous step · {p.round ? 'After run #' + p.round : 'Before the first run'}</b>
              <Button size="sm" variant="ghost" onClick={() => onHistory(p.id)}>
                View details <ArrowRight />
              </Button>
            </div>
            <small>
              {p.status === 'failed' ? p.activity.at(-1)?.title : p.recorded?.note || p.route?.question}
            </small>
          </div>
        )}
      </div>
    );
  return (
    <div className="sv-panel">
      {planning && (
        <details className="sv-options" open={p.status === 'failed'}>
          <summary>Planning options</summary>
          {planning}
        </details>
      )}
      <div className="problem-line">
        <span className="iv-label">
          Check #{passes.indexOf(p) + 1} · via {agentNames[p.provider]} {route && ' · ' + route.kind}
        </span>
        {passId ? (
          <Button size="sm" variant="outline" onClick={onLatest}>
            Back to current step
          </Button>
        ) : (
          <small>{new Date(p.at).toLocaleString()}</small>
        )}
      </div>
      {p.loop && (
        <small>
          Automatic · Step {p.loop.step} {p.loop.comparison && ' · Run #' + p.loop.comparison}
        </small>
      )}
      {snapshot && <Source source={snapshot} open />}
      {showTools && p.loop?.tools && (
        <section className="sv-claim">
          <strong>Connected reports at this step</strong>
          <ReadingText text={availableReports(p.loop.tools).join(' · ') || 'No connected reports'} />
          <small>
            {new Date(p.at).toLocaleString()} · {agentNames[p.provider]}
          </small>
        </section>
      )}
      {p.status === 'failed' && <p role="alert">{p.activity.at(-1)?.title}</p>}
      {p.loop?.pivot && <ReadingText text={p.loop.pivot} />}
      {p.focus && <small>Focus · {p.focus}</small>}
      {route && (
        <>
          <section>
            <h3>{route.question}</h3>
            {route.reason && route.reason !== route.question && <ReadingText text={route.reason} />}
          </section>
          {(route.claim || route.stopIf) && (
            <section className="sv-claim">
              {route.claim && (
                <>
                  <strong>Claim to check</strong>
                  <ReadingText text={route.claim} />
                </>
              )}
              {route.stopIf && (
                <>
                  <strong>What would change the answer</strong>
                  <ReadingText text={route.stopIf} />
                </>
              )}
            </section>
          )}
          <section>
            <strong>{decisionLabel(route)}</strong>
            {route.argument && (
              <p>{route.action === 'refresh' ? report?.label || route.argument : route.argument}</p>
            )}
            {route.action === 'analytics' && (
              <small>
                GA4 · Daily total users for the last 14 complete days ·{' '}
                {route.argument.startsWith('/') ? 'Page path prefix' : 'Exact event name'}
              </small>
            )}
            {route.action === 'refresh' && <small>Adds a snapshot to this project’s saved check.</small>}
            {route.action === 'explore' && (
              <small>
                {route.branches} proposal {route.branches === 1 ? 'agent' : 'agents'} · Adjust the team and
                reviewer before running.
              </small>
            )}
            {actionable &&
              !obs &&
              !v &&
              (route.action === 'explore' ? (
                <Button disabled={busy} onClick={() => explore(route)}>
                  <GitBranch /> Configure investigation
                </Button>
              ) : route.action === 'ask' ? (
                <Button disabled={busy} onClick={addClue}>
                  <Plus /> Add a clue
                </Button>
              ) : (
                route.action !== 'answer' && (
                  <Button
                    disabled={busy}
                    onClick={() => submit({ revision, action: 'collect', passId: p.id })}
                  >
                    <FileSearch /> {decisionLabel(route)}
                  </Button>
                )
              ))}
          </section>
        </>
      )}
      {obs && obs !== snapshot && <Source source={obs} open />}
      {!!p.sources.length && (
        <details className="sv-list">
          <summary>Source snapshots · {p.sources.length}</summary>
          {p.sources.map((s) => (
            <Source key={s.id} source={s} />
          ))}
        </details>
      )}
      {v && (
        <section className="sv-verdict" data-verdict={v.verdict}>
          <strong>
            <ShieldCheck size={17} /> {v.verdict} · {agentNames[v.provider]}
          </strong>
          <ReadingText text={v.conclusion} />
          <small>Sources · {v.citations.join(', ') || 'None cited'}</small>
          {v.verdict === 'supported' && !v.answersProblem && (
            <small>This finding answers only part of the problem.</small>
          )}
          {v.reconciliation && (
            <>
              <strong>Evidence check · {v.reconciliation.status}</strong>
              <ReadingText text={v.reconciliation.detail} />
              <small>Compared {v.reconciliation.sources.join(', ') || 'no primary sources'}</small>
            </>
          )}
          <strong>Limits</strong>
          <ReadingText text={v.limit} />
          <strong>Next step</strong>
          <ReadingText text={v.next} />
        </section>
      )}
      {actionable && !v && (obs || route?.action === 'answer') && (
        <section>
          <strong>Independent check</strong>
          <small>A different CLI tests the claim against these snapshots in a fresh session.</small>
          {verifier ? (
            <div className="problem-line">
              <Picker<Investigator>
                label="Verifier"
                value={verifier}
                options={verifiers.map((id) => ({
                  value: id,
                  label: agentNames[id],
                  icon: <ProviderGlyph provider={id} size={14} tinted />,
                  detail: agentDefaults?.[id].model || 'CLI default',
                }))}
                onChange={select}
              />
              <Button
                disabled={busy}
                onClick={() => submit({ revision, action: 'verify', passId: p.id, provider: verifier })}
              >
                <ShieldCheck /> Verify claim
              </Button>
            </div>
          ) : (
            <p>Install an agent to verify this claim.</p>
          )}
        </section>
      )}
      {actionable && (obs || v) && (
        <section>
          <label htmlFor="sv-note">Decision note</label>
          <textarea
            id="sv-note"
            rows={2}
            maxLength={900}
            placeholder="What did you learn, and why does it matter?"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="problem-tools">
            <Button
              variant="outline"
              disabled={busy || !note.trim()}
              onClick={() =>
                submit({ revision, action: 'recordEvidence', passId: p.id, resolved: false, note })
              }
            >
              Attach as clue
            </Button>
            {canResolve && (
              <Button
                disabled={busy || !note.trim()}
                onClick={() =>
                  submit({ revision, action: 'recordEvidence', passId: p.id, resolved: true, note })
                }
              >
                <CheckCircle2 /> Mark answered
              </Button>
            )}
          </div>
          {canResolve && (
            <small>Mark answered closes this problem. Record its effect separately in Goals.</small>
          )}
        </section>
      )}
      {p.recorded && (
        <section>
          <strong>
            {p.recorded.resolved ? 'Answered' : 'Clue attached'} · {p.recorded.findingId}
          </strong>
          <ReadingText text={p.recorded.note} />
        </section>
      )}
      {!!p.memory.length && (
        <details className="sv-list">
          <summary>Earlier decisions and runs · {p.memory.length}</summary>
          {p.memory.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </details>
      )}
      <UpgradeTimeline
        key={p.stage}
        title="Rodeo activity"
        events={p.activity}
        busy={live}
        defaultExpanded={live}
        startedAt={Date.parse(p.stageAt ?? p.at)}
      />
    </div>
  );
}
