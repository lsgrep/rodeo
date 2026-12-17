import { useState } from 'react';
import { ArrowRight, CircleAlert, CircleCheck, Compass } from 'lucide-react';
import {
  agentNames,
  approachFor,
  goalWorkflows,
  engineRegimeMeta,
  epistemicGearMeta,
  epistemicGears,
  goalEpistemicGear,
  goalMetrics,
  type EngineRegime,
  type Goal,
  type GoalActionSummary,
  type GoalCheck,
  type GoalGraph,
  type GoalEngineDiagnosis,
  type GoalResult,
  type WorkSummary,
} from '@rodeo/protocol';
import { dateLabel, type GoalVertex } from './goalMap';
import { ActionAlternatives, PlanningAssumptions } from './ActionAlternatives';
import { Button } from './ui/button';

export function inferLiveDiagnosis(
  goal: Goal,
  check: GoalCheck | undefined,
  problems: (WorkSummary & { state?: string })[],
  actions: GoalActionSummary[],
  results: GoalResult[]
): { diagnosis: GoalEngineDiagnosis; recorded: boolean } {
  const metrics = goalMetrics(goal);
  const live = check?.running ? check.cycles?.[0] : undefined;
  const gear =
    live?.decisions?.at(-1)?.gear ??
    live?.diagnosis?.gear ??
    goalEpistemicGear({
      hasMetrics: metrics.length > 0,
      hasAwaitingAttribution: results.length > 0 || actions.some((a) => !!a.actionState.observation?.release),
      hasVerifiedFinding: problems.some(
        (p) => !p.dropReason && (p.investigation === 'Answered' || p.investigation === 'Answer ready')
      ),
    });
  const saved = live?.diagnosis ?? check?.diagnosis ?? check?.cycles?.find((c) => c.diagnosis)?.diagnosis;
  if (saved) {
    return { diagnosis: { ...saved, gear }, recorded: true };
  }

  const text = `${goal.title} ${goal.brief ?? ''}`.toLowerCase();
  let regime: EngineRegime = 'levers';
  if (!metrics.length && !problems.length) {
    regime = 'baseline';
  } else if (
    /\b(parity|mismatch|drift|regression|inconsisten|debug|incident|drop|error|missing|null|false positive|missed)\b/.test(
      text
    )
  ) {
    regime = 'triage';
  } else if (
    /\b(latency|p99|throughput|bottleneck|queue|budget|slot|funnel|pipeline|capacity)\b/.test(text)
  ) {
    regime = 'bottleneck';
  }

  const meta = engineRegimeMeta[regime];
  return {
    recorded: false,
    diagnosis: {
      at: goal.updatedAt,
      gear,
      regime,
      summary: meta.summary,
      limitingFactor: !metrics.length
        ? 'No dated baseline metric reading recorded yet'
        : problems.find((p) => !p.dropReason && p.state !== 'Solved')?.title ||
          'Awaiting next discovery or problem check',
    },
  };
}

type GoalContext = {
  goal: Goal;
  check?: GoalCheck;
  problems: (WorkSummary & { state: string })[];
  actions: GoalActionSummary[];
  results: GoalResult[];
};

export function GoalBreakdown({ goal, check, problems, actions, results }: GoalContext) {
  const { diagnosis, recorded } = inferLiveDiagnosis(goal, check, problems, actions, results);
  const regimeMeta = engineRegimeMeta[diagnosis.regime];
  const approach = approachFor(
    (check?.running && check.cycles?.[0]?.workflow) || check?.workflow || goalWorkflows.Solutions
  );
  return (
    <section aria-label="Goal breakdown">
      <span className="ge-kicker">Current phase</span>
      <ol className="ge-gear-track">
        {epistemicGears.map((gear) => {
          const meta = epistemicGearMeta[gear];
          const current = gear === diagnosis.gear;
          return (
            <li key={gear} aria-current={current ? 'step' : undefined} title={meta.summary}>
              <small>{meta.step}</small>
              <strong>{meta.label}</strong>
              {current && <span>{meta.summary}</span>}
            </li>
          );
        })}
      </ol>
      <div className="ge-diagnosis-card">
        <div className="ge-kicker-row">
          <span className="ge-kicker">
            <Compass size={14} />
            Diagnosis · {regimeMeta.formula}
          </span>
          <span className="ge-pill" data-recorded={recorded}>
            {recorded
              ? `Agent diagnosis${diagnosis.provider ? ' · ' + agentNames[diagnosis.provider] : ''}`
              : 'Auto-inferred preview'}
          </span>
        </div>
        <h4>{regimeMeta.label}</h4>
        <p>{diagnosis.summary}</p>
        <div className="ge-meta-pair">
          <div>
            <small>Primary constraint / gap</small>
            <strong>{diagnosis.limitingFactor}</strong>
          </div>
          {diagnosis.ruledOut && (
            <div>
              <small>Ruled out or deferred</small>
              <strong>{diagnosis.ruledOut}</strong>
            </div>
          )}
        </div>
        {diagnosis.workingModel && <PlanningAssumptions model={diagnosis.workingModel} />}
        <details className="ge-method">
          <summary>{approach.name} · Approach</summary>
          <p>{approach.methodology}</p>
        </details>
      </div>
    </section>
  );
}

export function VertexDetail({
  activeVertex,
  openProblem,
}: {
  activeVertex: GoalVertex;
  openProblem: (id: string) => void;
}) {
  return (
    <div className="ge-inspector">
      <span className="ge-kicker">{activeVertex.kicker}</span>
      <h4>{activeVertex.finding ? dateLabel(activeVertex.finding.observedAt) : activeVertex.title}</h4>
      <div className="ge-rule-box">
        <small>{activeVertex.ruleTitle}</small>
        <p>{activeVertex.ruleReason}</p>
      </div>
      {activeVertex.finding && (
        <>
          {activeVertex.finding.limitations.length > 0 && (
            <details className="ge-field">
              <summary>Limitations</summary>
              {activeVertex.finding.limitations.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </details>
          )}
          <div className="ge-field">
            <small>Cited evidence</small>
            {activeVertex.finding.evidence.map((source) => (
              <p key={source.id}>
                <strong>{source.id}</strong> · {source.label}
                {source.caution && <small> · {source.caution}</small>}
              </p>
            ))}
          </div>
        </>
      )}
      {activeVertex.ceiling && (
        <div className="ge-field">
          <small>Max goal headroom (Ceiling)</small>
          <p>{activeVertex.ceiling}</p>
        </div>
      )}
      {activeVertex.disproof && (
        <div className="ge-field">
          <small>Falsifier / Ruled out</small>
          <p>{activeVertex.disproof}</p>
        </div>
      )}
      <ActionAlternatives options={activeVertex.alternatives} selected={activeVertex.selectedAlternative} />
      {activeVertex.linkId && (
        <Button size="sm" variant="outline" onClick={() => openProblem(activeVertex.linkId!)}>
          Open {activeVertex.kind === 'action' ? 'action' : 'problem'} <ArrowRight />
        </Button>
      )}
      {activeVertex.resultLink && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            location.hash = `#results/${activeVertex.resultLink!.actionId}/${activeVertex.resultLink!.resultId}`;
          }}
        >
          Open result report <ArrowRight />
        </Button>
      )}
    </div>
  );
}

export function DecisionLog({
  history,
  problems,
  actions,
  openProblem,
  inspect,
}: Pick<GoalContext, 'problems' | 'actions'> & {
  history: GoalGraph;
  openProblem: (id: string) => void;
  inspect: (id: string) => void;
}) {
  const [decisionLimit, setDecisionLimit] = useState(24);
  const allDecisions = history.decisions ?? [];
  const runs = new Map(history.runs?.map((run) => [run.at, run.id]));
  return (
    <div className="ge-audit">
      <div className="ge-canvas-head">
        <span>
          {allDecisions.length ? <CircleCheck size={14} /> : <CircleAlert size={14} />}
          Decisions ({allDecisions.length})
        </span>
        <small>Most recent first</small>
      </div>
      {!allDecisions.length ? (
        <p className="ge-empty">No decisions recorded yet.</p>
      ) : (
        <div className="ge-decision-list">
          {allDecisions.slice(0, decisionLimit).map((d) => {
            const run = runs.get(d.cycleAt);
            const approach = history.approaches.find((a) => a.id === d.approachId);
            const link =
              actions.find((a) => a.id === d.actionId)?.id ?? problems.find((p) => p.id === d.problemId)?.id;
            return (
              <div key={d.id} className="ge-decision-row">
                <span className="ge-verdict" data-verdict={d.verdict}>
                  {d.verdict}
                </span>
                <div className="ge-decision-body">
                  <div className="ge-decision-top">
                    <strong>
                      {link ? (
                        <button type="button" onClick={() => openProblem(link)}>
                          {d.subject} ↗
                        </button>
                      ) : (
                        d.subject
                      )}
                    </strong>
                    <small>
                      {run && <button onClick={() => inspect(run)}>Inspect run ↗ · </button>} Phase{' '}
                      {epistemicGearMeta[d.gear].step} · {d.rule} ·{' '}
                      {new Date(d.at).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </small>
                  </div>
                  <p>{d.reason}</p>
                  {d.detail && <small className="ge-detail-note">{d.detail}</small>}
                  {approach && (
                    <details className="ge-method">
                      <summary>
                        {approach.name} · {approach.id.slice(0, 8)} · {d.findingIds.length} linked findings
                      </summary>
                      <p>{approach.methodology}</p>
                      {d.findingIds.map((id) => {
                        const f = history.findings.find((f) => f.id === id);
                        return (
                          <p key={id}>
                            {f ? dateLabel(f.observedAt) + ' · ' + f.answer : 'Earlier finding unavailable'}
                          </p>
                        );
                      })}
                      {Object.entries(approach.method).map(([stage, text]) => (
                        <p key={stage}>
                          <strong>{stage}</strong> · {text}
                        </p>
                      ))}
                    </details>
                  )}
                </div>
              </div>
            );
          })}
          {allDecisions.length > decisionLimit && (
            <Button variant="ghost" onClick={() => setDecisionLimit((n) => n + 24)}>
              Earlier decisions
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
