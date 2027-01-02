import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { ReplyStatus, RunWave, phaseLabels } from './ActivityMotion';
import React, { memo, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { isReplyPlaceholder, type LiveRunProgress, type LiveStepItem, type SoloSession, type SwarmMessage } from '@rodeo/protocol';
import { formatMessageTimestamp } from '../utils/time';
import { sessionFiles, type FileSource } from '../api';
import { MarkdownView } from './MarkdownView';
import { UserPrompt } from './UserPrompt';
import { ProviderTag } from './Icons';

export type StepExpandMode = 'compact' | 'recent' | 'all' | 'messages';

type Step = {
  id: string;
  number?: number;
  timestamp: string;
  raw: string;
  match: boolean;
  kind: 'call' | 'result' | 'change' | 'error' | 'note';
  label: string;
  title: string;
  preview?: 'question' | 'plan' | 'action' | 'output';
  body?: string;
  before?: string;
  after?: string;
};

function json(text: string) {
  if (text.startsWith('{')) {
    try {
      return JSON.parse(text);
    } catch {
      /* Indexed results may be truncated. */
    }
  }
}

function errorSummary(text: string): string | undefined {
  const data = json(text);
  const err = data?.error;
  const description = typeof err === 'string' ? err : err?.message;
  const fallback =
    data?.isError === true || err === true || err?.code
      ? data?.message || data?.content?.[0]?.text || 'Tool failed'
      : undefined;
  const truncated = !data && text.match(/^\{\s*"error"\s*:\s*"([^"\n]+)/)?.[1];
  const line = text.match(
    /^(?:Exit code [1-9]\d*|Traceback \(most recent|TimeoutError:|\[error\]|error:|HTTP\/\S+ [45]\d\d\b).*$/im
  )?.[0];
  const message = description || fallback || truncated || line;
  if (!message) return;
  return String(message)
    .replace(/^Failed to execute tool '[^']+':\s*/i, '')
    .split('\n')[0]
    .slice(0, 180);
}

function words(value: string) {
  return value.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function toolLabel(name: string) {
  const mcp = name.match(/^mcp__(.+?)__(.+)$/i);
  if (mcp)
    return {
      label: words(mcp[1]).replace(/\b\w/g, (c) => c.toUpperCase()),
      title: words(mcp[2]).replace(/^\w/, (c) => c.toUpperCase()),
    };
  return { label: words(name), title: '' };
}

function parseStep(message: SwarmMessage, match: boolean): Step {
  const { text: raw, id, turnNumber: number, createdAt: timestamp } = message;
  const base = { raw, id, number, timestamp, match };
  const agy = message.provider === 'agy';
  let text = raw.trim();
  if (agy) {
    // Journal results include timestamps even for a one-line reply.
    text = text.replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/, '').trim();
    if (text.startsWith('Encountered error in step execution: permission check failed for ')) {
      return { ...base, kind: 'error', label: uiText('Error'), title: uiText('Antigravity blocked this tool because it needed approval.') };
    }
  }
  if (text.startsWith('✻ Thinking:')) {
    const tool = text.match(/\n([\w:-]+ +\{[\s\S]*)$/);
    if (!tool) {
      const thought = text.slice('✻ Thinking:'.length).replace(/\s+/g, ' ').trim();
      return { ...base, kind: 'note', label: uiText('Thinking'), title: thought.slice(0, 140) };
    }
    text = tool[1];
  }
  if (text.startsWith('System: ')) {
    const rest = text.slice('System: '.length).trim();
    return {
      ...base,
      kind: 'note',
      label: uiText('System'),
      title: rest.split('\n', 1)[0].slice(0, 140),
      body: rest.includes('\n') ? rest : undefined,
    };
  }
  const command = text.startsWith('$ ');
  const call = text.match(/^([\w:-]+) +(\{[\s\S]*)$/);
  if (call && !/^error:/i.test(text)) {
    const [, name, input] = call;
    const args = json(input);
    const { label, title } = toolLabel(name);
    if (name === 'fileChange' && Array.isArray(args?.changes)) {
      const paths = args.changes
        .map((c: any) => String(c?.path || '').split('/').slice(-2).join('/'))
        .filter(Boolean);
      const diffs = args.changes
        .map((c: any) => {
          const header = c?.path ? `${c.kind ? `[${c.kind}] ` : ''}${c.path}` : '';
          return [header, c?.diff].filter(Boolean).join('\n');
        })
        .filter(Boolean);
      const summary =
        paths.length > 1 ? `${paths[0]} +${paths.length - 1}` : paths[0] || uiText('Edited files');
      return {
        ...base,
        kind: 'change',
        label: uiText('File change'),
        title: summary.slice(0, 160),
        body: diffs.length ? diffs.join('\n\n') : undefined,
      };
    }
    const change =
      ['Edit', 'MultiEdit', 'Write', 'fileChange'].includes(name) ||
      (agy && ['write_file', 'edit_file'].includes(name));
    if (agy && name === 'ask_question' && Array.isArray(args?.questions)) {
      const questions: { question: string; options?: string[] }[] = args.questions.filter(
        (q: any) => typeof q?.question === 'string'
      );
      if (questions.length) {
        const body = questions
          .map((q) =>
            [
              q.question,
              ...(Array.isArray(q.options) ? q.options.map((o: string) => '• ' + o) : []),
            ].join('\n')
          )
          .join('\n\n');
        return {
          ...base,
          kind: 'call',
          label: uiText('Question'),
          title: questions[0].question,
          preview: 'question',
          body,
        };
      }
    }
    if (agy && name === 'update_steps' && Array.isArray(args?.steps)) {
      const plan: { title: string; status?: string }[] = args.steps.filter(
        (s: any) => typeof s?.title === 'string'
      );
      const current = plan.find((s) => s.status === 'in_progress') ?? plan.at(-1);
      if (current)
        return {
          ...base,
          kind: 'call',
          label: uiText('Plan'),
          title: current.title,
          preview: 'plan',
          body: plan.map((s) => words(String(s.status || 'pending')) + ' · ' + s.title).join('\n'),
        };
    }
    const path = String(args?.file_path || args?.path || (agy && args?.Path) || '')
      .split('/')
      .slice(-2)
      .join('/');
    const summary =
      title ||
      (agy && (args?.toolSummary || args?.CommandLine)) ||
      args?.description ||
      args?.pattern ||
      path ||
      (name === 'ToolSearch' ? 'Find available tools' : args?.command || args?.query || '');
    return {
      ...base,
      kind: change ? 'change' : 'call',
      label,
      title: String(summary).slice(0, 160),
      preview: agy && summary ? 'action' : undefined,
      body: agy && typeof args?.CommandLine === 'string' ? '$ ' + args.CommandLine : undefined,
      before: change ? (args?.old_string ?? args?.Target) : undefined,
      after: change
        ? (args?.new_string ?? args?.content ?? args?.Replacement ?? args?.Content)
        : undefined,
    };
  }
  if (command) {
    const lines = text.split('\n');
    const exit = lines[1]?.match(/^Exit code ([1-9]\d*)\b/i);
    if (exit) {
      return {
        ...base,
        kind: 'error',
        label: uiText('Error'),
        title: `${exit[0]} · ${lines[0].slice(2, 140)}`,
      };
    }
    return { ...base, kind: 'call', label: 'Shell', title: lines[0].slice(2, 160) };
  }
  const failure = errorSummary(text);
  if (failure) return { ...base, kind: 'error', label: uiText('Error'), title: failure };
  if (agy) {
    const exit = text.match(/^Command exited with code (\d+)\./);
    if (exit && Number(exit[1]) !== 0)
      return { ...base, kind: 'error', label: uiText('Error'), title: exit[0] };
    const output = text.replace(/^Command exited with code 0\.\s*Command output:\s*/, '');
    return {
      ...base,
      kind: 'result',
      label: uiText('Output'),
      title: output.split('\n', 1)[0].slice(0, 140) || uiText('No output'),
      preview: output ? 'output' : undefined,
    };
  }
  const lines = text.split('\n').length;
  const title =
    lines > 1
      ? lines.toLocaleString() + ' lines'
      : /^[{[]/.test(text)
        ? 'JSON'
        : text.slice(0, 120) || 'No output';
  return { ...base, kind: 'result', label: uiText('Output'), title };
}

const parsedStepCache = new WeakMap<SwarmMessage, { text: string; step: Step }>();

function cachedParseStep(message: SwarmMessage, match: boolean): Step {
  const cached = parsedStepCache.get(message);
  if (cached && cached.text === message.text) {
    return match ? { ...cached.step, match: true } : cached.step;
  }
  const baseStep = parseStep(message, false);
  parsedStepCache.set(message, { text: message.text, step: baseStep });
  return match ? { ...baseStep, match: true } : baseStep;
}

type Entry = { message: SwarmMessage; match: boolean; steps?: Step[] };

// Parallel tools may return out of order. Keep the recorded sequence intact.
export function groupTranscript(messages: SwarmMessage[], highlight: string, hideTools: boolean) {
  const entries: Entry[] = [];
  const query = highlight.trim().toLowerCase();
  for (const message of messages) {
    const tool = message.roleKind === 'tool';
    if (tool && hideTools) continue;
    const match = !!query && message.text.toLowerCase().includes(query);
    const previous = entries.at(-1);
    if (!tool) entries.push({ message, match });
    else if (previous?.steps) {
      previous.steps.push(cachedParseStep(message, match));
      previous.match ||= match;
    } else entries.push({ message, match, steps: [cachedParseStep(message, match)] });
  }
  return entries;
}

// Each stroke represents a chronological slice. Keep errors visible when sampling long runs.
function ActivityTrace({ steps }: { steps: Step[] }) {
  const count = Math.min(steps.length, 28);
  const heights = { call: 12, result: 6, change: 15, error: 18, note: 9 };
  return (
    <svg
      className="activity-trace"
      aria-hidden="true"
      width={count * 4}
      height="20"
      viewBox={`0 0 ${count * 4} 20`}
    >
      {Array.from({ length: count }, (_, i) => {
        const start = Math.floor((i * steps.length) / count);
        const end = Math.floor(((i + 1) * steps.length) / count);
        const kind = steps.slice(start, end).some((s) => s.kind === 'error')
          ? 'error'
          : steps[start].kind;
        const height = heights[kind];
        return (
          <rect
            key={i}
            data-kind={kind}
            x={i * 4 + 1}
            y={10 - height / 2}
            width="2.5"
            height={height}
            rx="1.25"
          />
        );
      })}
    </svg>
  );
}

const MAX_STEP_PREVIEW_CHARS = 8_000;

function BoundedPre({ text, className }: { text: string; className?: string }) {
  const [showFull, setShowFull] = useState(false);
  const clipped = !showFull && text.length > MAX_STEP_PREVIEW_CHARS;
  return (
    <>
      <pre className={className}>
        {clipped ? text.slice(0, MAX_STEP_PREVIEW_CHARS) + '\n…' : text}
      </pre>
      {clipped && (
        <Button variant="ghost" size="xs" onClick={() => setShowFull(true)}>
          {uiText('Show full output')} ({text.length.toLocaleString()} chars)
        </Button>
      )}
    </>
  );
}

const StepRow = memo(function StepRow({ step, expanded }: { step: Step; expanded: boolean }) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? (step.match || expanded);
  const diff = typeof step.before === 'string' || typeof step.after === 'string';
  return (
    <div className={'activity-step' + (step.match ? ' msg-highlight' : '')} data-kind={step.kind}>
      <button
        className="step-toggle"
        aria-expanded={open}
        onClick={() => setManual(!open)}
      >
        <ChevronRight size={13} />
        <strong>{step.label}</strong>
        <span>{step.title}</span>
      </button>
      {open && (
        <div className="step-body">
          <div>
            {step.number != null && '#' + step.number + ' · '}
            {formatMessageTimestamp(step.timestamp)}
          </div>
          {diff && (
            <>
              {typeof step.before === 'string' && <BoundedPre className="removed" text={step.before} />}
              {typeof step.after === 'string' && <BoundedPre className="added" text={step.after} />}
            </>
          )}
          {step.body && <BoundedPre text={step.body} />}
          {diff || step.body ? (
            <details open={step.match}>
              <summary>{uiText('Raw input')}</summary>
              <BoundedPre text={step.raw} />
            </details>
          ) : (
            <BoundedPre text={step.raw} />
          )}
        </div>
      )}
    </div>
  );
});

const Activity = memo(function Activity({
  steps,
  mode,
  recent,
  answered,
  live,
}: {
  steps: Step[];
  mode: StepExpandMode;
  recent: boolean;
  answered?: boolean;
  live?: LiveRunProgress;
}) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? (mode === 'all' || recent || steps.some((s) => s.match));
  // Keep questions and the latest plan visible even after many subsequent calls.
  const plan = steps.findLast((s) => s.preview === 'plan');
  const actions = steps.filter((s) => s.preview === 'action').slice(-3);
  const output = steps.findLast((s) => s.preview === 'output');
  const visible = open
    ? steps
    : manual === false
      ? []
      : steps.filter(
          (s) => s.preview === 'question' ||
            (!(answered && mode === 'compact') && (s === plan || actions.includes(s) || s === output))
        );
  const names = [
    ...new Set(steps.filter((s) => s.kind === 'call' || s.kind === 'change').map((s) => s.label)),
  ];
  const summary = !names.length
    ? steps.length === 1
      ? steps[0].label
      : 'Activity'
    : names.slice(0, 3).join(' · ') + (names.length > 3 ? ' +' + (names.length - 3) : '');
  return (
    <section className="activity">
      <button
        className="activity-toggle"
        aria-expanded={open}
        onClick={() => setManual(!open)}
      >
        <span className="activity-heading">
          {live && <RunWave />}
          <strong>
            {live ? 'Live · ' + live.stepCount : steps.length}{' '}
            {(live?.stepCount ?? steps.length) === 1 ? uiText('step') : uiText('steps')}
          </strong>
          <ActivityTrace steps={steps} />
          <span className="activity-tools">{live?.headline || summary}</span>
          <ChevronRight size={15} />
        </span>
      </button>
      {visible.length > 0 && (
        <div className="activity-steps">
          {visible.map((step, i) => (
            <StepRow
              key={step.id}
              step={step}
              expanded={
                mode === 'all' || (recent && i >= steps.length - 4) || step.preview === 'question'
              }
            />
          ))}
        </div>
      )}
    </section>
  );
});

function activitySteps(steps: LiveStepItem[] = []): Step[] {
  return steps.map((s): Step => ({
    id: String(s.index),
    number: s.index,
    timestamp: s.timestamp,
    match: false,
    kind: s.isError
      ? 'error'
      : s.kind === 'tool_output'
        ? 'result'
        : s.kind === 'tool_call'
          ? 'call'
          : 'note',
    label: s.isError
      ? uiText('Error')
      : s.toolName
        ? toolLabel(s.toolName).label
        : s.kind === 'tool_output'
          ? uiText('Output')
          : uiText('Agent'),
    title: s.title,
    raw: s.body || s.title,
  }));
}

export const Transcript = memo(function Transcript({
  messages,
  source,
  mode,
  highlight,
  live,
  session,
}: {
  messages: SwarmMessage[];
  source?: FileSource;
  mode: StepExpandMode;
  highlight: string;
  live?: LiveRunProgress;
  session?: Pick<SoloSession, 'status' | 'worktreeSetup'>;
}) {
  const hideTools = mode === 'messages';
  const entries = useMemo(
    () => groupTranscript(messages, highlight, hideTools),
    [messages, highlight, hideTools]
  );
  const lastGroup = entries.findLastIndex((e) => e.steps);
  const liveSteps = useMemo(() => activitySteps(live?.recentSteps), [live?.recentSteps]);
  const last = messages.at(-1);
  const active = live
    ? live.phase !== 'done' && (!live.messageId || live.messageId === last?.id)
    : session?.status === 'running';
  const pending = active && last && isReplyPlaceholder(last, session?.worktreeSetup) ? last : undefined;
  // Show a single status until either the reply or visible live steps take its place.
  const starting = (live?.phase === 'starting' || live?.phase === 'thinking') &&
    !live.stepCount && !liveSteps.length;
  const showActivity = live && !hideTools && !starting && live.phase !== 'done';
  const showStatus = pending ? !showActivity : starting && (!last || last.provider === 'user');
  const fallback = pending?.text === 'Running tools…' ? 'Using tools' : 'Starting';
  const label = live ? phaseLabels[live.phase] : fallback;
  const status = showStatus ? <ReplyStatus label={label} /> : null;
  return (
    <div className="transcript">
      {!entries.length && !status && (!live || hideTools) && (
        <p className="transcript-empty">
          {hideTools
            ? uiText('No messages to show. Switch to grouped activity to see tool steps.')
            : uiText('No messages yet.')}
        </p>
      )}
      {entries.map(({ message: m, match, steps }, i) => {
        if (m === pending && !status) return null;
        if (steps)
          return (
            <Activity
              key={m.id}
              steps={steps}
              answered={entries[i + 1]?.message.roleKind === 'assistant'}
              mode={mode}
              recent={mode === 'recent' && i === lastGroup && !liveSteps.length}
            />
          );
        const user = m.provider === 'user';
        const time = formatMessageTimestamp(m.createdAt);
        return (
          <article
            key={m.id}
            className={'turn' + (user ? ' turn-user' : '') + (match ? ' msg-highlight' : '')}
          >
            <header>
              {user || m.provider === 'system' ? (
                <strong>{m.author}</strong>
              ) : (
                <ProviderTag provider={m.provider} label={m.author} />
              )}
              <time dateTime={m.createdAt} title={time}>
                {time.slice(-8, -3)}
              </time>
            </header>
            {m.steps?.length && !hideTools && live?.messageId !== m.id ? (
              <Activity answered={!!m.text.trim() && m !== pending} mode={mode} recent={mode === 'recent' && i === entries.length - 1} steps={activitySteps(m.steps)} />
            ) : null}
            {m === pending ? status : user ? (
              <UserPrompt source={source ?? sessionFiles(m.targetId)} text={m.text} />
            ) : (
              <MarkdownView source={source ?? sessionFiles(m.targetId)} content={m.text} />
            )}
          </article>
        );
      })}
      {!pending && status}
      {showActivity &&
        (liveSteps.length ? (
          <Activity live={live} mode={mode} recent={mode === 'recent'} steps={liveSteps} />
        ) : (
          <div className="activity-heading">
            <RunWave />
            {live.headline}
          </div>
        ))}
    </div>
  );
});
