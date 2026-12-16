import { Picker, Segments } from './Controls';
import { useId, useState, type CSSProperties } from 'react';
import type { ReportMetric, ReportSnapshot, ReportView, SavedCheckSeries } from '@rodeo/protocol';
import { ChartColumn, ChartLine, Table2, AlignLeft } from 'lucide-react';
import { formatMessageTimestamp } from '../utils/time';

const metrics = {
  accounts: ['Accounts now', 'Supabase', 'var(--success)'],
  signups: ['Signups', 'Supabase', 'var(--success)'],
  visitors: ['Unique users', 'GA4', 'var(--series-visitors)'],
  sessions: ['Sessions', 'GA4', 'var(--agy)'],
  chatSessions: ['Sessions with chat', 'GA4', 'var(--series-chat)'],
  clicks: ['Search clicks', 'Search Console', 'var(--warn)'],
  impressions: ['Impressions', 'Search Console', 'var(--series-search)'],
} as const;
const views = [
  ['line', 'Line', ChartLine],
  ['bar', 'Bars', ChartColumn],
  ['table', 'Table', Table2],
  ['summary', 'Summary', AlignLeft],
] as const;
const dayLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const fmt = (n?: number) => (n === undefined ? '—' : n.toLocaleString());
const day = (date: string) => dayLabel.format(new Date(date));
function dates(report: ReportSnapshot) {
  return Array.from({ length: 7 }, (_, i) =>
    new Date(Date.parse(report.startDate) + i * 86400000).toISOString().slice(0, 10)
  );
}
function chartPath(values: (number | undefined)[], max: number) {
  return values
    .map((v, i) =>
      v === undefined
        ? ''
        : (values[i - 1] === undefined ? 'M' : 'L') + (i * 100 + 50) + ' ' + (160 - (160 * v) / max)
    )
    .join(' ');
}
function MetricChart({
  report,
  metric,
  view,
}: {
  report: ReportSnapshot;
  metric: ReportMetric;
  view: ReportView;
}) {
  const [active, setActive] = useState<number>();
  const id = useId();
  const days = dates(report);
  const values = days.map((d) => report.daily[d]?.[metric]);
  const top = Math.max(1, ...values.map((n) => n ?? 0));
  const step = Math.max(1, Math.ceil(top / 4));
  const max = step * 4;
  const [title, source, color] = metrics[metric];
  const points = chartPath(values, max);
  return (
    <div className="metric-chart" style={{ '--series': color } as CSSProperties}>
      <div className="report-row">
        <strong>
          {title} <small>· {source}</small>
        </strong>
        <span className="metric-readout">
          {active === undefined ? 'Daily values' : day(days[active]) + ' · ' + fmt(values[active])}
        </span>
      </div>
      <div className="metric-plot" onMouseLeave={() => setActive(undefined)}>
        {[0, 1, 2, 3, 4].map((n) => (
          <div className="metric-gridline" key={n} style={{ bottom: n * 25 + '%' }}>
            <span>{fmt(n * step)}</span>
          </div>
        ))}
        <svg viewBox="0 0 700 160" preserveAspectRatio="none" aria-hidden="true">
          {view === 'bar' ? (
            values.map(
              (v, i) =>
                v !== undefined && (
                  <rect
                    key={i}
                    x={i * 100 + 27}
                    y={160 - (160 * v) / max}
                    width="46"
                    height={(160 * v) / max}
                    rx="4"
                    fill={color}
                    opacity={active === undefined || active === i ? 0.94 : 0.55}
                  />
                )
            )
          ) : (
            <>
              <defs>
                <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor={color} stopOpacity=".28" />
                  <stop offset="1" stopColor={color} stopOpacity=".015" />
                </linearGradient>
              </defs>
              {values.every((v) => v !== undefined) && (
                <path fill={'url(#' + id + ')'} d={points + ' L650 160 L50 160 Z'} />
              )}
              <path
                d={points}
                fill="none"
                stroke={color}
                strokeWidth="2.4"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
        {days.map((date, i) => {
          const value = values[i];
          return (
            <button
              key={date}
              className={'metric-day' + (active === i ? ' selected' : '')}
              aria-label={
                day(date) + ' · ' + title + ' · ' + (value === undefined ? 'No data' : fmt(value))
              }
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onClick={() => setActive(i)}
              onBlur={() => setActive(undefined)}
            >
              {value !== undefined && (view === 'line' || value === 0) && (
                <i style={{ bottom: (100 * value) / max + '%' }} />
              )}
              <b style={{ bottom: (value === undefined ? 0 : (100 * value) / max) + '%' }}>
                {fmt(value)}
              </b>
              <span>{day(date)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Breakdown({ report, view }: { report: ReportSnapshot; view: ReportView }) {
  const [choice, setChoice] = useState<ReportMetric>('visitors');
  const days = dates(report);
  const keys = (Object.keys(metrics) as ReportMetric[]).filter(
    (k) => report.totals[k] !== undefined
  );
  const daily = keys.filter((k) => days.some((d) => report.daily[d]?.[k] !== undefined));
  const selected = daily.includes(choice) ? choice : daily[0];
  const chart = view === 'line' || view === 'bar';
  const { clicks, impressions, chatSessions, sessions } = report.totals;
  return (
    <>
      <div className="metric-cards">
        {keys.map((key) => {
          const [title, source, color] = metrics[key];
          const values = days.map((d) => report.daily[d]?.[key]);
          const peak = Math.max(1, ...values.map((v) => v ?? 0));
          const enabled = chart && daily.includes(key);
          const ratio =
            key === 'clicks' && impressions && clicks !== undefined
              ? ((100 * clicks) / impressions).toFixed(2) + '% CTR'
              : key === 'chatSessions' && sessions && chatSessions !== undefined
                ? ((100 * chatSessions) / sessions).toFixed(1) + '% of sessions'
                : undefined;
          return (
            <button
              key={key}
              className="metric-card"
              style={{ '--series': color } as CSSProperties}
              disabled={!enabled}
              aria-pressed={enabled ? selected === key : undefined}
              onClick={() => setChoice(key)}
            >
              <span>{title}</span>
              <strong>{fmt(report.totals[key])}</strong>
              <small>{ratio || source}</small>
              {daily.includes(key) && (
                <svg viewBox="0 0 700 180" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    d={chartPath(values, peak)}
                    stroke={color}
                    strokeWidth="1.7"
                    vectorEffect="non-scaling-stroke"
                    fill="none"
                    strokeLinejoin="round"
                  />
                  {values.map(
                    (v, i) =>
                      v !== undefined && (
                        <circle
                          key={i}
                          cx={50 + i * 100}
                          cy={160 - (160 * v) / peak}
                          r="9"
                          fill={color}
                        />
                      )
                  )}
                </svg>
              )}
            </button>
          );
        })}
      </div>
      {selected && chart && (
        <MetricChart key={selected} report={report} metric={selected} view={view} />
      )}
      {view === 'table' && daily.length > 0 && (
        <div className="report-table">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                {daily.map((k) => (
                  <th key={k}>{metrics[k][0]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((date) => (
                <tr key={date}>
                  <th>{day(date)}</th>
                  {daily.map((k) => (
                    <td key={k}>{fmt(report.daily[date]?.[k])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Week</th>
                {daily.map((k) => (
                  <td key={k}>{fmt(report.totals[k])}</td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {daily.some((k) => days.some((d) => report.daily[d]?.[k] === undefined)) && (
        <small>— No value reported for this day.</small>
      )}
    </>
  );
}

export function CheckReport({ series }: { series: SavedCheckSeries }) {
  const [view, setView] = useState<ReportView>(series.reportView ?? 'bar');
  const [selected, setSelected] = useState('');
  const entry = series.entries.find((e) => e.id === selected) ?? series.entries[0];
  if (!entry) return <p className="page-sub">Run this check to collect the first snapshot.</p>;
  const report = entry.report;
  return (
    <section className="check-report" aria-label={series.title + ' results'}>
      <div className="report-row">
        <div className="report-info">
          <span className={entry.status === 'warn' ? 'incomplete' : ''}>
            {entry.status === 'warn' ? 'Incomplete' : 'Collected'}
          </span>
          {report && (
            <strong>
              {day(report.startDate)} – {day(report.endDate)}, {report.endDate.slice(0, 4)}
            </strong>
          )}
          <Picker
            label="Saved snapshot"
            value={selected}
            onChange={(next) => setSelected(next)}
            className="compact-select"
            options={series.entries.map((e, i) => ({
              value: i === 0 ? '' : e.id,
              label: (i === 0 ? 'Latest · ' : '') + formatMessageTimestamp(e.createdAt),
            }))}
          />
        </div>
        {report && (
          <Segments
            className="report-views"
            label="Report view"
            value={view}
            onChange={setView}
            options={views.map(([value, label, Icon]) => ({
              value,
              label,
              icon: <Icon size={13} />,
            }))}
          />
        )}
      </div>
      {!report || view === 'summary' ? (
        <p className="report-text">{entry.summary}</p>
      ) : (
        <Breakdown key={entry.id} report={report} view={view} />
      )}
      {!report && (
        <small>This snapshot only has a summary. Run the check again to collect daily data.</small>
      )}
      {report?.notices.map((note) => (
        <small key={note}>{note}</small>
      ))}
    </section>
  );
}
