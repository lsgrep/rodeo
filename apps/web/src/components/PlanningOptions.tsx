import { useEffect, useState } from 'react';
import {
  ChartNoAxesColumn,
  Check,
  FileSearch,
  GitBranch,
  MessageCircleQuestion,
  RefreshCw,
  ShieldCheck,
  Waypoints,
} from 'lucide-react';
import {
  availableReports,
  agentNames,
  currentAnswer,
  type EvidenceMove,
  type WorkRecord,
  type InvestigationAction,
  type PlanningOptions as Availability,
  type PlanningPreference,
} from '@rodeo/protocol';
import { api } from '../api';
import { Picker, Segments } from './Controls';
import { Button } from './ui/button';
import { RodeoMark } from './Icons';
import type { AgentInventory } from './InvestigationTeam';

type Mode = 'auto' | EvidenceMove;
const modes = [
  ['auto', Waypoints, 'Let Rodeo choose', 'Use the latest clues, review and previous attempts.'],
  ['inspect', FileSearch, 'Search code', 'Find a term in tracked files'],
  ['analytics', ChartNoAxesColumn, 'Check GA4', 'Daily users by event or path'],
  ['refresh', RefreshCw, 'Refresh report', 'Update a saved check'],
  ['answer', ShieldCheck, 'Verify a claim', 'Use existing evidence'],
  ['explore', GitBranch, 'Compare approaches', 'Plan independent proposals'],
  ['ask', MessageCircleQuestion, 'Clarify a question', 'Identify missing owner input'],
] as const;

export function PlanningOptions({
  data,
  agentDefaults,
  busy,
  submit,
  focus,
  editFocus,
}: Pick<AgentInventory, 'agentDefaults'> & {
  data: WorkRecord;
  busy: boolean;
  submit: (a: InvestigationAction) => Promise<void>;
  focus: string;
  editFocus: (value: string) => void;
}) {
  const [flow, setFlow] = useState<'auto' | 'single'>('auto');
  const [mode, select] = useState<Mode>('auto');
  const [options, setOptions] = useState<Availability>();
  const [error, warn] = useState('');
  const [series, setSeries] = useState('');
  const [targets, setTargets] = useState({ inspect: '', analytics: '' });
  const [minutes, setMinutes] = useState('');
  const budgetMinutes = minutes ? Number(minutes) : undefined;
  const badBudget =
    budgetMinutes !== undefined && (!Number.isSafeInteger(budgetMinutes) || budgetMinutes < 1);
  const [count, setCount] = useState('auto');
  const provider = agentDefaults?.provider ?? 'claude';
  const review = data.rounds.at(-1)?.review;
  useEffect(() => {
    let disposed = false;
    api
      .planningOptions(data.id)
      .then((r) => {
        if (!disposed) setOptions(r);
      })
      .catch((e) => {
        if (!disposed) warn(e.message);
      });
    return () => {
      disposed = true;
    };
  }, [data.id, data.revision]);
  const reports = options?.reports ?? [];
  const seriesId = reports.find((r) => r.value === series)?.value ?? reports[0]?.value;
  const agents = options?.agents ?? [];
  const target = mode === 'inspect' || mode === 'analytics' ? targets[mode].trim() : '';
  function unavailable(id: Mode) {
    if (id === 'auto') return;
    if (!options) return error ? 'Unavailable' : 'Checking…';
    if (id === 'analytics' && !options.analytics) return 'Connect Google Analytics MCP';
    if (id === 'refresh' && !reports.length) return 'Requires a saved metrics report';
    if (id === 'answer' && !options.evidence) return 'Add an observation or report first';
  }
  function preference(): PlanningPreference | undefined {
    switch (mode) {
      case 'auto':
        return undefined;
      case 'refresh':
        return { action: mode, seriesId };
      case 'inspect':
      case 'analytics':
        return { action: mode, argument: target || undefined };
      case 'explore':
        return { action: mode, branches: count === 'auto' ? undefined : Number(count) };
      default:
        return { action: mode };
    }
  }
  const invalid =
    mode === 'inspect' && target && !/^[\p{L}\p{N}_./ -]{3,80}$/u.test(target)
      ? 'Use 3–80 letters, numbers, spaces, dots, slashes, underscores or hyphens.'
      : mode === 'analytics' &&
          target &&
          !/^(?:\/[a-zA-Z0-9_./-]{1,98}|[a-zA-Z][a-zA-Z0-9_]{0,39})$/.test(target)
        ? 'Enter one event name or a path starting with /. Omit query parameters.'
        : '';
  return (
    <section className="sv-ask">
      <Segments
        label="Investigation mode"
        value={flow}
        onChange={setFlow}
        options={[
          { value: 'auto', label: 'Automatic' },
          { value: 'single', label: 'Single step' },
        ]}
      />
      {flow === 'auto' ? (
        <>
          <h3>{data.title}</h3>
          <p>
            Your agent works on a disposable project copy in an Apple VM with public HTTPS access.
            A fresh session checks the findings.
          </p>
          <small>
            Uses provider quota. Built-in reads ·{' '}
            {[
              'Tracked code',
              ...(options?.tools ? availableReports(options.tools) : options?.analytics ? ['GA4'] : []),
              !!reports.length && 'Saved reports',
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
          {options?.tools?.browser && (
            <small>
              Rodeo can test public pages signed out, interact with controls and simulate failed downloads.
              Screenshots appear on the canvas and go to the investigating agent when supported.
            </small>
          )}
          <details className="sv-guidance">
            <summary>
              Guidance and time budget
              {budgetMinutes && !badBudget ? ' · ' + budgetMinutes + ' min' : ' (optional)'}
            </summary>
            <textarea
              aria-label="Guidance for Rodeo"
              rows={3}
              maxLength={3000}
              value={focus}
              onChange={(e) => editFocus(e.target.value)}
              placeholder="Constraints or a lead to follow…"
            />
            <label htmlFor="sv-minutes">Time budget in minutes</label>
            <input
              id="sv-minutes"
              type="text"
              inputMode="numeric"
              value={minutes}
              placeholder="No time limit"
              aria-invalid={badBudget}
              onChange={(e) => setMinutes(e.target.value.trim())}
            />
            {badBudget ? (
              <small role="alert">Enter a positive whole number or leave this blank.</small>
            ) : (
              <small>When time runs out, Rodeo pauses and keeps completed checks in History.</small>
            )}
          </details>
          <div className="problem-line">
            <small>
              Via {agentNames[provider]} · {agentDefaults?.[provider].model || 'CLI default'} ·{' '}
              {agentDefaults?.[provider].effort || 'Default effort'}
            </small>
            <Button
              disabled={busy || badBudget}
              onClick={() => submit({ revision: data.revision, action: 'solve', focus, budgetMinutes })}
            >
              <RodeoMark size={16} /> Investigate automatically
            </Button>
          </div>
          {currentAnswer(data) && <small>This reopens the problem. Its answer stays in History.</small>}
        </>
      ) : (
        <>
          <div className="sv-modes" role="group" aria-label="Planning options">
            {modes.map(([id, Icon, title, detail]) => {
              const reason = unavailable(id);
              return (
                <button
                  key={id}
                  type="button"
                  disabled={!!reason}
                  aria-pressed={mode === id}
                  onClick={() => select(id)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span>
                    <b>{title}</b>
                    <small>{reason || detail}</small>
                  </span>
                  {mode === id && <Check size={15} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          {error && <small role="alert">{error}</small>}
          {(mode === 'analytics' || mode === 'inspect') && (
            <>
              <label htmlFor="sv-target">
                {mode === 'analytics' ? 'Event name or page path prefix' : 'Search term'} · optional
              </label>
              <input
                type="text"
                id="sv-target"
                value={targets[mode]}
                maxLength={mode === 'inspect' ? 80 : 99}
                placeholder="Let Rodeo suggest one"
                onChange={(e) => setTargets({ ...targets, [mode]: e.target.value })}
              />
              {invalid && <small role="alert">{invalid}</small>}
            </>
          )}
          {mode === 'refresh' && seriesId && (
            <Picker label="Saved metrics report" value={seriesId} options={reports} onChange={setSeries} />
          )}
          {mode === 'explore' && (
            <div className="problem-line">
              <b>Proposal agents</b>
              <Segments
                label="Proposal agents"
                value={count}
                onChange={setCount}
                options={[
                  { value: 'auto', label: 'Auto' },
                  ...agents.map((_, i) => ({ value: String(i + 1), label: String(i + 1) })),
                ]}
              />
              <small>Choose agents and a reviewer before running.</small>
            </div>
          )}
          <div className="problem-line">
            <label htmlFor="sv-focus">Focus · optional</label>
            {review && (
              <Button size="sm" variant="ghost" onClick={() => editFocus(review.nextStep)}>
                Use reviewer’s next step
              </Button>
            )}
          </div>
          <textarea
            id="sv-focus"
            rows={2}
            maxLength={3000}
            value={focus}
            onChange={(e) => editFocus(e.target.value)}
            placeholder="What should Rodeo focus on?"
          />
          <div className="problem-line">
            <small>
              Via {agentNames[provider]} · {agentDefaults?.[provider].model || 'CLI default'} ·{' '}
              {agentDefaults?.[provider].effort || 'Default effort'}
            </small>
            <Button
              disabled={busy || !!invalid || !!unavailable(mode)}
              onClick={() =>
                submit({ revision: data.revision, action: 'supervise', focus, preference: preference() })
              }
            >
              <RodeoMark size={16} /> Ask Rodeo
            </Button>
          </div>
          <small>
            {currentAnswer(data)
              ? 'Asking for another step reopens this problem. Its answer stays in History.'
              : 'Rodeo drafts one next step. You approve the proposed read or run.'}
          </small>
        </>
      )}
    </section>
  );
}
