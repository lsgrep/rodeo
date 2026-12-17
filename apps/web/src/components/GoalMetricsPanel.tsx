import { useState } from 'react';
import { Check, ArrowDown, ArrowUp } from 'lucide-react';
import { goalMetrics, metricTargets, type Goal } from '@rodeo/protocol';
import { api } from '../api';
import { GoalSparkline } from './Icons';
import { Picker } from './Controls';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';
import './goalMetrics.css';

type Refresh = () => Promise<void>;

export function GoalMetricsPanel({ goal, refresh }: { goal: Goal; refresh: Refresh }) {
  const metrics = goalMetrics(goal);
  const [editing, edit] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const pending = Object.fromEntries(
    metrics.flatMap((m) => {
      const value = values[m.metricLabel];
      return typeof value === 'string' && value.trim() ? [[m.metricLabel, value.trim()]] : [];
    })
  );
  function close() {
    edit(false);
    setValues({});
    setError('');
  }
  return (
    <section className="metric-panel goal-metrics" aria-label="Goal metrics">
      <div className="goal-metric-line">
        <strong>
          {metrics.length === 1
            ? 'Target'
            : metrics.filter((m) => m.reached).length + ' of ' + metrics.length + ' targets met'}
        </strong>
        <Button size="sm" variant="ghost" onClick={() => (editing ? close() : edit(true))}>
          {editing ? 'Cancel' : 'Log values'}
        </Button>
      </div>
      <div className="goal-readings">
        {metrics.map((m) => {
          const Icon = m.direction === 'lower' ? ArrowDown : ArrowUp;
          return (
            <div key={m.metricLabel} className="goal-reading" data-met={m.reached}>
              <div className="goal-metric-line">
                <div>
                  <div className="metric-name">
                    {m.metricLabel}
                    {m.reached && <Check size={14} aria-label="Target met" />}
                  </div>
                  <div className="metric-nums">
                    {m.currentValue ? (
                      <strong className="metric-current mono">{m.currentValue}</strong>
                    ) : (
                      <small>Awaiting first reading</small>
                    )}
                    <span className="metric-target">
                      <Icon size={13} aria-label={m.direction + ' is better'} /> Target <b>{m.targetValue}</b>
                    </span>
                  </div>
                </div>
                {editing ? (
                  <Input
                    aria-label={'New value for ' + m.metricLabel}
                    className="reading-input"
                    placeholder="New value"
                    value={Object.hasOwn(values, m.metricLabel) ? values[m.metricLabel] : ''}
                    onChange={(e) => setValues({ ...values, [m.metricLabel]: e.target.value })}
                  />
                ) : (
                  m.trendPoints.length > 1 && <GoalSparkline points={m.trendPoints} />
                )}
              </div>
              {m.progress !== undefined && (
                <>
                  <div
                    className="progress-track"
                    role="progressbar"
                    aria-label={m.metricLabel}
                    aria-valuenow={m.progress}
                  >
                    <div className="progress-fill" style={{ width: m.progress + '%' }} />
                  </div>
                  <div className="goal-metric-line metric-caption">
                    <span>
                      From {m.baseline}
                      {m.at &&
                        ' · ' +
                          new Date(m.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                    <span>{m.reached ? 'Met' : m.progress + '%'}</span>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      {editing && (
        <>
          {error && <p role="alert">{error}</p>}
          <div className="goal-metric-line">
            <small>Leave unchanged values blank.</small>
            <ActionButton
              size="sm"
              busyLabel="Logging…"
              disabled={!Object.keys(pending).length}
              onFailure={setError}
              action={async () => {
                await api.logGoalMetrics(goal.id, pending);
                close();
                await refresh();
              }}
            >
              Log measurements
            </ActionButton>
          </div>
        </>
      )}
    </section>
  );
}

export function RunMetricLog({
  goal,
  runId,
  refresh,
  toast,
}: {
  goal?: Goal;
  runId: string;
  refresh: Refresh;
  toast: (message: string) => void;
}) {
  const [value, write] = useState('');
  const [label, choose] = useState('');
  if (goal && !goal.metricLabel) return null;
  const metrics = goal?.additionalMetrics?.length ? metricTargets(goal) : [];
  const selected = metrics.find((m) => m.metricLabel === label)?.metricLabel ?? metrics[0]?.metricLabel;
  return (
    <div className="run-metric-log">
      {selected && (
        <Picker
          label="Goal metric"
          value={selected}
          onChange={(v) => {
            choose(v);
            write('');
          }}
          options={metrics.map((m) => ({ value: m.metricLabel, label: m.metricLabel }))}
        />
      )}
      <div className="goal-metric-line">
        <Input
          value={value}
          onChange={(e) => write(e.target.value)}
          aria-label="Metric value"
          placeholder={selected ? 'Log value' : 'Log metric (e.g. 1,680 clicks)'}
        />
        <ActionButton
          variant="outline"
          size="sm"
          busyLabel="Logging…"
          disabled={!value.trim()}
          onFailure={toast}
          action={async () => {
            await api.logRunMetric(runId, value.trim(), undefined, selected);
            write('');
            await refresh();
            toast(goal ? 'Recorded metric on run and goal' : 'Recorded metric on run');
          }}
        >
          Log
        </ActionButton>
      </div>
    </div>
  );
}
