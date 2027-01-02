// Plain-language progress for a Live turn: one step per tool call while it runs, one summary once it ends.

export interface LiveStep {
  /** Shown while the step runs, e.g. "Checking pipelines". */
  label: string;
  /** Shown once the turn is over when nothing was looked up, e.g. "Prepared the action". */
  done: string;
  /** What the step looked at, e.g. ["pipelines"]. */
  subjects: string[];
}

const TABLE_SUBJECTS = new Map([
  ['projects', 'projects'],
  ['goals', 'goals'],
  ['routines', 'routines'],
  ['routine_readings', 'routines'],
  ['runs', 'runs'],
  ['pipelines', 'pipelines'],
  ['pipeline_stages', 'pipelines'],
  ['pipeline_tasks', 'pipelines'],
  ['inbox', 'the inbox'],
  ['approvals', 'approvals'],
  ['memories', 'memory'],
  ['learned_rules', 'learned rules'],
  ['queued_messages', 'queued messages'],
  ['worktrees', 'worktrees'],
  ['system_log', 'the system log'],
]);

const RECORD_SUBJECTS = new Map<string, { one: string; subject?: string }>([
  ['run', { one: 'the run', subject: 'runs' }],
  ['pipeline', { one: 'the pipeline', subject: 'pipelines' }],
  ['routine', { one: 'the routine', subject: 'routines' }],
  ['goal', { one: 'the goal', subject: 'goals' }],
  ['inbox', { one: 'the inbox item', subject: 'the inbox' }],
  ['approval', { one: 'the approval', subject: 'approvals' }],
  ['live_thread', { one: 'this conversation' }],
]);

const MAX_NAMED_SUBJECTS = 3;

function listSubjects(subjects: string[]): string {
  const named = subjects.slice(0, MAX_NAMED_SUBJECTS);
  const rest = subjects.length - named.length;
  if (rest > 0) return `${named.join(', ')} and ${rest} more`;
  if (named.length < 2) return named[0] ?? 'the workspace';
  return `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
}

function querySubjects(sql: string): string[] {
  const words = sql.toLowerCase().replace(/'[^']*'|"[^"]*"/g, ' ').match(/[a-z_]+/g) ?? [];
  const subjects = words.map((word) => TABLE_SUBJECTS.get(word)).filter((subject) => subject !== undefined);
  return Array.from(new Set(subjects));
}

function formatElapsed(ms: number): string {
  if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function describeCards(count: number): LiveStep {
  const cards = count === 1 ? 'a card' : count > 1 ? `${count} cards` : 'cards';
  return { label: `Preparing ${cards}`, done: `Prepared ${cards}`, subjects: [] };
}

export function describeLiveStep(tool: string, rawArgs: string): LiveStep {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(rawArgs || '{}') as Record<string, unknown>;
  } catch {
    // The tool itself reports the invalid arguments. The step still gets a label.
  }

  if (tool === 'query') {
    const subjects = querySubjects(String(args.sql ?? ''));
    const list = listSubjects(subjects);
    return { label: `Checking ${list}`, done: `Checked ${list}`, subjects };
  }
  if (tool === 'read') {
    const record = RECORD_SUBJECTS.get(String(args.kind ?? '')) ?? { one: 'the record' };
    return {
      label: `Reading ${record.one}`,
      done: `Read ${record.one}`,
      subjects: record.subject ? [record.subject] : [],
    };
  }
  if (tool === 'show') {
    return describeCards(Array.isArray(args.cards) ? args.cards.length : 0);
  }
  if (tool === 'choice') return { label: 'Preparing options', done: 'Prepared options', subjects: [] };
  if (tool === 'propose') return { label: 'Preparing the action', done: 'Prepared the action', subjects: [] };
  if (tool === 'open') return { label: 'Finding the screen', done: 'Found the screen', subjects: [] };
  return { label: 'Working', done: 'Worked on it', subjects: [] };
}

export function summarizeLiveSteps(steps: LiveStep[], elapsedMs: number): string | undefined {
  const last = steps[steps.length - 1];
  if (!last) return undefined;
  const subjects = Array.from(new Set(steps.flatMap((step) => step.subjects)));
  const what = subjects.length > 0 ? `Checked ${listSubjects(subjects)}` : last.done;
  return `${what} · ${formatElapsed(elapsedMs)}`;
}
