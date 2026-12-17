import { ArrowUpRight, Settings2 } from 'lucide-react';
import {
  agentNames,
  approachFor,
  engineRegimeMeta,
  epistemicGearMeta,
  topologyFor,
  type GoalCycle,
  type GoalGraph,
  type GoalRanking,
} from '@rodeo/protocol';
import { comparedOptions, elapsed, moveNames, type TraceMove } from './goalTrace';
import './goalOrchestrator.css';

function clock(at: string) {
  return new Date(at).toLocaleTimeString(undefined, { hour12: false });
}

export function RunSettings({ cycle, goalId }: { cycle: GoalCycle; goalId: string }) {
  const flow = cycle.workflow;
  const approach = approachFor(flow);
  return (
    <details className="or-settings">
      <summary>
        <Settings2 size={14} /> {approach.name} <span>Run settings</span>
      </summary>
      <div>
        <p>{approach.methodology}</p>
        {flow.focus && (
          <p>
            <strong>Focus</strong> · {flow.focus}
          </p>
        )}
        <p>
          {engineRegimeMeta[topologyFor(flow)].label} ·{' '}
          {flow.discover
            ? flow.entry === 'fresh'
              ? 'New questions first'
              : 'Existing questions first'
            : 'Existing questions only'}{' '}
          · Reuse evidence for {flow.reuseHours}h
        </p>
        <p>
          Verified → {flow.verified} · Partial → {flow.partial} · Reviewed → {flow.reviewed} · After result →{' '}
          {flow.afterResult ?? 'recheck'}
        </p>
        <p>
          Scope · {flow.scope ?? 'open'} {flow.alternatives && ' · ' + flow.alternatives + ' proposals'}
        </p>
        {Object.entries(flow.method ?? {}).map(([stage, method]) => (
          <p key={stage}>
            <strong>{stage}</strong> · {method}
          </p>
        ))}
        {cycle.id && (
          <p className="or-links">
            <a href={'#goals/' + goalId + '/engine/' + cycle.id}>
              Run link · {cycle.id} <ArrowUpRight />
            </a>
          </p>
        )}
      </div>
    </details>
  );
}

function Options({ ranking }: { ranking: GoalRanking }) {
  const options = comparedOptions(ranking);
  if (!options.length) return <small>No other moves were offered.</small>;
  return (
    <details className="or-options">
      <summary>
        {ranking.selected === undefined ? 'Options considered' : 'Alternatives'} · {options.length}
      </summary>
      {options.map((option, i) => (
        <div key={i}>
          <strong>
            {moveNames[option.kind]} · {option.title}
          </strong>
          {option.why && <p>{option.why}</p>}
          {option.tradeoff ? (
            <>
              <p>
                <b>Expected impact</b> · {option.impact}
              </p>
              <p>
                <b>Effort</b> · {option.effort}
              </p>
              <p>
                <b>Why deferred</b> · {option.tradeoff}
              </p>
            </>
          ) : (
            <small>No comparison recorded</small>
          )}
        </div>
      ))}
    </details>
  );
}

export function Activity({ events }: { events: GoalCycle['events'] }) {
  return (
    <ol className="or-activity">
      {events.map((e, i) => (
        <li key={i}>
          <time>{clock(e.at)}</time>
          <span>
            <b>{e.stage}</b> · {e.detail}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function MoveDetail({
  move,
  history,
  openProblem,
}: { move: TraceMove; history: GoalGraph; openProblem: (id: string) => void }) {
  const { decision: d, ranking, outcome, problemId, actionId, events, rules } = move;
  const option = ranking && ranking.selected !== undefined ? ranking.options[ranking.selected] : undefined;
  const duration = !move.stop && elapsed(d.at, ranking?.finishedAt);
  const effort = option?.effort ?? ranking?.stopEffort;
  const agent = ranking?.agent;
  const finding = outcome?.findingId && history.findings.find((f) => f.id === outcome.findingId);
  const problem = history.problems.find((p) => p.id === problemId);
  const action = history.actions.find((a) => a.id === actionId);
  const assessment = rules.find((s) => s.kind === 'action_selection' || s.kind === 'prototype_gate');
  return (
    <section className="or-detail" aria-label="Move details">
      <div className="or-heading">
        <small>
          {clock(d.at)} {duration && ' · ' + duration} · {epistemicGearMeta[d.gear].label}
        </small>
        <div className="or-links">
          {problem && (
            <button onClick={() => openProblem(problem.id)}>
              Problem <ArrowUpRight />
            </button>
          )}
          {action && (
            <button onClick={() => openProblem(action.id)}>
              Action <ArrowUpRight />
            </button>
          )}
          {d.resultId && action && (
            <a href={'#results/' + action.id + '/' + d.resultId}>
              Result <ArrowUpRight />
            </a>
          )}
        </div>
      </div>
      <h4>{d.subject}</h4>
      {outcome && (
        <div className="or-outcome" data-status={outcome.status}>
          <b>{move.status}</b>
          <p>{outcome.detail}</p>
          {outcome.ideas?.map((title, i) => (
            <p key={i}>
              {i + 1}. {title}
            </p>
          ))}
          {finding && (finding.limitations.length > 0 || finding.evidence.length > 0) && (
            <details>
              <summary>Evidence and limits · {finding.evidence.length} sources</summary>
              {finding.evidence.map((e) => (
                <p key={e.id}>
                  {e.label}
                  {e.caution && ' · ' + e.caution}
                </p>
              ))}
              {finding.limitations.map((limit) => (
                <p key={limit}>{limit}</p>
              ))}
            </details>
          )}
        </div>
      )}
      {!outcome && !move.stop && (
        <p>
          {move.active
            ? (events.at(-1)?.detail ?? 'Starting work…')
            : 'No final outcome was saved for this move.'}
        </p>
      )}
      <div>
        <b>{move.stop ? 'Why stop here' : 'Why this move'}</b>
        <p>{d.reason}</p>
      </div>
      {d.detail && (
        <div>
          <b>Expected impact</b>
          <p>{d.detail}</p>
        </div>
      )}
      {effort && (
        <div>
          <b>Estimated effort</b>
          <p>{effort}</p>
        </div>
      )}
      {ranking ? (
        <Options ranking={ranking} />
      ) : (
        <small>Effort and alternatives weren’t saved for this run.</small>
      )}
      <details>
        <summary>Decision details and activity</summary>
        {agent && (
          <p>
            {agentNames[agent.provider]} · {agent.model || 'CLI default model'}
            {agent.effort && ' · ' + agent.effort + ' effort'}
          </p>
        )}
        <p>
          {d.rule}
          {ranking && ' · ' + elapsed(ranking.at, d.at) + ' to choose'}
        </p>
        {ranking?.diagnosis && (
          <>
            <p>
              <b>Constraint at selection</b> · {ranking.diagnosis.limitingFactor}
            </p>
            {ranking.diagnosis.workingModel && (
              <p>
                <b>Working assumption</b> · {ranking.diagnosis.workingModel.assumption}
              </p>
            )}
          </>
        )}
        {option?.why && (
          <p>
            <b>Input</b> · {option.why}
          </p>
        )}
        {assessment && (
          <p>
            {assessment.rule} · {assessment.detail || assessment.reason}
          </p>
        )}
        <Activity events={events} />
      </details>
    </section>
  );
}
