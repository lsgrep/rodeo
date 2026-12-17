import { useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronRight, Database, LockKeyhole, X } from 'lucide-react';

export const criteria = [
  {
    name: 'Precision',
    label: 'Injection precision',
    suffix: '%',
    target: 67,
    low: 40,
    high: 80,
    values: [52, 70, 66, 71],
    explain:
      'Of all injected memories, how many were relevant? Improve precision by at least 15 percentage points from 52%.',
  },
  {
    name: 'Tokens',
    label: 'Tokens per turn',
    suffix: '',
    target: 560,
    low: 400,
    high: 1000,
    values: [800, 520, 540, 510],
    explain:
      'Median memory tokens per turn, including turns with no injection. Reduce the median by at least 30% from 800.',
  },
  {
    name: 'Recall',
    label: 'Memory recall',
    suffix: '%',
    target: 90,
    low: 80,
    high: 100,
    values: [92, 88, 91, 93],
    explain:
      'Of turns that require memory, how many got the right memory? Allow a drop of at most two percentage points from 92%.',
  },
];
export const names = ['Baseline', 'Filter', 'Recall', 'Revised'];
const colors = ['var(--faint)', 'var(--a)', 'var(--b)', 'var(--c)'];
export const passed = (m: number, c: number) =>
  m === 1 ? criteria[m].values[c] <= criteria[m].target : criteria[m].values[c] >= criteria[m].target;
const offsets = [
  [0, 1, 0, -2, 1, 2, 0, 1, -1, 0, 2, 0, 0],
  [-10, -6, -7, -3, -4, -1, 0, -2, 1, 0, -1, 1, 0],
  [-8, -10, -5, -6, -2, -3, -1, 0, -2, 0, 1, -1, 0],
  [-3, -5, -1, 1, 0, 1, 0, 3, 1, 2, 0, 1, 0],
];
function series(m: number, c: number) {
  const metric = criteria[m];
  return offsets[c].map((v, i) => metric.values[c] + (m === 1 ? -18 : m === 2 ? -0.5 : 1) * v);
}
export function Replay({ version, inspect }: { version: string; inspect: (metric: number) => void }) {
  const [m, select] = useState(0);
  const [hover, focus] = useState<number | null>(null);
  const [hidden, hide] = useState<number[]>([]);
  const metric = criteria[m];
  const ids = version ? [0, 1, 2, 3] : [0, 1, 2];
  const label = (c: number) =>
    c === 3 ? version : c === 0 ? 'Baseline' : (c === 1 ? 'A · ' : 'B · ') + names[c];
  const x = (i: number) => (i / 12) * 640;
  const y = (n: number) => 190 - ((n - metric.low) / (metric.high - metric.low)) * 180;
  const ticks = [4, 3, 2, 1, 0].map((i) => metric.low + (i * (metric.high - metric.low)) / 4);
  const sample = hover ?? 12;
  return (
    <>
      <section className="card replay">
        <div className="spread">
          <h2>Replay results</h2>
          <div className="switch">
            {criteria.map(({ name }, i) => (
              <button key={name} aria-pressed={m === i} onClick={() => select(i)}>
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="legend">
          {ids.map((c) => (
            <button
              key={c}
              aria-pressed={!hidden.includes(c)}
              disabled={!hidden.includes(c) && hidden.length === ids.length - 1}
              onClick={() => hide(hidden.includes(c) ? hidden.filter((id) => id !== c) : [...hidden, c])}
            >
              <i style={{ background: colors[c] }} />
              {label(c)}{' '}
              <b>
                {series(m, c)[sample]}
                {metric.suffix}
              </b>
            </button>
          ))}
        </div>
        <div className="chart" onPointerLeave={() => focus(null)}>
          <svg
            viewBox="0 0 640 200"
            preserveAspectRatio="none"
            role="img"
            aria-label={metric.label + ' over 600 test turns'}
          >
            <defs>
              {ids.map((c) => (
                <linearGradient key={c} id={'grad' + c} x2="0" y2="1">
                  <stop offset="0%" stopColor={colors[c]} stopOpacity=".16" />
                  <stop offset="100%" stopColor={colors[c]} stopOpacity="0" />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((t) => (
              <path key={t} d={'M0 ' + y(t) + 'h640'} stroke="var(--line)" />
            ))}
            {[0, 3, 6, 9, 12].map((i) => (
              <path
                key={i}
                d={'M' + x(i) + ' 10v180'}
                stroke="var(--line)"
                opacity=".5"
                strokeDasharray="3 4"
              />
            ))}
            <path
              d={'M0 ' + y(metric.target) + 'h640'}
              stroke="var(--amber)"
              strokeOpacity=".8"
              strokeDasharray="4 5"
            />
            {ids
              .filter((c) => !hidden.includes(c))
              .map((c) => {
                const vals = series(m, c);
                const path = vals
                  .map((v, i) =>
                    i
                      ? 'C ' +
                        (x(i) - 29) +
                        ' ' +
                        y(vals[i - 1]) +
                        ' ' +
                        (x(i) - 28) +
                        ' ' +
                        y(v) +
                        ' ' +
                        x(i) +
                        ' ' +
                        y(v)
                      : 'M0 ' + y(v)
                  )
                  .join(' ');
                return (
                  <g key={m + '-' + c}>
                    {c > 0 && <path d={path + ' L640 190 H0 Z'} fill={'url(#grad' + c + ')'} />}
                    <path
                      className="trace"
                      pathLength="1"
                      d={path}
                      stroke={colors[c]}
                      fill="none"
                      strokeWidth={c ? 2.35 : 1.65}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
            {hover !== null && (
              <path d={'M' + x(sample) + ' 10v180'} stroke="var(--dim)" strokeDasharray="2 2" />
            )}
          </svg>
          {ticks.map((t) => (
            <span className="tick" style={{ top: y(t) / 2 + '%' }} key={t}>
              {t}
              {metric.suffix}
            </span>
          ))}
          {[0, 3, 6, 9, 12].map((i) => (
            <span className="xtick" key={i} style={{ left: (i / 12) * 100 + '%' }}>
              {i === 0 ? 25 : i * 50}
            </span>
          ))}
          <span className="goal" style={{ top: y(metric.target) / 2 + '%' }}>
            Target {metric.target}
            {metric.suffix}
          </span>
          {ids
            .filter((c) => !hidden.includes(c))
            .map((c) => (
              <i
                className="point"
                key={c}
                style={{
                  left: (sample / 12) * 100 + '%',
                  top: y(series(m, c)[sample]) / 2 + '%',
                  background: colors[c],
                }}
              />
            ))}
          <div
            className="hit"
            onPointerMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              focus(Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * 12));
            }}
          />
        </div>
        <div className="spread meta">
          <span>
            <Database /> {sample === 0 ? 25 : sample * 50} turns{' '}
            {hover === null ? '· held-out replay' : '· running estimate'}
          </span>
          <span>memory-v4 · seed 42</span>
        </div>
      </section>
      <section className="card score">
        <div className="spread">
          <h2>Acceptance criteria</h2>
          <span className="meta">
            <LockKeyhole /> Contract v1
          </span>
        </div>
        <div className="tableScroll">
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                {ids.map((c) => (
                  <th key={c}>{label(c)}</th>
                ))}
                <th>Target</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {criteria.map((row, i) => (
                <tr key={row.name} onClick={() => inspect(i)}>
                  <td>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        inspect(i);
                      }}
                    >
                      {row.label}
                      {i === 1 ? <ArrowDown /> : <ArrowUp />}
                    </button>
                  </td>
                  {ids.map((c) => (
                    <td key={c} className={c === 0 ? 'sub' : passed(i, c) ? 'good' : 'bad'}>
                      {row.values[c]}
                      {row.suffix}
                      {c !== 0 && (passed(i, c) ? <Check /> : <X />)}
                    </td>
                  ))}
                  <td>
                    {i === 1 ? '≤' : '≥'} {row.target}
                    {row.suffix}
                  </td>
                  <td>
                    <ChevronRight />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
