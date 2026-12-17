import { useState } from 'react';
import {
  ArrowRight,
  ChartNoAxesColumn,
  Database,
  FileSearch,
  Pencil,
  Target,
  CircleAlert,
  History,
  Telescope,
} from 'lucide-react';
import {
  pendingPass,
  investigationKnowledge,
  agentNames,
  type WorkRecord,
  type InvestigationAction,
  type SupervisorPass,
} from '@rodeo/protocol';
import { Button } from './ui/button';
import { RodeoMark } from './Icons';
import { needLabels, decisionLabel } from './decisionFlow';
import './findings.css';

function stamp(at: string) {
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function dailyValues(pass: SupervisorPass) {
  const source = pass.observation;
  if (pass.route?.action !== 'analytics' || !source?.text.startsWith('Daily total users · last 14'))
    return null;
  const days = [...source.text.matchAll(/^(\d{4}-\d\d-\d\d) · (\d+)$/gm)].map(([, date, n]) => ({
    date,
    count: Number(n),
  }));
  if (!days.length) return null;
  return days;
}
function DailyReadings({ pass }: { pass: SupervisorPass }) {
  const days = dailyValues(pass);
  if (!days) return null;
  const source = pass.observation!;
  const peak = Math.max(...days.map((d) => d.count), 1);
  return (
    <figure className="fk-trend">
      <figcaption>
        <span>
          <ChartNoAxesColumn size={15} /> {source.label}
        </span>
        <span>{days.length} of 14 days reported</span>
      </figcaption>
      <div className="fk-bars">
        {days.map((d) => (
          <div key={d.date} title={d.date + ' · ' + d.count + ' users'}>
            <strong>{d.count}</strong>
            <i style={{ height: Math.max(2, (44 * d.count) / peak) }} />
            <time dateTime={d.date}>{d.date.slice(5).replace('-', '/')}</time>
          </div>
        ))}
      </div>
      <small>
        Daily users · Collected {stamp(pass.at)}
        {days.length < 14 && ' · ' + (14 - days.length) + ' days unknown'}
      </small>
    </figure>
  );
}
type Props = {
  data: WorkRecord;
  busy: boolean;
  submit: (a: InvestigationAction) => Promise<void>;
  inspect: (p: SupervisorPass) => void;
  primary: React.ReactNode;
  clues: () => void;
  history: () => void;
};

export function FindingsCanvas({ data, busy, submit, inspect, primary, clues, history }: Props) {
  const { contract, ledger, hypotheses, paths, best, result, latest, strategy, checked } =
    investigationKnowledge(data);
  const [draft, edit] = useState<string>();
  const [expanded, expand] = useState(false);
  const [all, showAll] = useState(false);
  const [filter, setFilter] = useState<'all' | 'report' | 'repository'>('all');
  const readings = ledger
    .filter((l) => filter === 'all' || l.source.kind === filter)
    .sort((a, b) => Number(b.source.kind === 'report') - Number(a.source.kind === 'report'));
  const steps = data.passes ?? [];
  const live = latest?.status === 'running';
  const comparison =
    latest?.loop?.outcome === 'review' && latest.loop.comparison
      ? data.rounds[latest.loop.comparison - 1]?.review
      : undefined;
  const display = contract.criteria || contract.guidance.at(-1)?.text || strategy?.criteria;
  const grouped = [...(hypotheses.length ? hypotheses : paths)]
    .reverse()
    .sort(
      (a, b) =>
        Number(b.status === 'Conflicting') - Number(a.status === 'Conflicting') ||
        Number(!!b.checks.at(-1)?.route?.strategy) - Number(!!a.checks.at(-1)?.route?.strategy) ||
        Number(b.status === 'Supported') - Number(a.status === 'Supported')
    );
  const retries = steps.filter((p) => p.stage === 'collect' && p.status === 'failed');
  const pending = pendingPass(data);
  const outcome = pending?.loop?.outcome;
  const blocked = outcome === 'blocked';
  const answer = comparison?.rationale ?? result.answer;
  const needsInput = outcome === 'input';
  const next = needsInput ? pending?.loop?.reason : (comparison?.nextStep ?? result.next);
  const gap = blocked && !result.gap ? pending?.loop?.reason : result.gap;
  const recent = steps.filter((p, i) => !p.loop || p.loop.id !== steps[i + 1]?.loop?.id).reverse();
  const number = (p: SupervisorPass) => steps.indexOf(p) + 1;
  return (
    <div className="fk-scroll" key={data.id}>
      <div className="fk-grid">
        <main>
          <section className="fk-summary">
            <div className="fk-head">
              <h3>
                <RodeoMark size={20} />
                {comparison
                  ? 'Recommendation'
                  : result.verified
                    ? 'Verified answer'
                    : answer
                      ? 'Partial answer'
                      : 'What Rodeo found'}
              </h3>
              {best && !comparison && (
                <button onClick={() => inspect(best)}>
                  View verification <ArrowRight size={13} />
                </button>
              )}
            </div>
            {answer ? (
              <p>{answer}</p>
            ) : (
              !live &&
              !gap &&
              !next && <p>{latest?.loop?.reason ?? 'No verified findings for the current criteria yet.'}</p>
            )}
            {best && !comparison && <DailyReadings pass={best} />}
            {!live && gap && !comparison && (
              <div className="fk-next fk-blocker">
                <h4>
                  <CircleAlert size={15} />
                  {blocked ? 'Why Rodeo paused' : 'What remains uncertain'}
                </h4>
                <p>{gap}</p>
              </div>
            )}
            {next && !live && (
              <div className="fk-next">
                <h4>
                  <Telescope size={15} />
                  {needsInput ? 'Question for you' : comparison ? 'Suggested next step' : 'Next check'}
                  {blocked && result.needs && needLabels[result.needs] && ' · ' + needLabels[result.needs]}
                </h4>
                <p>{next}</p>
              </div>
            )}
            {live && (
              <div className="fk-next">
                <h4>
                  {agentNames[latest.provider]}
                  {latest.loop && ' · Step ' + latest.loop.step}
                </h4>
                <p>{latest.route?.question ?? latest.activity.at(-1)?.title}</p>
              </div>
            )}
            {!data.dropReason && (
              <div className="fk-actions">
                {primary}
                {blocked && (
                  <Button variant="outline" disabled={busy} onClick={clues}>
                    Add evidence
                  </Button>
                )}
              </div>
            )}
            {checked?.verification?.reconciliation && !comparison && (
              <details className="fk-gap" open={checked.verification.reconciliation.status === 'conflict'}>
                <summary>How the evidence compares</summary>
                <p>{checked.verification.reconciliation.detail}</p>
                <Button size="sm" variant="ghost" onClick={() => inspect(checked)}>
                  See check #{number(checked)} <ArrowRight size={13} />
                </Button>
              </details>
            )}
          </section>
          {grouped.length > 0 && (
            <details className="fk-fold">
              <summary>
                {hypotheses.length ? 'Hypotheses' : 'Earlier checks'} <small>{grouped.length}</small>
              </summary>
              <section className="fk-tree">
                {(expanded ? grouped : grouped.slice(0, 4)).map((h) => (
                  <details key={h.statement + (h.checks[0]?.id ?? '')}>
                    <summary>
                      <em data-state={h.status}>
                        {h.status}
                        {h.checks.length > 1 ? ' · ' + h.checks.length : ''}
                      </em>
                      <span>{h.statement}</span>
                    </summary>
                    <p>
                      <b>Test</b> {h.test}
                    </p>
                    {h.checks.map((p) => (
                      <button key={p.id} className="fk-test" onClick={() => inspect(p)}>
                        <b>
                          #{number(p)} · {p.route && decisionLabel(p.route)}
                        </b>
                        <span>
                          {p.verification?.conclusion ?? p.activity.at(-1)?.title ?? p.route?.question}
                        </span>
                        <ArrowRight size={14} />
                      </button>
                    ))}
                  </details>
                ))}
                {grouped.length > 4 && (
                  <button className="fk-more" onClick={() => expand(!expanded)}>
                    {expanded ? 'Show fewer' : 'Show all'}
                  </button>
                )}
              </section>
            </details>
          )}
        </main>
        <aside>
          <section className="fk-recent">
            <div className="fk-head">
              <h3>
                <History size={16} />
                Recent checks
              </h3>
              {recent.length > 3 && <button onClick={history}>View all</button>}
            </div>
            {recent.slice(0, 3).map((p, i) => {
              const v = p.verification;
              const description =
                v?.assessment?.answer || v?.conclusion || p.loop?.reason || p.activity.at(-1)?.title;
              return (
                <button key={p.id} className="fk-check" onClick={() => inspect(p)}>
                  <small>
                    {i === 0 ? 'Latest · ' : ''}
                    {new Date(p.at).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </small>
                  <strong>
                    {p.route ? decisionLabel(p.route) : 'Investigation'} <ArrowRight size={13} />
                  </strong>
                  <span>{description}</span>
                </button>
              );
            })}
          </section>
          <details className="fk-fold">
            <summary>
              <Target size={15} />
              Success criteria
            </summary>
            <section>
              <div className="fk-head">
                {!data.dropReason && draft === undefined && (
                  <button disabled={busy} onClick={() => edit(display ?? '')}>
                    <Pencil size={12} />
                    Edit
                  </button>
                )}
              </div>
              {draft !== undefined ? (
                <>
                  <textarea
                    aria-label="Success criteria"
                    maxLength={3000}
                    rows={5}
                    value={draft}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <small>Applies to future checks. Previous findings stay in History.</small>
                  <div className="fk-actions">
                    <Button
                      size="sm"
                      disabled={busy || !draft.trim() || draft.trim() === contract.criteria}
                      onClick={async () => {
                        await submit({ action: 'criteria', revision: data.revision, text: draft.trim() });
                        edit(undefined);
                      }}
                    >
                      Save criteria
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => edit(undefined)}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p>{display ?? contract.question}</p>
                  {strategy?.criteria && strategy.criteria !== display && (
                    <p>
                      <small>Rodeo’s interpretation</small>
                      <br />
                      {strategy.criteria}
                    </p>
                  )}
                  <details className="fk-brief">
                    <summary>Original question and guidance</summary>
                    <p>{data.prompt}</p>
                    {contract.guidance.map((g) => (
                      <p key={g.id}>
                        {g.id} · {g.text}
                      </p>
                    ))}
                  </details>
                </>
              )}
            </section>
          </details>
          <details className="fk-fold">
            <summary>
              <Database size={15} />
              Evidence <small>{ledger.length}</small>
            </summary>
            <section>
              <div className="fk-filters">
                {(['all', 'report', 'repository'] as const).map((k) => (
                  <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                    {k === 'report' ? 'Reports' : k === 'repository' ? 'Code' : 'All'}
                  </button>
                ))}
              </div>
              {!readings.length && <small>No readings in this view.</small>}
              {(all ? readings : readings.slice(0, 6)).map((l) => (
                <button key={l.id} className="fk-source" onClick={() => inspect(l.pass)}>
                  {l.source.kind === 'report' ? <ChartNoAxesColumn size={15} /> : <FileSearch size={15} />}
                  <span>
                    {l.source.label.replace('Tracked source · ', '')}
                    <small>
                      {l.id} · {stamp(l.at)}{' '}
                      {l.previous ? '· Earlier reading' : l.pass.basis !== data.basis ? '· Prior inputs' : ''}
                    </small>
                  </span>
                  <ArrowRight size={13} />
                </button>
              ))}
              {readings.length > 6 && (
                <button className="fk-more" onClick={() => showAll(!all)}>
                  {all ? 'Show fewer' : 'Show all ' + readings.length + ' readings'}
                </button>
              )}
              {!!retries.length && (
                <details className="fk-brief">
                  <summary>Failed reads · {retries.length}</summary>
                  {retries
                    .slice()
                    .reverse()
                    .map((p) => (
                      <button key={p.id} className="fk-source" onClick={() => inspect(p)}>
                        #{number(p)}{' '}
                        <span>
                          {p.route?.argument}
                          <small>{p.activity.at(-1)?.title}</small>
                        </span>
                        <ArrowRight size={13} />
                      </button>
                    ))}
                </details>
              )}
            </section>
          </details>
        </aside>
      </div>
    </div>
  );
}
