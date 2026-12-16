import { agyWorkspacePrefix, agyPromptMarker } from '../discovery/antigravity.js';
import { runStructuredCli } from '../adapters/structuredCli.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions } from '@rodeo/protocol';
import { resolveCliBinary } from '../adapters/cliRunner.js';
import { fail } from '../db/systemVersions.js';
import { agyFailure, agyLogFailure } from './agyFailure.js';
import { modelArgs } from './agentDefaults.js';
import { draftText, parsePreview, type Publish } from './upgradeStream.js';

// One structured print turn. Keep project material out of argv and publish only
// the structured answer, never intermediate tool events or raw stderr.
export function agyDesigner(settings: AgentOptions, bin = resolveCliBinary('agy')) {
  return async (prompt: string, publish: Publish, schema?: object, signal?: AbortSignal) => {
    if (!bin) fail('Antigravity is unavailable.', 503);
    const cwd = await mkdtemp(join(tmpdir(), agyWorkspacePrefix));
    try {
      const flags = agyFlags(settings, schema);
      publish({
        kind: 'step',
        title:
          'Antigravity · ' +
          (settings.model || 'CLI default model') +
          ' · isolated planning session',
      });
      const start = Date.now();
      let reportedError = '';
      let diagnostic: string | undefined;
      let result: { status?: string; structured_output?: unknown; response?: string } | undefined;
      const { error, timedOut } = await runStructuredCli({
        bin,
        args: flags,
        cwd,
        signal,
        timeout: 300_000,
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
        const detail = schema && answer && typeof answer === 'object' && 'name' in answer && typeof answer.name === 'string'
          ? answer.name.slice(0, 1500)
          : draftText(JSON.stringify(answer));
        if (detail) publish({ kind: 'agent', provider: 'agy', title: 'Antigravity', detail });
        return answer;
      }
      const detail = (await agyLogFailure(start, Date.now(), cwd)) ?? agyFailure(reportedError) ?? diagnostic;
      if (error || reportedError || detail) {
        const exit = error ? ' (exit ' + error + ')' : '';
        fail(
          detail ?? 'Antigravity reported a failed turn' + exit + '. No further reason was provided.',
          502
        );
      }
      fail('Antigravity returned no final result.', 422);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}

function agyFlags(settings: AgentOptions, schema?: object) {
  const deny = ['read_file', 'write_file', 'command', 'mcp', 'read_url', 'execute_url', 'download_url'].map(
    (action) => action + '(*)'
  );
  return [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--mode',
    'plan',
    '--sandbox',
    '--settings',
    JSON.stringify({ permissions: { deny }, allowNonWorkspaceAccess: false }),
    ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    ...modelArgs('agy', settings),
  ];
}
