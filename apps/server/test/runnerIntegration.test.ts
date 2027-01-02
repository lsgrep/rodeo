import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type RequestOptions } from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { codexDesigner } from '../src/services/designComparison.js';
import { executeVmBatch } from '../src/services/problemEvaluation.js';
import { supervise } from '../src/services/problemSupervisor.js';

test(
  'a Goal investigation and locked Problem checks use separate disposable projects',
  {
    skip: process.env.RODEO_TEST_RUNNER !== '1',
    timeout: 60000,
  },
  async (t) => {
    const repo = mkdtempSync(join(tmpdir(), 'rodeo-runner-'));
    const previous = { ...process.env };
    Object.assign(process.env, { CODEX_HOME: repo, OPENAI_API_KEY: 'host-only', RODEO_DATA_DIR: repo });
    t.after(() => {
      for (const key of ['CODEX_HOME', 'OPENAI_API_KEY', 'RODEO_DATA_DIR']) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      rmSync(repo, { recursive: true, force: true });
    });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo });
    git('init', '-q');
    writeFileSync(join(repo, 'marker'), 'fixture-reading', { mode: 0o600 });
    writeFileSync(join(repo, '.env'), 'SECRET=private');
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        version: '1.0.0',
        scripts: {
          postinstall: 'mkdir -p node_modules && touch node_modules/installed',
          test: [
            'test -f node_modules/installed',
            'test ! -e /tmp/agent-only',
            'test ! -e .env',
            'test ! -e /run/model',
            'test ! -e /run/session',
            'test ! -e /account',
            'test ! -e /var/run/docker.sock',
            'test -z "$OPENAI_API_KEY"',
            'cat marker',
          ].join(' && '),
          'test:fail': 'echo PASSWORD=private && echo failed && exit 7',
        },
      })
    );
    writeFileSync(
      join(repo, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': { name: 'fixture', version: '1.0.0', hasInstallScript: true } },
      })
    );
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'fixture');

    // Use the real CLI, proxy, shell tool and result channel. Only the upstream
    // model is scripted, so the fixture needs neither credentials nor quota.
    let sawReading = false;
    let calls = 0;
    const answer = {
      outcome: 'answer',
      conclusion: 'Read marker',
      remaining: '',
      sources: [],
      observations: [{ reference: 'marker', observed: 'fixture-reading' }],
    };
    const model = createServer(async (req, res) => {
      let input = '';
      for await (const chunk of req) input += chunk;
      calls++;
      sawReading ||= input.includes('fixture-reading');
      const item =
        calls === 1
          ? {
              type: 'function_call',
              name: 'exec_command',
              call_id: 'read',
              arguments: JSON.stringify({
                cmd: 'test -S /run/model && test ! -e /var/run/docker.sock && touch /tmp/agent-only && cat marker',
              }),
            }
          : {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: JSON.stringify(answer) }],
            };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { id: 'fixture' } },
        { type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id: 'fixture', status: 'completed' } },
      ])
        res.write('data: ' + JSON.stringify(event) + '\n\n');
      res.end();
    });
    await once(model.listen(0, '127.0.0.1'), 'listening');
    const addr = model.address();
    assert.ok(addr && typeof addr !== 'string');
    const mock = t.mock.method(
      https,
      'request',
      (_url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void) =>
        request({ ...options, host: '127.0.0.1', port: addr.port }, callback)
    );
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
      model.close();
    });
    const answerSchema = z.object({
      outcome: z.string(),
      conclusion: z.string(),
      remaining: z.string(),
      sources: z.array(z.string()),
      observations: z.array(z.object({ reference: z.string(), observed: z.string() })),
    });
    const complete = codexDesigner({ model: 'gpt-5', effort: '' }, undefined, repo);
    assert.deepEqual(
      await supervise(complete, answerSchema, 'Read marker', () => {}, 'probe', 'Codex', AbortSignal.timeout(40000)),
      answer
    );
    assert.ok(sawReading);
    const results = await executeVmBatch(
      repo,
      [
        { command: 'npm run test', bin: 'npm', args: ['run', 'test'] },
        { command: 'npm run test:fail', bin: 'npm', args: ['run', 'test:fail'] },
      ],
      () => assert.fail('unexpected workspace mutation'),
      undefined,
      true
    );
    const passCheck = results.get('npm run test')!.check;
    const failCheck = results.get('npm run test:fail')!.check;
    assert.deepEqual(
      [
        [passCheck.status, passCheck.exitCode],
        [failCheck.status, failCheck.exitCode],
      ],
      [
        ['pass', 0],
        ['fail', 7],
      ]
    );
    assert.match(passCheck.output, /fixture-reading/);
    assert.match(failCheck.output, /failed/);
    assert.doesNotMatch(failCheck.output, /private/);
    assert.ok(!existsSync(join(repo, 'node_modules')));
  }
);
