import { uiText } from '../workspaceText';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, CalendarDays, ChartColumn } from 'lucide-react';
import { agentNames, type ProviderId, type TokenUsageHistory } from '@rodeo/protocol';
import { api, MissingApiRoute } from '../api';
import { formatMessageTimestamp } from '../utils/time';
import { LoadingScene } from './ActivityMotion';
import { agentOptions, Picker, Segments } from './Controls';
import { ProviderGlyph, RodeoIcon } from './Icons';
import { Button } from './ui/button';
import { agents, ranges, total, usageReport, type Agent, type Totals, type UsageRange, type UsageReportData } from './usageReport';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const dayTick = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthTick = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
const color = (id: ProviderId) => 'var(--' + id + ')';
const fmt = (n: number) => n ? n.toLocaleString() : '—';
const filters = [
  { value: 'all', get label() { return uiText('All agents'); }, icon: agents.map(id => <ProviderGlyph key={id} provider={id} size={14} tinted />) },
  ...agentOptions,
] as const;

function formatCost({ cost, all }: Totals) {
  if (!cost) return '—';
  const amount = cost.usd < 0.01 ? '<' + dollars.format(0.01) : dollars.format(cost.usd);
  return cost.pricedTokens < all ? amount + '*' : amount;
}

function costNote({ cost, all }: Totals) {
  if (!cost) return uiText('Pricing is unavailable for this usage.');
  const note = uiText('Standard API rates in USD. Actual charges may differ.');
  if (cost.pricedTokens === all) return note;
  const share = cost.pricedTokens / all;
  const coverage = share < .001 ? '<0.1%' : share > .999 ? '>99.9%' : percent.format(share);
  return <>{note} <span>* {uiText('Rates available for %@ of tokens.').replace('%@', coverage)}</span></>;
}

function AgentAmount({ id, amount }: { id: ProviderId; amount: number }) {
  return (
    <span>
      <ProviderGlyph provider={id} size={14} tinted />
      {agentNames[id]}
      <strong>{fmt(amount)}</strong>
    </span>
  );
}

function AgentShare({ byAgent, agent, select }: {
  byAgent: UsageReportData['byAgent'];
  agent: Agent;
  select: (agent: Agent) => void;
}) {
  const [preview, setPreview] = useState<ProviderId>();
  const largest = agents.reduce((a, b) => byAgent[a] >= byAgent[b] ? a : b);
  const active = preview ?? (agent === 'all' ? largest : agent);
  const fraction = (id: ProviderId) => byAgent.all ? byAgent[id] / byAgent.all : 0;
  const share = (id: ProviderId) => !byAgent[id] ? '—' : fraction(id) < .001 ? '<0.1%' : percent.format(fraction(id));
  return (
    <section className="card usage-share">
      <h3>{uiText('Agent share')}</h3>
      <div className="usage-ring" aria-hidden="true">
        <svg className="usage-donut" viewBox="0 0 100 100" fill="none" strokeWidth="10">
          <circle cx="50" cy="50" r="44" stroke="var(--border)" />
          {agents.map((id, i) => {
            const offset = agents.slice(0, i).reduce((sum, key) => sum + fraction(key), 0);
            return byAgent[id] > 0 && (
              <circle key={id} cx="50" cy="50" r="44" pathLength="100"
                stroke={color(id)} strokeDasharray={fraction(id) * 100 + ' 100'} strokeDashoffset={-offset * 100}
                opacity={active === id || (!preview && agent === 'all') ? 1 : .35} />
            );
          })}
        </svg>
        {byAgent.all > 0 && <ProviderGlyph provider={active} size={20} tinted />}
        <strong>{share(active)}</strong>
        <span>{byAgent.all ? agentNames[active] : uiText('No reports')}</span>
      </div>
      <div className="usage-legend" role="group" aria-label={uiText('Filter daily history by agent')}>
        {agents.map(id => (
          <button key={id} aria-pressed={agent === id}
            onMouseEnter={() => setPreview(id)} onMouseLeave={() => setPreview(undefined)}
            onFocus={() => setPreview(id)} onBlur={() => setPreview(undefined)}
            onClick={() => select(agent === id ? 'all' : id)}>
            <ProviderGlyph provider={id} size={16} tinted />
            {agentNames[id]}
            <strong>{fmt(byAgent[id])}</strong>
            <span>{share(id)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function UsagePlot({ periods, interval, agent, inspect }: Pick<UsageReportData, 'periods' | 'interval'> & {
  agent: Agent;
  inspect: (date: string) => void;
}) {
  const [active, setActive] = useState<number>();
  const peak = Math.max(1, ...periods.map(([, row]) => row.all));
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(peak / 4)));
  const step = Math.ceil(peak / 4 / unit) * unit;
  const max = step * 4;
  const last = periods.length - 1;
  const ticks = new Set([0, Math.round(last / 4), Math.round(last / 2), Math.round(last * 3 / 4), last]);
  const visible = agent === 'all' ? agents : [agent];
  const chart = interval === 'month' ? 'Monthly' : interval === 'day' ? 'Daily' : 'Hourly';
  const action = interval === 'month' ? 'View days in ' : interval === 'day' ? 'View hours on ' : '';
  return (
    <div className="usage-plot" role="group" aria-label={chart + ' token usage chart'}
      onMouseLeave={() => setActive(undefined)}>
      {[0, 1, 2, 3, 4].map(n => (
        <div key={n} className="metric-gridline" aria-hidden="true" style={{ bottom: n * 25 + '%' }}>
          <span>{compact.format(step * n)}</span>
        </div>
      ))}
      {periods.map(([period, row], i) => {
        const label = interval === 'hour' ? period : (interval === 'month' ? monthFormat : dateFormat).format(new Date(period));
        const tick = interval === 'hour' ? period : (interval === 'month' ? monthTick : dayTick).format(new Date(period));
        const amount = row.all;
        const breakdown = visible.map(id => agentNames[id] + ' ' + fmt(row[id]));
        const detail = amount ? fmt(amount) + ' tokens · ' + breakdown.join(' · ')
          + ' · ' + uiText('Estimated cost') + ' ' + formatCost(row) : uiText('No usage reported');
        return (
          <button key={period} className="usage-column" tabIndex={i === 0 ? 0 : -1}
            aria-label={(amount ? action : '') + label + ' · ' + detail}
            data-active={active === i} data-open={!!amount && !!action}
            onFocus={() => setActive(i)} onBlur={() => setActive(undefined)}
            onMouseEnter={() => setActive(i)}
            onClick={() => amount && action ? inspect(period) : setActive(i)}
            onKeyDown={event => {
              const button = event.currentTarget;
              if (event.key === 'ArrowLeft') (button.previousElementSibling as HTMLElement)?.focus();
              if (event.key === 'ArrowRight') (button.nextElementSibling as HTMLElement)?.focus();
              if (event.key === 'Escape') button.blur();
            }}>
            <span className="usage-stack" style={{ height: (amount / max * 100) + '%' }}>
              {visible.map(id => (
                <span key={id} style={{ flex: row[id], background: color(id) }} />
              ))}
            </span>
            {(ticks.has(i) || last === 6) && (
              <span className="usage-tick" data-minor={i !== 0 && i !== last && i !== Math.round(last / 2)}>
                {tick}
              </span>
            )}
            {active === i && (
              <span className="usage-tooltip" aria-hidden="true" style={{
                left: `clamp(0px, ${(i + .5) / periods.length * 100}% - var(--tip-width) / 2, 100% - var(--tip-width))`,
                bottom: Math.min(85, amount / max * 100) + '%',
              }}>
                <b>{label}</b>
                {amount ? (
                  <>
                    {visible.map(id => <AgentAmount key={id} id={id} amount={row[id]} />)}
                    {agent === 'all' && <span className="usage-tooltip-total">{uiText('Total')}<strong>{fmt(amount)}</strong></span>}
                    <span>{uiText('Estimated cost')}<strong>{formatCost(row)}</strong></span>
                  </>
                ) : uiText('No usage reported')}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function UsageDate({ day, row, peak }: { day: string; row: Record<ProviderId, number>; peak: number }) {
  const [hovered, setHovered] = useState<ProviderId>();
  return (
    <div className="usage-date">
      <time dateTime={day}>{dateFormat.format(new Date(day))}</time>
      <span className="usage-bars" aria-hidden="true" onMouseLeave={() => setHovered(undefined)}>
        {agents.map(id => (
          <span key={id} onMouseEnter={() => setHovered(id)}
            style={{ width: (row[id] / peak * 100) + '%', background: color(id) }} />
        ))}
      </span>
      {hovered && (
        <span className="usage-tooltip" aria-hidden="true">
          <AgentAmount id={hovered} amount={row[hovered]} />
        </span>
      )}
    </div>
  );
}

function Columns({ row }: { row: UsageReportData['sum'] }) {
  return (
    <>
      <td>{formatCost(row)}</td>
      <td>{row.inputTokens.toLocaleString()}</td>
      <td>{row.cachedInputTokens.toLocaleString()}</td>
      <td>{(row.inputTokens - row.cachedInputTokens).toLocaleString()}</td>
      <td>{row.inputTokens ? (100 * row.cachedInputTokens / row.inputTokens).toFixed(1) + '%' : '—'}</td>
      <td>{row.outputTokens.toLocaleString()}</td>
      <td>{total(row).toLocaleString()}</td>
    </>
  );
}

export function UsageReport({ history }: { history: TokenUsageHistory }) {
  const [range, setRange] = useState<UsageRange>('all');
  const [agent, setAgent] = useState<Agent>('all');
  const selected = filters.find(option => option.value === agent)!;
  const { from, to, interval, periods, byAgent, sum, days } = usageReport(history, range, agent);
  const peak = Math.max(1, ...days.map(([, row]) => total(row)));
  function inspect(date: string) {
    if (interval === 'month') setRange({ month: date.slice(0, 7) });
    else if (typeof range !== 'object' || !('day' in range)) setRange({ day: date, previous: range });
  }
  return (
    <>
      <div className="system-line system-heading usage-range">
        <div>
          {typeof range === 'object' ? (
            <Button variant="ghost" size="sm" onClick={() => setRange('day' in range ? range.previous : 'all')}>
              <ArrowLeft size={14} /> {'day' in range ? uiText('Back to days') : uiText('All months')}
            </Button>
          ) : <CalendarDays size={14} />}
          {dateFormat.formatRange(new Date(from), new Date(to))}
        </div>
        <Segments label={uiText('Date range')} value={typeof range === 'object' ? '' : range} options={ranges}
          onChange={value => value && setRange(value)} />
      </div>
      <div className="usage-charts">
        <section className="card usage-trend">
          <div className="system-line">
            <h3>{interval === 'month' ? uiText('Monthly usage') : interval === 'day' ? uiText('Daily usage') : uiText('Hourly usage')}</h3>
            <Picker<Agent> label={uiText('Filter by agent')} className="compact-select" value={agent} onChange={setAgent}
              options={filters} />
          </div>
          {days.length ? (
            <>
              <div className="usage-amount">
                <span><strong>{fmt(total(sum))}</strong> {uiText('tokens total')}</span>
                <span><strong>{formatCost(sum)}</strong> {uiText('estimated cost')}</span>
              </div>
              <p className="usage-cost-note">{costNote(sum)}</p>
              <UsagePlot key={from + to + agent} periods={periods} interval={interval} agent={agent} inspect={inspect} />
              <p>{interval === 'month' ? uiText('Select a month to see daily usage.')
                : interval === 'day' ? uiText('Select a day to see hourly usage.') : history.timeZone}</p>
            </>
          ) : <p role="status">{uiText('No token usage reported for this selection.')}</p>}
        </section>
        <AgentShare byAgent={byAgent} agent={agent} select={setAgent} />
      </div>
      {days.length > 0 && (
        <>
          <div className="system-line system-heading">
            <div>
              <h3 className="usage-history-title">{uiText('Daily history ·')} <span>{selected.icon}</span> {selected.label}</h3>
              <p>{uiText('Total tokens = input + output. Input already includes cache reads.')}</p>
            </div>
            <span>{history.timeZone}</span>
          </div>
          <div className="card usage-table">
            <table aria-label={uiText('Daily token usage')}>
              <thead>
                <tr>
                  <th scope="col">{uiText('Date')}</th>
                  <th scope="col">{uiText('Estimated cost')}</th>
                  <th scope="col">{uiText('Input')}</th>
                  <th scope="col">{uiText('Cached input')}</th>
                  <th scope="col">{uiText('Uncached input')}</th>
                  <th scope="col">{uiText('Cached %')}</th>
                  <th scope="col">{uiText('Output')}</th>
                  <th scope="col">{uiText('Total tokens')}</th>
                </tr>
              </thead>
              <tbody>
                <tr className="usage-total">
                  <th scope="row">{uiText('Total')}</th>
                  <Columns row={sum} />
                </tr>
                {days.map(([day, row]) => (
                  <tr key={day}>
                    <th scope="row">
                      <UsageDate day={day} row={row} peak={peak} />
                    </th>
                    <Columns row={row} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

export function TokenUsage() {
  const [history, setHistory] = useState<TokenUsageHistory>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh() {
      setBusy(true);
      try {
        const data = await api.getTokenUsage();
        if (active) {
          setHistory(data);
          setError('');
        }
      } catch (err) {
        if (active) setError(err instanceof MissingApiRoute
          ? uiText('Restart the session host after active runs finish to enable token history.')
          : uiText('Could not refresh token history. Try again.'));
      } finally {
        if (active) {
          setBusy(false);
          timer = window.setTimeout(check, 120000);
        }
      }
    }
    function check() {
      if (document.hidden) timer = window.setTimeout(check, 120000);
      else void refresh();
    }
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [revision]);

  return (
    <div className="view-container system-overview token-usage">
      <div className="page-head">
        <div>
          <h2 className="page-title"><ChartColumn size={19} /> {uiText('Usage')}</h2>
          <p className="page-sub">{uiText('Tokens reported by local CLIs across all projects, including work outside Rodeo.')}</p>
        </div>
        <div className="system-refresh">
          {history && <span>{uiText('Updated')} {formatMessageTimestamp(history.checkedAt)}</span>}
          <Button variant="outline" size="sm" busyLabel={busy && 'Scanning…'} onClick={() => setRevision(n => n + 1)}>
            <RodeoIcon name="refresh" size={14} /> {uiText('Refresh')}</Button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {history?.partial && <p role="alert">{uiText('Some session logs could not be read. Totals may be incomplete.')}</p>}
      {!history && busy && <LoadingScene>{uiText('Reading token counts from local sessions…')}</LoadingScene>}
      {history && <UsageReport history={history} />}
    </div>
  );
}
