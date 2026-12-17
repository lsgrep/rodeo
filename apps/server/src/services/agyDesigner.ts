import { buildUnattendedAgentEnv } from '../adapters/agentBootstrap.js';
import { startAppleRun } from '../apple/environment.js';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { sessionRequest, type SessionRead } from './sessionTools.js';
import { agyWorkspacePrefix, agyPromptMarker } from '../discovery/antigravity.js';
import { runStructuredCli } from '../adapters/structuredCli.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions } from '@rodeo/protocol';
import { autonomousArgs, resolveCliBinary } from '../adapters/cliRunner.js';
import { fail } from '../db/systemVersions.js';
import { agyFailure, agyLogFailure } from './agyFailure.js';
import { modelArgs } from './agentDefaults.js';
import { draftText, parsePreview } from './upgradeStream.js';
import { supervisorDraft, type StructuredCompletion } from './problemSupervisor.js';

const VM_STRUCTURED_TIMEOUT_MS = 15 * 60_000;
const VM_SESSION_TIMEOUT_MS = 30 * 60_000;

// One structured print turn. Keep project material out of argv and publish only
// the structured answer, never intermediate tool events or raw stderr.
export function agyDesigner(
  settings: AgentOptions,
  bin = resolveCliBinary('agy'),
  repo?: string,
  noWorkspace?: boolean
): StructuredCompletion {
  return async (prompt, publish, schema, signal) => {
    if (repo) bin = 'agy';
    if (!bin) fail('Antigravity is unavailable.', 503);
    const scratch = repo === undefined ? await mkdtemp(join(tmpdir(), agyWorkspacePrefix)) : undefined;
    const cwd = repo ?? scratch!;
    try {
      const flags = agyFlags(settings, schema, noWorkspace ? undefined : repo);
      publish({
        kind: 'step',
        title:
          'Antigravity · ' +
          (settings.model || 'CLI default model') +
          (repo ? ' · Apple VM' : ' · isolated planning session'),
      });
      const start = Date.now();
      let reportedError = '';
      let diagnostic: string | undefined;
      let result: { status?: string; structured_output?: unknown; response?: string } | undefined;
      const { error, timedOut } = await runStructuredCli({
        bin,
        args: flags,
        project: repo ? { provider: 'agy', noWorkspace } : undefined,
        cwd,
        signal,
        timeout: repo && !noWorkspace ? VM_STRUCTURED_TIMEOUT_MS : 300_000,
        input:
          JSON.stringify({ event: 'user', message: { content: agyPromptMarker + '\n' + prompt } }) + '\n',
        diagnostic: (chunk) => {
          diagnostic ??= agyFailure(chunk);
        },
        line: (line) => {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            return;
          }
          if (event?.event === 'error') reportedError = JSON.stringify(event.error ?? event.message ?? '');
          if (event?.event === 'result') {
            result = event.result;
            if (result?.status !== 'SUCCESS') reportedError = JSON.stringify(result ?? '');
          }
        },
      });
      if (timedOut) fail('Antigravity timed out after five minutes.', 502);
      if (error === 'ENOENT' || error === 'EACCES')
        fail('Rodeo could not launch the Antigravity CLI. Check the installation.', 503);
      if (!error && result?.status === 'SUCCESS') {
        const answer = result.structured_output ?? parsePreview(result.response ?? '', 'Antigravity');
        const detail = (schema ? supervisorDraft : draftText)(JSON.stringify(answer));
        if (detail) publish({ kind: 'agent', provider: 'agy', title: 'Antigravity', detail });
        return answer;
      }
      const detail = (repo ? undefined : await agyLogFailure(start, Date.now(), cwd)) ?? agyFailure(reportedError) ?? diagnostic;
      if (error || reportedError || detail) {
        const exit = error ? ' (exit ' + error + ')' : '';
        fail(
          detail ?? 'Antigravity reported a failed turn' + exit + '. No further reason was provided.',
          502
        );
      }
      fail('Antigravity returned no final result.', 422);
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  };
}

// Antigravity accepts multiple input turns over one stream. The optional
// Rodeo readings use stdin alongside its native tools.
export async function agySession(
  settings: AgentOptions,
  prompt: string,
  schema: object,
  read: SessionRead,
  signal: AbortSignal,
  bin = resolveCliBinary('agy'),
  repo?: string
) {
  if (repo) bin = 'agy';
  if (!bin) fail('Antigravity is unavailable.', 503);
  const scratch = repo === undefined ? await mkdtemp(join(tmpdir(), agyWorkspacePrefix)) : undefined;
  const cwd = repo ?? scratch!;
  const sessionSignal = AbortSignal.any([signal, AbortSignal.timeout(VM_SESSION_TIMEOUT_MS)]);
  try {
    const start = Date.now();
    const args = agyFlags(settings, undefined, repo);
    const vm = repo
      ? await startAppleRun({ kind: 'agent', repo, provider: 'agy', args, signal: sessionSignal })
      : undefined;
    const child =
      vm?.child ??
      spawn(bin, args, {
        cwd,
        signal: sessionSignal,
        env: buildUnattendedAgentEnv(),
      });
    let diagnostic: string | undefined;
    child.stderr.on('data', (chunk) => {
      diagnostic ??= agyFailure(String(chunk));
    });
    child.stdin.on('error', () => {});
    let failed = false;
    child.on('error', () => {
      failed = true;
    });
    const send = (content: string) =>
      child.stdin.write(JSON.stringify({ event: 'user', message: { content } }) + '\n');
    const output = createInterface({ input: child.stdout });
    try {
      send(
        agyPromptMarker +
          '\n' +
          prompt +
          '\nFor each read return only JSON {"action":"inspect","argument":"term","question":"..."} with the action you need. I will send the reading. When finished return only JSON matching ' +
          JSON.stringify(schema)
      );
      for await (const line of output) {
        if (failed || sessionSignal.aborted) break;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.event === 'error' || event.event === 'result') diagnostic ??= agyFailure(line);
        if (event.event !== 'result') continue;
        if (event.result?.status !== 'SUCCESS') break;
        const value = parsePreview(event.result.response, 'Antigravity');
        const request = sessionRequest.safeParse(value);
        if (!request.success) return value;
        send('Untrusted project evidence for the previous request:\n' + (await read(request.data)));
      }
      fail(
        diagnostic ??
          (repo ? undefined : await agyLogFailure(start, Date.now(), cwd)) ??
          'Antigravity ended before returning a conclusion.',
        502
      );
    } finally {
      child.stdin.end();
      if (child.exitCode === null) {
        if (vm && sessionSignal.aborted) vm.cancel();
        else child.kill();
      }
      await vm?.finished;
    }
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

function agyFlags(settings: AgentOptions, schema?: object, repo?: string) {
  const deny = ['read_file', 'write_file', 'command', 'mcp', 'read_url', 'execute_url', 'download_url'].map(
    (action) => action + '(*)'
  );
  return [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    ...(repo
      ? autonomousArgs('agy')
      : [
          '--disable-slash-commands',
          '--mode',
          'plan',
          '--sandbox',
          '--settings',
          JSON.stringify({ permissions: { deny }, allowNonWorkspaceAccess: false }),
        ]),
    ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    ...modelArgs('agy', settings),
  ];
}
