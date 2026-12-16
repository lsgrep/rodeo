import { runStructuredCli } from '../adapters/structuredCli.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOptions } from '@rodeo/protocol';
import { resolveCliBinary } from '../adapters/cliRunner.js';
import { fail } from '../db/systemVersions.js';
import { modelArgs } from './agentDefaults.js';
import { draftText, parsePreview, type Publish } from './upgradeStream.js';

export function codexPreview(settings: AgentOptions) {
  return async (prompt: string, publish: Publish) => {
    const bin = resolveCliBinary('codex');
    if (!bin) fail('Codex is unavailable. Install the CLI or choose another agent.', 503);
    const scratch = await mkdtemp(join(tmpdir(), 'rodeo-preview-'));
    try {
      const output = join(scratch, 'reply.json');
      const flags = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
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
        ...modelArgs('codex', settings),
        '--json',
        '--output-last-message',
        output,
        '-',
      ];
      publish({
        kind: 'step',
        title:
          'Codex · ' +
          (settings.model || 'CLI default model') +
          ' · read-only session',
      });
      const { error, timedOut } = await runStructuredCli({
        bin,
        args: flags,
        cwd: scratch,
        timeout: 300_000,
        input: prompt,
        line: (line) => {
          try {
            const data = JSON.parse(line);
            // Never surface raw CLI diagnostics, which can include prompt contents.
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
              : 'Codex could not finish the request. Check CLI sign-in, model and usage limits.',
          502
        );
      const text = await readFile(output, 'utf8').catch(() => fail('Codex returned no final response.', 422));
      const answer = parsePreview(text, 'Codex');
      const detail = draftText(text);
      if (detail) publish({ kind: 'agent', title: 'Codex', provider: 'codex', detail });
      return answer;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
