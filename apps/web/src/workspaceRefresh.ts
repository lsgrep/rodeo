import { isReplyPlaceholder, type DashboardSnapshot, type SoloSession, type SwarmMessage } from '@rodeo/protocol';
import type { api } from './api';

type Read = (signal: AbortSignal) => Promise<void>;

// A notification received during a read might describe a later change. Share
// one trailing read across the burst, including callers awaiting a mutation.
export class WorkspaceRefresh {
  private active?: {
    key: string;
    controller: AbortController;
    result: Promise<void>;
    next?: Promise<void>;
  };

  run(key: string, read: Read): Promise<void> {
    const active = this.active;
    if (active?.key === key) {
      const followUp = () => {
        if (this.active !== active) return;
        this.active = undefined;
        return this.run(key, read);
      };
      return active.next ??= active.result.then(followUp, followUp);
    }
    this.cancel();
    const controller = new AbortController();
    const result = read(controller.signal);
    this.active = { key, controller, result };
    const finish = () => {
      if (this.active?.controller === controller && !this.active.next) this.active = undefined;
    };
    result.then(finish, finish);
    return result;
  }

  cancel() {
    this.active?.controller.abort();
    this.active = undefined;
  }
}

export function withLaunch(
  snapshot: DashboardSnapshot,
  launch: Awaited<ReturnType<typeof api.launchRun>>
): DashboardSnapshot {
  // A socket update can beat the POST response and already contain newer data.
  function include<T extends { id: string }>(rows: T[], item?: T) {
    return item && !rows.some(row => row.id === item.id) ? [item, ...rows] : rows;
  }
  return {
    ...snapshot,
    runs: include(snapshot.runs, launch.run),
    solos: include(snapshot.solos, launch.solo),
    pipelines: include(snapshot.pipelines ?? [], launch.pipeline),
  };
}

function unindexedAnswerTail(fetchedMessages: SwarmMessage[], liveText: string, liveId?: string) {
  const lastUserIdx = fetchedMessages.findLastIndex(m => m.provider === 'user');
  let remaining = liveText.trim();
  let stripped = false;
  for (const m of fetchedMessages.slice(lastUserIdx + 1)) {
    const isAssistant = m.roleKind ? m.roleKind === 'assistant' : m.provider !== 'user' && m.provider !== 'system';
    if (m.id === liveId || !isAssistant) continue;
    const text = m.text.trim();
    if (!text) continue;
    if (remaining.startsWith(text)) {
      remaining = remaining.slice(text.length).trimStart();
      stripped = true;
    } else if (text.startsWith(remaining) || remaining.endsWith(text)) {
      remaining = '';
      stripped = true;
    }
  }
  return { text: stripped ? remaining : liveText, stripped };
}

// Preserve newer streamed deltas and newly created live messages when an in-flight
// GET /api/sessions/:id snapshot resolves after WebSocket events arrived.
export function mergeFetchedSoloMessages(
  current: SoloSession | undefined,
  fetched: SoloSession,
  hadLiveStreamSinceFetchStart: boolean,
  createdIdsSinceFetchStart?: ReadonlySet<string>
): SoloSession {
  if (!hadLiveStreamSinceFetchStart || !current || current.id !== fetched.id || !current.messages?.length) {
    return fetched;
  }
  const currentMessages = current.messages;
  const currentById = new Map(currentMessages.map(m => [m.id, m]));
  const fetchedMessages = fetched.messages ?? [];
  const fetchedIndexById = new Map(fetchedMessages.map((m, idx) => [m.id, idx]));
  const consumedIds = new Set(fetchedMessages.map(m => m.id));

  const merged: SwarmMessage[] = [];
  for (const m of fetchedMessages) {
    const live = currentById.get(m.id);
    if (!live || live.provider === 'user' || isReplyPlaceholder(live, current.worktreeSetup)) {
      merged.push(m);
      continue;
    }
    const { text, stripped } = unindexedAnswerTail(fetchedMessages, live.text, m.id);
    if (stripped && !text) continue;
    if (isReplyPlaceholder(m, fetched.worktreeSetup) || text.length > m.text.length) {
      merged.push({ ...m, text });
    } else {
      merged.push(m);
    }
  }

  // Only examine live messages positioned after the last message shared with fetchedMessages
  // so older messages trimmed out of a paginated window are never re-appended at the bottom.
  let lastSharedIndex = -1;
  let lastSharedFetchedIndex = -1;
  for (let i = currentMessages.length - 1; i >= 0; i--) {
    const fetchedIdx = fetchedIndexById.get(currentMessages[i]!.id);
    if (fetchedIdx !== undefined) {
      lastSharedIndex = i;
      lastSharedFetchedIndex = fetchedIdx;
      break;
    }
  }
  const trailingLive = lastSharedIndex >= 0
    ? currentMessages.slice(lastSharedIndex + 1)
    : fetchedMessages.length === 0 ? currentMessages : [];
  const fetchedTail = lastSharedFetchedIndex >= 0
    ? fetchedMessages.slice(lastSharedFetchedIndex + 1)
    : fetchedMessages;

  let appendedNewUserTurn = false;
  let appendedPlaceholder = false;
  for (const live of trailingLive) {
    if (consumedIds.has(live.id)) continue;
    // Messages created before the HTTP fetch started were already in SQLite when the server
    // built fetched.messages; if their UUIDs are absent now, native indexed turns replaced them.
    const isNewlyCreated = createdIdsSinceFetchStart
      ? createdIdsSinceFetchStart.has(live.id)
      : fetchedTail.length === 0;
    if (live.provider === 'user') {
      if (!isNewlyCreated) continue;
      const prompt = live.text.trim();
      const alreadyIndexed = prompt.length > 0 && fetchedTail.some(
        m => m.provider === 'user' && m.text.trim().startsWith(prompt)
      );
      consumedIds.add(live.id);
      if (alreadyIndexed) continue;
      merged.push(live);
      appendedNewUserTurn = true;
      continue;
    }
    if (isReplyPlaceholder(live, current.worktreeSetup) || isReplyPlaceholder(live, fetched.worktreeSetup)) {
      if (isNewlyCreated && (fetched.status === 'running' || appendedNewUserTurn) && merged.at(-1)?.provider === 'user') {
        merged.push(live);
        consumedIds.add(live.id);
        appendedPlaceholder = true;
      }
      continue;
    }
    if (isNewlyCreated && (appendedNewUserTurn || fetchedTail.length === 0)) {
      merged.push(live);
      consumedIds.add(live.id);
      continue;
    }
    if (fetched.status === 'running' && live === currentMessages.at(-1) && live.provider === fetched.provider) {
      const { text, stripped } = unindexedAnswerTail(fetchedMessages, live.text, live.id);
      if (stripped && text) {
        merged.push({ ...live, text });
        consumedIds.add(live.id);
      }
    }
  }

  return {
    ...fetched,
    status: appendedPlaceholder ? 'running' : fetched.status,
    messages: merged,
    queuedMessages: fetched.queuedMessages?.filter(q => !consumedIds.has(q.id)),
  };
}
