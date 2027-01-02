import { uiText } from '../workspaceText';
import { useState } from 'react';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Button } from './ui/button';
import { Segments } from './Controls';
import {
  metricTargets,
  type MetricTarget,
  type Goal,
} from '@rodeo/protocol';
import { RodeoIcon } from './Icons';

export type GoalFields = Pick<
  Goal,
  'metricLabel' | 'baselineValue' | 'targetValue' | 'direction' | 'brief' | 'additionalMetrics'
>;

export function GoalSettings({
  goal,
  setGoal,
}: {
  goal: GoalFields;
  setGoal: (fields: GoalFields) => void;
}) {
  const [adding, setAdding] = useState(false);
  const metrics = metricTargets(goal);
  if (adding && !metrics.length)
    metrics.push({ metricLabel: '', baselineValue: '', targetValue: '', direction: 'higher' });
  function update(next: MetricTarget[]) {
    const [first, ...additionalMetrics] = next;
    setAdding(!!first);
    setGoal({
      ...goal,
      ...(first ?? { metricLabel: '', targetValue: '', baselineValue: '' }),
      additionalMetrics,
    });
  }
  return (
    <>
      {metrics.map((metric, i) => {
        const change = (patch: Partial<MetricTarget>) =>
          update(metrics.map((m, index) => (index === i ? { ...m, ...patch } : m)));
        return (
          <section key={i} className="metric-editor">
            <div className="goal-metric-line">
              <strong>{uiText('Metric')} {i + 1}</strong>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={'Remove metric ' + (i + 1)}
                onClick={() => update(metrics.filter((_, index) => index !== i))}
              >
                {uiText('Remove')}</Button>
            </div>
            <label>
              {uiText('Metric name')}<Input
                name={'metric-' + i}
                placeholder={uiText('Registered users')}
                value={metric.metricLabel}
                onChange={(e) => change({ metricLabel: e.target.value })}
              />
            </label>
            <div className="editor-row">
              <label>
                {uiText('Baseline')}<Input
                  name={'baseline-' + i}
                  placeholder={uiText('First reading')}
                  value={metric.baselineValue}
                  onChange={(e) => change({ baselineValue: e.target.value })}
                />
              </label>
              <label>
                {uiText('Target')}<Input
                  name={'target-' + i}
                  value={metric.targetValue}
                  onChange={(e) => change({ targetValue: e.target.value })}
                />
              </label>
              <div className="editor-field">
                {uiText('Better when')}<Segments
                  label={'Direction ' + (i + 1)}
                  value={metric.direction}
                  onChange={(direction) => change({ direction })}
                  options={[
                    { value: 'higher', label: uiText('Higher') },
                    { value: 'lower', label: uiText('Lower') },
                  ]}
                />
              </div>
            </div>
          </section>
        );
      })}
      {metrics.length < 12 && (
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            update([
              ...metrics,
              { metricLabel: '', baselineValue: '', targetValue: '', direction: 'higher' },
            ])
          }
        >
          <RodeoIcon name="plus" />
          {uiText('Add metric')}</Button>
      )}
      <label>
        {uiText('Brief & Guardrails')}<Textarea
          name="brief"
          rows={4}
          value={goal.brief}
          onChange={(e) => setGoal({ ...goal, brief: e.target.value })}
        />
      </label>
    </>
  );
}
