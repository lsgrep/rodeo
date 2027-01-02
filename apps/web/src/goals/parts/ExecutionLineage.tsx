import {
  ArrowRight,
  Check,
  Circle,
  CircleDot,
  Clock,
  Flag,
  GitBranch,
  History,
  PauseCircle,
  Sparkles,
  X,
} from 'lucide-react';
import type { Goal, GoalPartsView } from '@rodeo/protocol';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import { story } from './Activity';
import { flattenParts } from './Panel';
import { clock, fill, turnText } from './words';

interface Props {
  goal: Goal;
  view: GoalPartsView;
  name: (id: string) => string;
  pick: (id?: string) => void;
  selectRun?: (runId?: string) => void;
}

export function goalMetricSummary(goal: Goal) {
  if (!goal.targetValue && !goal.metricLabel) return undefined;
  const label = goal.metricLabel || uiText('Target');
  const current = goal.currentValue ?? goal.baselineValue;
  const target = goal.targetValue;
  const numericCurrent = current !== undefined ? Number(current) : Number.NaN;
  const numericTarget = target !== undefined ? Number(target) : Number.NaN;
  const gapOpen =
    goal.status !== 'achieved' &&
    target !== undefined &&
    (Number.isFinite(numericCurrent) && Number.isFinite(numericTarget)
      ? goal.direction === 'lower'
        ? numericCurrent > numericTarget
        : numericCurrent < numericTarget
      : current !== target);
  const reading = current && target ? `${current} → ${target}` : target ? `→ ${target}` : current ?? '';
  return { label, reading, gapOpen, pct: goal.progressPct };
}

export function stoppingSummary(view: GoalPartsView, goal: Goal): {
  badge: string;
  tone: 'good' | 'warn' | 'active' | 'muted';
  title: string;
  reason: string;
} {
  const metric = goalMetricSummary(goal);
  const allNodes = [view.whole, ...flattenParts(view.parts)];
  const openQuestion = allNodes.find((p) => p.question);

  if (view.status === 'ready') {
    const gapNote = metric?.gapOpen
      ? fill(uiText('Goal target (%@: %@) is still open.'), metric.label, metric.reading)
      : uiText('Ready for your final review.');
    return {
      badge: uiText('Stopped for review'),
      tone: 'warn',
      title: uiText('Cycle output verified locally — waiting on you'),
      reason: `${fill(uiText('%@ of %@ turns used.'), view.used, view.limit)} ${gapNote}`,
    };
  }
  if (view.status === 'accepted') {
    const where = view.result?.branch
      ? fill(uiText('Saved to branch %@.'), view.result.branch)
      : view.result?.folder
        ? uiText('Saved to local folder.')
        : uiText('Cycle accepted.');
    const nextHint = metric?.gapOpen
      ? fill(uiText(' %@ is still %@ — start a next cycle when ready.'), metric.label, metric.reading)
      : '';
    return {
      badge: uiText('Cycle accepted'),
      tone: 'good',
      title: uiText('Saved — ready for next step'),
      reason: where + nextHint,
    };
  }
  if (view.status === 'plan') {
    return {
      badge: uiText('Stopped on plan'),
      tone: 'warn',
      title: uiText('Waiting for you to approve the plan'),
      reason: uiText('Nothing has been built yet. Approve the split or ask for changes.'),
    };
  }
  if (openQuestion) {
    return {
      badge: uiText('Waiting on you'),
      tone: 'warn',
      title: openQuestion.question!.text,
      reason: fill(uiText('Paused on %@ until you answer.'), openQuestion.id === view.whole.id ? view.whole.title : openQuestion.title),
    };
  }
  if (view.status === 'observing') {
    return {
      badge: uiText('Observing'),
      tone: 'active',
      title: uiText('Paused for outcome window'),
      reason: uiText('0 agent seats held while waiting for real-world measurements.'),
    };
  }
  if (view.status === 'refuted') {
    return {
      badge: uiText('Closed · not real'),
      tone: 'good',
      title: uiText('Premise disproved with positive-control check'),
      reason: view.whole.reopenIf
        ? fill(uiText('Reopen if: %@'), view.whole.reopenIf)
        : uiText('Stopped automatically to avoid wasted work.'),
    };
  }
  if (view.status === 'stopped') {
    return {
      badge: uiText('Stopped'),
      tone: 'muted',
      title: uiText('Execution paused by you'),
      reason: fill(uiText('%@ of %@ turns used. Finished parts are kept — click Continue to resume.'), view.used, view.limit),
    };
  }
  const activePart = allNodes.find((p) => p.turn);
  return {
    badge: uiText('Running'),
    tone: 'active',
    title: activePart ? `${activePart.title} · ${turnText(activePart)}` : uiText('Agents are working'),
    reason: fill(uiText('%@ of %@ turns used.'), view.used, view.limit),
  };
}

export function upcomingSteps(view: GoalPartsView, goal: Goal): string[] {
  const metric = goalMetricSummary(goal);
  const allParts = flattenParts(view.parts);
  const remaining = allParts.filter((p) => p.state !== 'done' && p.state !== 'refuted' && p.state !== 'pruned');

  if (view.status === 'ready') {
    const steps = [
      uiText('Review the delivered files and diff in the right panel.'),
      view.delivers === 'branch'
        ? uiText('Click Accept to save the work to a branch, or Request changes to revise.')
        : uiText('Click Accept to save the work locally, or Request changes to revise.'),
    ];
    if (metric?.gapOpen) {
      steps.push(
        fill(uiText('Apply/measure externally, then start the next cycle to close %@ (%@).'), metric.label, metric.reading)
      );
    }
    return steps;
  }
  if (view.status === 'accepted') {
    const steps = [
      view.result?.branch
        ? fill(uiText('Inspect or merge branch %@ (or Open in Studio).'), view.result.branch)
        : uiText('Review the accepted output folder.'),
    ];
    if (metric?.gapOpen) {
      steps.push(
        fill(uiText('Click “Start next cycle” to keep advancing %@ (%@).'), metric.label, metric.reading)
      );
    }
    return steps;
  }
  if (view.status === 'plan') {
    return [
      uiText('Approve the proposed split (or ask for changes).'),
      uiText('Agents build and independently verify each part.'),
      uiText('Review and accept the combined result.'),
    ];
  }
  if (view.status === 'stopped') {
    return [
      uiText('Click Continue to resume from the kept progress, or delete the run to start fresh.'),
    ];
  }
  if (view.status === 'observing') {
    return [
      uiText('Record the observed metric when the window finishes (Verify outcome or Flag regression).'),
    ];
  }
  if (view.status === 'refuted') {
    return [
      uiText('Start next cycle with a different angle, or close the goal.'),
    ];
  }
  const steps: string[] = [];
  if (remaining.length) {
    const preview = remaining
      .slice(0, 3)
      .map((p) => p.title)
      .join(', ');
    steps.push(
      remaining.length > 3
        ? fill(uiText('Finish remaining parts: %@ (+%@ more).'), preview, remaining.length - 3)
        : fill(uiText('Finish remaining parts: %@.'), preview)
    );
  }
  steps.push(uiText('Independent cross-vendor verification of the combined result.'));
  steps.push(uiText('Stop at owner review gate for your approval.'));
  return steps;
}

export function ExecutionLineage({ goal, view, name, pick, selectRun }: Props) {
  const metric = goalMetricSummary(goal);
  const stop = stoppingSummary(view, goal);
  const next = upcomingSteps(view, goal);
  const events = story(view);
  const pastRuns = view.pastRuns ?? [];
  const cycleNumber = pastRuns.length + 1;

  return (
    <section className="gp-lineage" aria-label={uiText('Execution lineage')}>
      <div className="gp-lineage-banner" data-tone={stop.tone}>
        <div className="gp-lineage-banner-head">
          <span className="gp-lineage-pill" data-tone={stop.tone}>
            {stop.tone === 'good' ? (
              <Check size={12} />
            ) : stop.tone === 'warn' ? (
              <PauseCircle size={12} />
            ) : stop.tone === 'active' ? (
              <CircleDot size={12} />
            ) : (
              <Clock size={12} />
            )}
            {stop.badge}
          </span>
          <span className="gp-lineage-cycle">
            {fill(uiText('Cycle %@'), cycleNumber)}
            {view.flow?.name ? ` · ${view.flow.name}` : ''}
          </span>
          {metric && (
            <span className="gp-lineage-metric" data-open={metric.gapOpen || undefined}>
              <Flag size={11} />
              <span>
                {metric.label}: <b>{metric.reading}</b>
              </span>
            </span>
          )}
        </div>
        <div className="gp-lineage-banner-body">
          <strong>{stop.title}</strong>
          <p>{stop.reason}</p>
        </div>
      </div>

      <div className="gp-lineage-grid">
        <div className="gp-lineage-col">
          <h4>
            <History size={13} />
            <span>{uiText('What has been done')}</span>
            <em>{events.length ? fill(uiText('%@ steps'), events.length) : uiText('Starting')}</em>
          </h4>

          {selectRun && !!pastRuns.length && (
            <div className="gp-lineage-past">
              <span className="gp-lineage-sub">{uiText('Earlier cycles')}</span>
              <div className="gp-lineage-chips">
                {pastRuns.map((run, idx) => {
                  const active = view.runId === run.id;
                  return (
                    <Button size="xs" variant="ghost"
                      key={run.id}
                      type="button"
                      className="gp-lineage-chip"
                      data-active={active || undefined}
                      onClick={() => selectRun?.(active ? undefined : run.id)}
                      title={run.summary}
                    >
                      <GitBranch size={11} />
                      <span>
                        {fill(uiText('Cycle %@'), pastRuns.length - idx)} · {run.status}
                      </span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <ol className="gp-lineage-track">
            {events.map((entry, idx) => {
              const isWhole = entry.part === view.whole.id;
              const tone = entry.tone ?? 'neutral';
              return (
                <li key={idx} className="gp-lineage-step" data-tone={tone}>
                  <span className="gp-lineage-dot" aria-hidden="true">
                    {tone === 'good' ? <Check size={10} /> : tone === 'bad' ? <X size={10} /> : <Circle size={7} />}
                  </span>
                  <div className="gp-lineage-step-body">
                    <div className="gp-lineage-step-meta">
                      {!isWhole ? (
                        <Button size="xs" variant="ghost" type="button" className="gp-lineage-part" onClick={() => pick(entry.part)}>
                          {name(entry.part)}
                        </Button>
                      ) : (
                        <span className="gp-lineage-part-label">{view.whole.title}</span>
                      )}
                      <time dateTime={entry.at}>{clock(entry.at)}</time>
                    </div>
                    {entry.detail ? (
                      <details>
                        <summary>{entry.text}</summary>
                        <pre>{entry.detail}</pre>
                      </details>
                    ) : (
                      <span className="gp-lineage-text">{entry.text}</span>
                    )}
                  </div>
                </li>
              );
            })}
            <li className="gp-lineage-step gp-lineage-now" data-tone={stop.tone}>
              <span className="gp-lineage-dot" aria-hidden="true">
                <Sparkles size={10} />
              </span>
              <div className="gp-lineage-step-body">
                <div className="gp-lineage-step-meta">
                  <span className="gp-lineage-now-label">{uiText('Current stopping point')}</span>
                  <span>{stop.badge}</span>
                </div>
                <span className="gp-lineage-text">{stop.title}</span>
              </div>
            </li>
          </ol>
        </div>

        <div className="gp-lineage-col gp-lineage-next">
          <h4>
            <ArrowRight size={13} />
            <span>{uiText('What needs to be done next')}</span>
          </h4>
          <ol className="gp-lineage-upcoming">
            {next.map((step, i) => (
              <li key={i}>
                <span className="gp-lineage-num">{i + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
