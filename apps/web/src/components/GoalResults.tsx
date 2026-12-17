import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, ChartNoAxesCombined, CalendarDays, GitBranch, Plus } from 'lucide-react';
import {
  resultDelta,
  resultPeriod,
  resultVerdicts,
  type GoalActionSummary,
  type GoalResult,
  type DashboardSnapshot,
  type ResultVerdict,
} from '@rodeo/protocol';
import { Button } from './ui/button';
import { api } from '../api';
import './results.css';

export function resultGroups(actions: GoalActionSummary[], results: GoalResult[]) {
  const rows = new Map<
    string,
    { id: string; title: string; question: string; latest?: GoalResult; released: boolean; count: number }
  >();
  for (const result of results) {
    const row = rows.get(result.actionId);
    if (row) row.count++;
    else
      rows.set(result.actionId, {
        id: result.actionId,
        title: result.actionTitle,
        question: result.observation.title,
        latest: result,
        released: true,
        count: 1,
      });
  }
  for (const action of actions) {
    const plan = action.actionState.observation;
    if (!plan || rows.has(action.id)) continue;
    rows.set(action.id, {
      id: action.id,
      title: action.title,
      question: plan.title,
      released: !!plan.release,
      count: 0,
    });
  }
  return [...rows.values()];
}
export function ResultRows({ rows }: { rows: ReturnType<typeof resultGroups> }) {
  return (
    <section className="gc-interventions gr-rows" aria-label="Results">
      {!rows.length && <p>No results yet. When an action has a measurement plan, it will appear here.</p>}
      {rows.map(({ id, title, question, latest, released, count }) => (
        <article key={id}>
          <div>
            <div className="ga-status">
              {latest ? (
                <>
                  <b data-verdict={latest.verdict}>{latest.verdict}</b>
                  <span>{resultPeriod(latest)}</span>
                  {latest.measure && (
                    <span>
                      {latest.measure.label} · {latest.measure.observed}{' '}
                      {resultDelta(latest.measure) && '(' + resultDelta(latest.measure) + ')'}
                    </span>
                  )}
                </>
              ) : (
                <b>{released ? 'Awaiting first reading' : 'Awaiting release'}</b>
              )}
            </div>
            <button
              className="ga-title"
              onClick={() => {
                location.hash = '#results/' + id;
              }}
            >
              {question}
            </button>
            {latest && <p>{latest.conclusion}</p>}
            <div className="ga-source">
              <GitBranch size={13} />
              {title}
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              location.hash = '#results/' + id;
            }}
          >
            {latest ? 'View results · ' + count : released ? 'Add result' : 'View plan'} <ArrowRight />
          </Button>
        </article>
      ))}
    </section>
  );
}

type Props = {
  snapshot: DashboardSnapshot;
  selected: string;
  openGoal: (id?: string) => void;
  openProblem: (id: string) => void;
  refresh: () => Promise<void>;
};
export function GoalResults({ snapshot, selected, openGoal, openProblem, refresh }: Props) {
  const [actionId, request] = selected.split('/');
  const resultId = request === 'new' ? undefined : request;
  const action = snapshot.goalActions?.find((a) => a.id === actionId);
  const history = (snapshot.goalResults ?? []).filter((r) => r.actionId === actionId);
  const current = resultId ? history.find((r) => r.id === resultId) : history[0];
  const plan = action?.actionState.observation;
  const [editing, setEditing] = useState(request === 'new');
  const goalId = action?.goalId ?? history[0]?.goalId;
  const goal = snapshot.goals.find((g) => g.id === goalId);
  const source = action?.actionOrigin ?? current?.origin;
  const available = snapshot.problems?.some((p) => p.id === source?.problemId);
  const observation = editing ? plan : (current?.observation ?? plan);
  const release = observation?.release;
  const canRecord = action && action.actionState.phase === 'complete' && plan?.release && !action.dropReason;
  useEffect(() => {
    setEditing(request === 'new');
  }, [selected]);
  return (
    <div className="view-container problems goal-space gr-page">
      <div className="problem-line">
        <button className="gr-back" onClick={() => openGoal(goalId)}>
          <ArrowLeft size={14} />
          {goal?.title ?? 'Goals'}
        </button>
        {action && (
          <Button variant="outline" size="sm" onClick={() => openProblem(actionId)}>
            <GitBranch />
            Open action
          </Button>
        )}
      </div>
      <section className="problem-panel gr-header">
        <div className="gr-label">
          <ChartNoAxesCombined size={16} /> Results <span>· {history.length} recorded</span>
        </div>
        <h2>{action?.title ?? current?.actionTitle ?? 'Action unavailable'}</h2>
        {source && (
          <div className="gr-origin">
            Source problem{' '}
            {available ? (
              <button onClick={() => openProblem(source.problemId)}>{source.title} ↗</button>
            ) : (
              source.title
            )}
          </div>
        )}
      </section>
      <div className="gr-columns">
        <section className="problem-panel gr-main">
          <div className="problem-line">
            <h3>{editing ? 'Record a result' : 'Observations'}</h3>
            {canRecord && !editing && (
              <Button size="sm" onClick={() => setEditing(true)}>
                <Plus />
                Add result
              </Button>
            )}
          </div>
          {editing && canRecord ? (
            <ReportForm
              key={plan.planId}
              action={action}
              cancel={() => setEditing(false)}
              saved={async (r) => {
                await refresh();
                setEditing(false);
                location.hash = '#results/' + actionId + '/' + r.id;
              }}
            />
          ) : (
            <>
              {resultId && !current && <p role="alert">This result is unavailable.</p>}
              {!history.length && observation && (
                <div className="gr-empty">
                  <CalendarDays size={22} />
                  <h3>{release ? 'Awaiting first reading' : 'Awaiting release'}</h3>
                  <p>
                    {release
                      ? release.tracking
                        ? 'Rodeo will look for a new ' +
                          release.tracking.metricLabel +
                          ' reading on the next goal run. You can also add a dated report.'
                        : 'Add a report with the dates, evidence and your assessment of the change.'
                      : action?.actionState.phase === 'release'
                        ? 'Confirm launch in the action to start tracking impact.'
                        : 'Observations start after launch. ' +
                          (action ? 'Current step · ' + action.actionState.label : '')}
                  </p>
                </div>
              )}
              {current && <ResultDetail result={current} />}
              {history.length > 1 && (
                <div className="gr-history">
                  <h4>History</h4>
                  {history.map((r) => (
                    <button
                      key={r.id}
                      aria-pressed={current === r}
                      onClick={() => {
                        location.hash = '#results/' + actionId + '/' + r.id;
                      }}
                    >
                      <span>
                        {resultPeriod(r)}
                        <small>{r.source}</small>
                      </span>
                      <b data-verdict={r.verdict}>{r.verdict}</b>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
        {observation && (
          <aside className="problem-panel gr-aside">
            <h3>Measurement plan</h3>
            <strong>{observation.title}</strong>
            <p>{observation.instruction}</p>
            <h4>Decision rule</h4>
            <p>{observation.criterion}</p>
            {!!observation.supporting?.length && (
              <>
                <h4>Related findings</h4>
                {observation.supporting.map((f) => (
                  <p key={f.passId}>
                    <button className="gr-back" onClick={() => openProblem(f.problemId)}>
                      {f.title} ↗
                    </button>
                    {f.checkedAt.slice(0, 10)} · {f.answer}
                  </p>
                ))}
              </>
            )}
            {release && (
              <>
                <h4>Released · {release.day} UTC</h4>
                <p>{release.reference}</p>
                {release.tracking && (
                  <>
                    <h4>Goal at release</h4>
                    <p>
                      {release.tracking.metricLabel} · Target {release.tracking.targetValue}
                      {release.tracking.baseline && (
                        <>
                          <br />
                          Last reading {release.tracking.baseline.value} ·{' '}
                          {release.tracking.baseline.at.slice(0, 10)}
                        </>
                      )}
                    </p>
                  </>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function ResultDetail({ result: r }: { result: GoalResult }) {
  const m = r.measure;
  return (
    <article className="gr-detail">
      <div className="ga-status">
        <b data-verdict={r.verdict}>{r.verdict}</b>
        <span>
          {r.kind === 'reading' ? 'Goal reading' : r.kind === 'legacy' ? 'Earlier report' : 'Report'} ·{' '}
          {resultPeriod(r)}
        </span>
      </div>
      {m && (
        <div className="gr-values">
          <div>
            <small>{m.label}</small>
            <strong>{m.observed}</strong>
          </div>
          {m.baseline !== undefined && (
            <>
              <div>
                <small>Baseline</small>
                <strong>{m.baseline}</strong>
              </div>
              <div>
                <small>Change</small>
                <strong>{resultDelta(m) ?? '—'}</strong>
              </div>
            </>
          )}
        </div>
      )}
      <h4>Conclusion</h4>
      <p>{r.conclusion}</p>
      <h4>Evidence · {r.source}</h4>
      <p>{r.evidence}</p>
      <small>Recorded {new Date(r.at).toLocaleString()}</small>
    </article>
  );
}

function ReportForm({
  action,
  cancel,
  saved,
}: {
  action: GoalActionSummary;
  cancel: () => void;
  saved: (r: GoalResult) => Promise<void>;
}) {
  const plan = action.actionState.observation!;
  const release = plan.release!;
  const [error, warn] = useState('');
  const [busy, setBusy] = useState(false);
  const [verdict, choose] = useState<ResultVerdict>('Inconclusive');
  const today = new Date().toISOString().slice(0, 10);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const get = (name: string) => String(fields.get(name) ?? '').trim();
    const label = get('label'),
      observed = get('observed'),
      baseline = get('baseline');
    if ((label || observed || baseline) && (!label || !observed))
      return warn('Enter the metric and observed value together.');
    warn('');
    setBusy(true);
    try {
      const result = await api.recordResult(action.id, {
        revision: action.revision,
        planId: plan.planId,
        start: get('start'),
        end: get('end'),
        source: get('source'),
        evidence: get('evidence'),
        conclusion: get('conclusion'),
        verdict,
        measure: label
          ? { label, observed: Number(observed), baseline: baseline ? Number(baseline) : undefined }
          : undefined,
      });
      await saved(result);
    } catch (e) {
      warn((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="gr-form" onSubmit={submit}>
      <div className="gr-inputs">
        <label>
          Start (UTC)
          <input required type="date" min={release.day} max={today} name="start" />
        </label>
        <label>
          End (UTC)
          <input required type="date" min={release.day} max={today} name="end" />
        </label>
      </div>
      <div className="gr-inputs">
        <label>
          Metric
          <input name="label" placeholder={release.tracking?.metricLabel ?? 'Optional'} maxLength={100} />
        </label>
        <label>
          Baseline
          <input name="baseline" type="number" step="any" placeholder="Optional" />
        </label>
        <label>
          Observed
          <input name="observed" type="number" step="any" placeholder="Value" />
        </label>
      </div>
      <label>
        Source
        <input name="source" required maxLength={240} placeholder="Report or query reference" />
      </label>
      <label>
        Evidence
        <textarea
          name="evidence"
          required
          maxLength={3000}
          rows={3}
          placeholder="Include coverage, sample size and limitations. Omit personal data and secrets."
        />
      </label>
      <fieldset>
        <legend>Impact on the goal</legend>
        {resultVerdicts.map((v) => (
          <button key={v} type="button" aria-pressed={verdict === v} onClick={() => choose(v)}>
            {v}
          </button>
        ))}
      </fieldset>
      <label>
        Conclusion
        <textarea
          name="conclusion"
          required
          maxLength={1200}
          rows={2}
          placeholder="What changed? What should Rodeo check next?"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="problem-line">
        <Button type="button" disabled={busy} variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save result'}
        </Button>
      </div>
    </form>
  );
}
