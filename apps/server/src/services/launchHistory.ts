import { launchPromptBlocks, type RunRecord } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { withoutMemory } from './memoryRecall.js';

// Keep the original request and pasted text, without recursively sharing earlier attachments.
function withoutReferences(text: string) {
  text = withoutMemory(text);
  if (!text.includes(launchPromptBlocks.references)) return text;
  return text.split(launchPromptBlocks.references).map((chunk, i) => {
    if (!i) return chunk;
    const lines = chunk.split('\n');
    let start = lines[0] === launchPromptBlocks.inspection.trimEnd() ? 1 : 0;
    while (lines[start]?.startsWith('{"reference":')) start++;
    return lines.slice(start).join('\n');
  }).join('').trimEnd();
}

type IndexedTurn = { sessionId: string; role: string; createdAt: string; text: string };

function savedHistory(db: RodeoDb, sessionIds: string[]) {
  if (!sessionIds.length) return [];
  // A native CLI may have additional turns or split one Rodeo reply across several
  // messages. Keep both sources labelled instead of splicing them into a false chronology.
  const indexed = db.db.prepare(`SELECT session_id AS sessionId, role, created_at AS createdAt, content AS text
    FROM historical_turns_fts WHERE entity_kind='solo' AND session_id IN (SELECT value FROM json_each(?))
      AND role IN ('user','assistant') ORDER BY CAST(turn_index AS INTEGER)`)
    .all(JSON.stringify(sessionIds)) as IndexedTurn[];
  return sessionIds.map((sessionId) => ({
    sessionId,
    messages: db.listMessages(sessionId, -1).map(({ author, provider, text, toolSummary, createdAt }) => ({
      author, provider, text: withoutReferences(text), toolSummary, createdAt,
    })),
    indexedTurns: indexed.filter((t) => t.sessionId === sessionId).map(({ role, text, createdAt }) => ({
      role, text: withoutReferences(text), createdAt,
    })),
  }));
}

// Called only for a validated selection. Never load transcripts into the @ menu.
export function runReference(db: RodeoDb, run: RunRecord) {
  const history = savedHistory(db, run.sessionId ? [run.sessionId] : []);
  const summary = {
    title: run.title,
    session: run.sessionId,
    sessionKind: run.sessionKind,
    provider: run.provider,
    status: run.status,
    outcome: run.outcomeSummary,
    branch: run.branchName,
    diff: run.diffStat,
    measuredValue: run.measuredValue,
    at: run.createdAt,
    instruction: withoutReferences(run.instruction),
  };
  const session = history[0];
  const hasHistory = session && (session.messages.length || session.indexedTurns.length);
  const local = session?.messages.findLast(
    (m) => ['codex', 'claude', 'agy'].includes(m.provider) && m.text !== '…'
  );
  const indexed = session?.indexedTurns.findLast((t) => t.role === 'assistant');
  const lastReply = indexed && (!local || indexed.createdAt > local.createdAt) ? indexed.text : local?.text;
  return {
    details: { ...summary, lastReply: lastReply?.slice(0, 3000) },
    truncated: !!lastReply && lastReply.length > 3000,
    snapshot: { run: summary, history },
    contents: hasHistory ? 'Run and saved conversation' : 'Run details only (no saved conversation)',
  };
}

export function pipelineReference(db: RodeoDb, id: string) {
  const pipeline = db.getPipeline(id);
  if (!pipeline)
    throw Object.assign(new Error('The referenced pipeline is no longer available.'), { statusCode: 409 });

  const { planHistory, ...current } = pipeline;
  current.objective = withoutReferences(current.objective);
  const sessions = new Set<string>();
  for (const stage of current.stages) {
    for (const task of stage.tasks) {
      if (task.sessionId) sessions.add(task.sessionId);
      task.instruction = withoutReferences(task.instruction);
    }
  }
  const history = savedHistory(db, [...sessions]);
  const hasHistory = history.some((s) => s.messages.length || s.indexedTurns.length);
  const run = db.getRun(id);
  const summary = {
    runId: run?.id,
    status: current.status,
    outcome: run?.outcomeSummary,
    promotedTaskId: current.promotedTaskId,
    stages: current.stages.map(({ title, status, tasks }) => ({ title, status, tasks: tasks.length })),
    objective: current.objective,
  };
  return {
    details: summary,
    snapshot: { runId: run?.id, outcome: run?.outcomeSummary, pipeline: current, history },
    contents: `${current.stages.length} stages, tasks, results and judgments` +
      (hasHistory ? ' with saved task conversations' : ' (no saved task conversations)'),
  };
}
