import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ContentBlock,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type ToolCallUpdate,
} from '@agentclientprotocol/sdk';
import {
  acpUnavailable,
  type AcpAgent,
  type AcpConfig,
  type LiveRunProgress,
  type LiveStepItem,
} from '@rodeo/protocol';
import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { buildUnattendedAgentEnv } from './agentBootstrap.js';
import { ContextText, contextWindow } from '../discovery/contextWindow.js';
import type { AcpAgents } from '../db/acpAgents.js';
import type { HeadlessTurnOptions, HeadlessTurnResult } from './cliRunner.js';
import { runLimitMs, silenceLimitMs } from './runLimits.js';

export type AcpTurn = ReturnType<AcpAgents['turn']> & { history?: string };

// Check the nearest existing parent too, so a new file below a symlink
// cannot be approved as an edit inside the workspace.
function inside(cwd: string, location: string): boolean {
  try {
    let file = path.resolve(cwd, location);
    while (!fs.lstatSync(file, { throwIfNoEntry: false })) file = path.dirname(file);
    const relative = path.relative(fs.realpathSync(cwd), fs.realpathSync(file));
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function terminate(child: ChildProcess) {
  if (!child.pid) return;
  const pid = child.pid;
  const kill = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      /* already exited */
    }
  };
  kill('SIGTERM');
  const timer = setTimeout(() => kill('SIGKILL'), 3000);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}

interface Run {
  turn: AcpTurn;
  opts: HeadlessTurnOptions;
  register: (child: ChildProcess, stop: () => void) => () => void;
  result: HeadlessTurnResult;
}

async function connect(config: AcpConfig, cwd: string, run?: Run): Promise<AcpAgent> {
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    throw Error('Workspace directory is unavailable.');
  const child = spawn(config.command, config.args, {
    cwd,
    env: buildUnattendedAgentEnv({}, run?.opts.workspace?.env),
    detached: true,
    stdio: 'pipe',
  });
  child.stderr.resume();
  const opts = run?.opts;
  const redact = opts?.workspace?.redact ?? (text => text);
  const startedAtMs = Date.now();
  const abort = new AbortController();
  let sessionId: string | undefined;
  let stopped: string | undefined;
  let accepting = false;
  let stepCount = 0;
  let timer: NodeJS.Timeout | undefined;
  const tools = new Map<string, ToolCallUpdate>();
  const steps: LiveStepItem[] = [];
  let context: LiveRunProgress['contextWindow'];
  let textUsage = new ContextText();
  const selectModel = (options?: SessionConfigOption[] | null) => {
    const option = options?.find(o => o.category === 'model');
    if (option?.type !== 'select') return;
    const model = redact(option.currentValue);
    if (context?.model !== model) {
      textUsage = new ContextText();
      context = { model };
    }
  };
  let current: Pick<LiveRunProgress, 'phase' | 'headline' | 'detail'> = {
    phase: 'starting', headline: 'Connecting to ACP agent…',
  };
  const emit = () => {
    if (!opts?.targetId) return;
    opts.onProgress?.({
      targetId: opts.targetId,
      messageId: opts.messageId,
      provider: config.id,
      pid: child.pid,
      model: context?.model,
      contextWindow: context,
      contextTokens: context?.usedTokens,
      startedAtMs,
      lastEventAtMs: Date.now(),
      ...current,
      stepCount,
      recentSteps: steps.slice(-20),
      toolSummary: run?.result.toolSummary,
    });
  };
  let lastChunkProgressMs = 0;
  const progress = (phase: LiveRunProgress['phase'], headline: string, detail?: string) => {
    current = { phase, headline, detail };
    lastChunkProgressMs = Date.now();
    emit();
  };
  const toolEvent = (title: string, output: boolean, body?: string, isError?: boolean) => {
    if (!run) return;
    steps.push({
      index: ++stepCount,
      kind: output ? 'tool_output' : 'tool_call',
      title,
      body,
      timestamp: new Date().toISOString(),
      isError,
    });
    // Keep a bounded record after the live progress stream is gone.
    if (steps.length > 100) steps.shift();
    run.result.steps = steps;
    run.result.toolSummary = steps
      .slice(-5)
      .map((s) => s.title)
      .join(' · ');
    opts?.onTool?.(run.result.toolSummary);
    progress(output ? 'tool_result' : 'tool_running', title, body?.slice(0, 240));
  };
  const arm = (ms: number, reason: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => stop(reason), ms);
  };
  const activity = () => arm(opts?.inactivityTimeoutMs ?? silenceLimitMs, 'Agent stopped responding.');
  const app = new ClientApp()
    .onNotification('session/update', ({ params }) => {
      // session/load replays history. Only accept updates for the active prompt.
      if (!run || !accepting || params.sessionId !== sessionId) return;
      activity();
      const u = params.update;
      if (u.sessionUpdate === 'usage_update') {
        context = contextWindow({ model: context?.model, usedTokens: u.used, maxTokens: u.size,
          basis: 'reported', estimates: textUsage.estimates(u.used) });
        emit();
      } else if (u.sessionUpdate === 'config_option_update') {
        selectModel(u.configOptions);
        emit();
      } else if (u.sessionUpdate === 'compaction_update' && u.status === 'completed') {
        textUsage = new ContextText();
        context = contextWindow({ model: context?.model, maxTokens: context?.maxTokens });
        progress('thinking', 'Context compacted');
      } else if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
        const text = redact(u.content.text);
        textUsage.add('conversation', text);
        run.result.text += text;
        opts?.onDelta?.(text);
        if (current.phase !== 'responding' || Date.now() - lastChunkProgressMs >= 1000) {
          progress('responding', 'Streaming response…', run.result.text.slice(-180));
        }
      } else if (u.sessionUpdate === 'agent_thought_chunk') {
        if (current.phase !== 'thinking' || Date.now() - lastChunkProgressMs >= 1000) {
          progress('thinking', 'Thinking…');
        }
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        const tool = { ...tools.get(u.toolCallId), ...u };
        const title = redact(tool.title || tool.kind || 'Tool').slice(0, 140);
        const done = tool.status === 'completed' || tool.status === 'failed';
        if (done) tools.delete(u.toolCallId);
        else tools.set(u.toolCallId, tool);
        const body =
          tool.content
            ?.map((c) =>
              c.type === 'content' && c.content.type === 'text'
                ? c.content.text
                : c.type === 'diff'
                  ? c.path
                  : ''
            )
            .join('\n') || JSON.stringify(tool.rawOutput ?? tool.rawInput);
        if (done) {
          const category = tool.kind === 'read' && tool.status !== 'failed' ? 'files' : 'toolOutput';
          if (typeof tool.rawOutput === 'string') textUsage.add(category, tool.rawOutput);
          else for (const part of tool.content ?? [])
            if (part.type === 'content' && part.content.type === 'text') textUsage.add(category, part.content.text);
        }
        toolEvent(
          title + (tool.status ? ' · ' + tool.status : ''),
          done,
          body && redact(body).slice(0, 4000),
          tool.status === 'failed'
        );
      }
    })
    .onRequest(
      'session/request_permission',
      async ({ params, signal }): Promise<RequestPermissionResponse> => {
        const cancelled = { outcome: { outcome: 'cancelled' } } as const;
        if (!run || !accepting || params.sessionId !== sessionId) return cancelled;
        activity();
        const tool = { ...tools.get(params.toolCall.toolCallId), ...params.toolCall };
        const title = redact(tool.title || tool.kind || 'Tool').slice(0, 140);
        const description = redact([
          tool.title || title,
          JSON.stringify(tool.rawInput),
          ...(tool.locations?.map((l) => l.path) ?? []),
          ...(tool.content?.map((c) => (c.type === 'diff' ? c.path : '')) ?? []),
        ]
          .filter(Boolean)
          .join(' · '));
        const once = params.options.find((o) => o.kind === 'allow_once');
        const diffs = tool.content?.filter(c => c.type === 'diff') ?? [];
        let denial: string | undefined;
        if (!once) denial = 'no one-time approval option';
        else if (run.turn.readonly && (diffs.length || (tool.kind !== 'read' && tool.kind !== 'search')))
          denial = 'read-only stage';
        else if ([...(tool.locations ?? []), ...diffs].some(l => !inside(cwd, l.path)))
          denial = 'outside the workspace';
        let allow = !denial;
        if (allow && run.turn.supervised) {
          toolEvent('Waiting for permission in Inbox · ' + title, false, description.slice(0, 4000));
          allow = await run.turn.ask(description, AbortSignal.any([signal, abort.signal]));
          if (accepting) activity();
        }
        if (signal.aborted || !accepting) return cancelled;
        const option = allow ? once : params.options.find((o) => o.kind === 'reject_once');
        toolEvent(
          (allow ? 'Allowed once · ' : 'Denied · ') + title + (denial ? ' (' + denial + ')' : ''),
          true,
          description.slice(0, 4000),
          !allow
        );
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
      }
    );
  const connection = app.connect(
    ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)
  );
  const { agent } = connection;
  child.once('error', (err) => connection.close(err));
  child.stdin.on('error', (err) => connection.close(err));
  // A subprocess may inherit stdout and keep it open after the agent exits.
  child.once('exit', () => {
    const drain = setTimeout(() => connection.close(Error('Agent exited.')), 250);
    drain.unref();
    child.once('close', () => clearTimeout(drain));
  });
  function stop(reason: string) {
    if (stopped) return;
    stopped = reason;
    accepting = false;
    abort.abort();
    if (sessionId) {
      void agent.notify('session/cancel', { sessionId }).catch(() => {});
      clearTimeout(timer);
      timer = setTimeout(() => connection.close(), 1000);
    } else connection.close();
  }
  const unregister = run?.register(child, () => stop('Cancelled.'));
  arm(30000, 'Timed out connecting to the ACP agent.');
  const wall = setTimeout(() => stop('Maximum run time reached.'), runLimitMs);
  try {
    emit();
    const init = await agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { session: { compaction: {} } },
      clientInfo: { name: 'rodeo', version: '2.1.0' },
    });
    abort.signal.throwIfAborted();
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw Error(`Requires ACP v${PROTOCOL_VERSION}, agent returned v${init.protocolVersion}.`);
    const caps = init.agentCapabilities;
    const info: AcpAgent = {
      id: config.id,
      autonomyMode: config.autonomyMode,
      protocolVersion: init.protocolVersion,
      implementation: init.agentInfo ? [init.agentInfo.name, init.agentInfo.version].join(' ') : undefined,
      loadSession: !!caps?.loadSession,
      image: !!caps?.promptCapabilities?.image,
      audio: !!caps?.promptCapabilities?.audio,
      embeddedContext: !!caps?.promptCapabilities?.embeddedContext,
    };
    const reason = acpUnavailable(info, !!opts?.imagePaths?.length);
    if (reason) throw Error(reason);
    const previous = run?.turn.sessionId;
    const setup = { cwd, mcpServers: [] };
    if (previous && info.loadSession) {
      try {
        const session = await agent.request('session/load', { ...setup, sessionId: previous });
        selectModel(session.configOptions);
      } catch (err) {
        if (!stopped) run?.turn.saveSession();
        throw err;
      }
      sessionId = previous;
    } else {
      const session = await agent.request('session/new', { ...setup });
      selectModel(session.configOptions);
      sessionId = session.sessionId;
      if (!sessionId) throw Error('Agent did not create an ACP session.');
      if (info.loadSession) run?.turn.saveSession(sessionId);
    }
    if (!run || !opts) return info;
    const prompt: ContentBlock[] = [];
    if (!(previous && info.loadSession) && run.turn.history)
      prompt.push({ type: 'text', text: 'Prior conversation for context only\n' + run.turn.history });
    prompt.push({ type: 'text', text: opts.prompt });
    for (const file of opts.imagePaths ?? []) {
      prompt.push({
        type: 'image',
        mimeType: 'image/' + path.extname(file).slice(1),
        data: await readFile(file, 'base64'),
      });
    }
    abort.signal.throwIfAborted();
    for (const part of prompt) if (part.type === 'text') textUsage.add('conversation', part.text);
    accepting = true;
    activity();
    progress('thinking', 'Waiting for agent…');
    const response = await agent.request('session/prompt', { sessionId, prompt });
    if (stopped || response.stopReason !== 'end_turn') throw Error('Turn stopped · ' + response.stopReason);
    return info;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw Error(stopped || (connection.signal.aborted ? 'Agent disconnected. ' + message : message));
  } finally {
    accepting = false;
    abort.abort();
    clearTimeout(timer);
    clearTimeout(wall);
    unregister?.();
    connection.close();
    terminate(child);
    progress('done', stopped || 'Turn finished');
  }
}

export async function testAcp(config: AcpConfig) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'rodeo-acp-'));
  try {
    return await connect(config, cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function runAcpTurn(
  opts: HeadlessTurnOptions,
  register: Run['register']
): Promise<HeadlessTurnResult> {
  const result: HeadlessTurnResult = { text: '', exitCode: 0 };
  try {
    const turn = opts.acp;
    if (!turn || turn.config.id !== opts.provider) throw Error('ACP agent is not configured.');
    if (opts.isolatedPrototype) throw Error('ACP agents cannot run in an isolated container.');
    await connect(turn.config, path.resolve(opts.cwd), { opts, turn, register, result });
    if (opts.workspace) result.text = opts.workspace.redact(result.text);
    result.finalAnswer = result.text.trim();
    if (!result.text) result.text = '(Turn completed with no text output)';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const notice = '\n\nACP · ' + (opts.workspace?.redact(message) ?? message);
    opts.onDelta?.(notice);
    result.text = (result.text + notice).trim();
    result.exitCode = 1;
    result.interrupted = true;
  }
  return result;
}
