import { runStructuredCli } from '../adapters/structuredCli.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions } from '@rodeo/protocol';
import { autonomousArgs, resolveCliBinary } from '../adapters/cliRunner.js';
import { fail } from '../db/systemVersions.js';
import { modelArgs } from './agentDefaults.js';
import { codexLimit, codexLimited } from './codexFailure.js';
import { supervisorDraft, type StructuredCompletion } from './problemSupervisor.js';
import { draftText, parsePreview } from './upgradeStream.js';

const VM_STRUCTURED_TIMEOUT_MS = 15 * 60_000;

export function codexDesigner(
  settings: AgentOptions,
  _unused?: undefined,
  repo?: string,
  noWorkspace?: boolean,
  offline?: boolean
): StructuredCompletion {
  return async (prompt, publish, schema, signal) => {
    const bin = repo ? 'codex' : resolveCliBinary('codex');
    if (!bin) fail('Codex is unavailable. Install the CLI or choose another agent.', 503);
    const scratch = await mkdtemp(join(tmpdir(), 'rodeo-design-'));
    try {
      const file = join(scratch, 'design.json');
      const output = join(scratch, 'reply.json');
      if (schema) await writeFile(file, JSON.stringify(schema));
      const flags = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        ...(repo && !noWorkspace
          ? autonomousArgs('codex')
          : [
              '--ignore-user-config',
              '--sandbox',
              'read-only',
              '--disable',
              'apps',
              '--disable',
              'plugins',
              '--disable',
              'hooks',
              '--disable',
              'shell_tool',
              '--disable',
              'multi_agent',
              '-c',
              'web_search="disabled"',
            ]),
        ...modelArgs('codex', settings),
        '--json',
        ...(schema ? ['--output-schema', repo ? '/input/schema.json' : file] : []),
        '--output-last-message',
        repo ? '/tmp/reply.json' : output,
        '-',
      ];
      publish({
        kind: 'step',
        title:
          'Codex · ' +
          (settings.model || 'CLI default model') +
          (repo ? ' · isolated container' : ' · read-only session'),
      });
      let invalidSchema = false;
      let limited = false;
      const { error, timedOut } = await runStructuredCli({
        bin,
        args: flags,
        project: repo
          ? {
              provider: 'codex',
              schema: schema ? file : undefined,
              reply: output,
              noWorkspace,
              offline,
            }
          : undefined,
        cwd: repo ?? scratch,
        input: prompt,
        signal,
        timeout: repo && !noWorkspace ? VM_STRUCTURED_TIMEOUT_MS : 300_000,
        line: (line) => {
          try {
            const data = JSON.parse(line);
            // Never surface raw CLI diagnostics, which can include prompt contents.
            if (data.type === 'turn.failed' || data.type === 'error')
              invalidSchema ||= /invalid_json_schema/.test(data.error?.message ?? data.message ?? '');
            if (data.type === 'turn.failed') limited ||= codexLimited(data.error?.message);
            if (
              data.type === 'item.started' &&
              ['command_execution', 'web_search', 'mcp_tool_call'].includes(data.item?.type)
            )
              publish({
                kind: 'step',
                key: 'codex-tool',
                title: 'Codex · ' + data.item.type.replaceAll('_', ' '),
              });
            if (data.type === 'turn.started')
              publish({ kind: 'step', title: 'Codex started processing the request' });
            if (data.type === 'turn.completed' && Number.isSafeInteger(data.usage?.output_tokens))
              publish({
                kind: 'step',
                title:
                  'Codex · ' +
                  Number(data.usage.input_tokens || 0).toLocaleString('en-US') +
                  ' input tokens · ' +
                  data.usage.output_tokens.toLocaleString('en-US') +
                  ' output tokens',
              });
          } catch {
            /* Only typed progress events are public. */
          }
        },
      });
      if (error)
        fail(
          timedOut
            ? 'Codex timed out after five minutes.'
            : invalidSchema
              ? 'Codex rejected the response schema supplied by Rodeo.'
              : limited
                ? codexLimit
                : 'Codex could not finish the request. Check CLI sign-in, model and usage limits.',
          502
        );
      const text = await readFile(output, 'utf8').catch(() => fail('Codex returned no final response.', 422));
      const answer = parsePreview(text, 'Codex');
      const detail = schema ? supervisorDraft(text) : draftText(text);
      if (detail) publish({ kind: 'agent', title: 'Codex', provider: 'codex', detail });
      return answer;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
