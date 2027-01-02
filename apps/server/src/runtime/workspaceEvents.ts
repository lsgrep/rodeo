import type { ContextWindow, ServerWsMessage } from '@rodeo/protocol';
import type { WebSocket } from 'ws';

type Progress = Extract<ServerWsMessage, { type: 'session.progress' }>;
type Mode = 'full' | 'summary' | 'delta';

const PROGRESS_BACKPRESSURE_BYTES = 1024 * 1024;

function summary({ progress }: Progress): Progress {
  const { targetId, provider, phase, stepCount, headline, startedAtMs, lastEventAtMs } = progress;
  return { type: 'session.progress', progress: { targetId, provider, phase, stepCount, headline, startedAtMs, lastEventAtMs } };
}

function compactProgress(current: Progress, previous?: Progress): Progress {
  // The runner slices a rolling window of immutable step objects. Fall back
  // to a full frame if it replaced any step, even one with the same index.
  const before = previous?.progress.recentSteps;
  const after = current.progress.recentSteps;
  if (!before?.length || !after?.length) return current;
  const start = before.indexOf(after[0]);
  if (start < 0) return current;
  const retainedSteps = before.length - start;
  for (let i = 0; i < retainedSteps; i++) {
    if (before[start + i] !== after[i]) return current;
  }
  return {
    type: 'session.progress',
    retainedSteps,
    progress: { ...current.progress, recentSteps: after.slice(retainedSteps) },
  };
}

export function workspaceEvents(pingIntervalMs = 25_000) {
  const clients = new Map<WebSocket, { mode: Mode; nativeLive: boolean; terminals: Set<string>; deltaStale: Set<string> }>();
  const progress = new Map<string, Progress>();
  // Preserve stream-only reports (ACP, Claude result limits) across the
  // final detail refresh without retaining steps, prompts or tool output.
  const completed = new Map<string, ContextWindow>();
  let stateSeq = 0;
  const streamContext = (id: string) => progress.get(id)?.progress.contextWindow ?? completed.get(id);
  const revision = () => stateSeq;

  function connect(socket: WebSocket, mode?: string, nativeLive = false) {
    // Older dashboards do not opt in and continue to get complete progress.
    const client = { nativeLive, mode: 'full' as Mode, terminals: new Set<string>(), deltaStale: new Set<string>() };
    clients.set(socket, client);
    let heartbeat: NodeJS.Timeout | undefined;
    if (pingIntervalMs > 0 && typeof socket.ping === 'function') {
      let alive = true;
      const markAlive = () => { alive = true; };
      socket.on('pong', markAlive);
      socket.on('message', markAlive);
      heartbeat = setInterval(() => {
        if (socket.readyState !== 1) return;
        if (!alive) {
          socket.terminate?.();
          return;
        }
        alive = false;
        socket.ping();
      }, pingIntervalMs);
      heartbeat.unref?.();
    }
    socket.once('close', () => {
      if (heartbeat) clearInterval(heartbeat);
      clients.delete(socket);
    });
    function watch(mode: Mode) {
      client.mode = mode;
      client.deltaStale.clear();
      // Entering detail view needs a fresh base for subsequent deltas.
      for (const event of progress.values()) socket.send(JSON.stringify(mode === 'summary' ? summary(event) : event));
    }
    watch(mode === 'delta' || mode === 'summary' ? mode : 'full');
    return { terminals: client.terminals, watch };
  }

  function broadcast(msg: ServerWsMessage) {
    let previous: Progress | undefined;
    if (msg.type === 'state.updated' || msg.type === 'memory.changed' || msg.type === 'pty.exit') {
      stateSeq++;
    } else if (msg.type === 'session.progress') {
      const { targetId, phase } = msg.progress;
      previous = progress.get(targetId);
      if (previous?.progress.phase !== phase) stateSeq++;
      completed.delete(targetId);
      if (phase === 'done') {
        progress.delete(targetId);
        if (msg.progress.contextWindow) completed.set(targetId, msg.progress.contextWindow);
        if (completed.size > 256) completed.delete(completed.keys().next().value!);
      } else progress.set(targetId, msg);
    }
    // Serialize once per format, and never serialize unattended terminal output.
    let full: string | undefined;
    let compact: string | undefined;
    let activity: string | undefined;
    for (const [socket, client] of clients) {
      if (socket.readyState !== 1) continue;
      if ((msg.type === 'live.item' || msg.type === 'live.activity') && !client.nativeLive) continue;
      if ((msg.type === 'pty.output' || msg.type === 'pty.exit') && !client.terminals.has(msg.ptyKey)) continue;
      if (msg.type === 'pty.exit') client.terminals.delete(msg.ptyKey);
      if (client.mode === 'summary' && (msg.type === 'message.created' || msg.type === 'message.delta')) continue;
      if (msg.type === 'session.progress') {
        const congested = (socket.bufferedAmount ?? 0) > PROGRESS_BACKPRESSURE_BYTES;
        if (congested && msg.progress.phase !== 'done') {
          if (client.mode === 'delta') client.deltaStale.add(msg.progress.targetId);
          continue;
        }
        if (client.mode === 'summary') {
          if (previous?.progress.phase !== msg.progress.phase) socket.send(activity ??= JSON.stringify(summary(msg)));
        } else if (client.mode === 'delta' && previous && !client.deltaStale.has(msg.progress.targetId)) {
          socket.send(compact ??= JSON.stringify(compactProgress(msg, previous)));
        } else {
          client.deltaStale.delete(msg.progress.targetId);
          socket.send(full ??= JSON.stringify(msg));
        }
      } else {
        socket.send(full ??= JSON.stringify(msg));
      }
    }
  }

  function hasTerminalSubscriber(ptyKey: string): boolean {
    for (const [socket, client] of clients) {
      if (socket.readyState === 1 && client.terminals.has(ptyKey)) return true;
    }
    return false;
  }

  function stats() {
    return {
      wsClients: clients.size,
      wsProgressStreams: progress.size,
      stateRevision: stateSeq,
    };
  }

  return { connect, broadcast, streamContext, hasTerminalSubscriber, revision, stats };
}
