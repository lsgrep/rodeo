import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test(
  'project sessions and structured planning keep reusable provider keys outside project containers',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'rodeo-project-'));
    const previous = { ...process.env };
    Object.assign(process.env, {
      CODEX_HOME: home,
      OPENAI_API_KEY: 'host-only-test-token',
      ANTHROPIC_API_KEY: 'host-only-test-token',
      RODEO_VM_GEMINI_API_KEY: 'dedicated-test-key',
    });
    process.env.HOME = home;
    t.after(() => {
      for (const key of [
        'HOME',
        'CODEX_HOME',
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'RODEO_VM_GEMINI_API_KEY',
      ]) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      rmSync(home, { recursive: true, force: true });
    });
    const repo = join(home, 'project with spaces');
    const bin = join(home, '.local/share/rodeo/apple-container/bin');
    mkdirSync(repo);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(repo, 'marker'), 'Friday');
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'add', 'marker']);
    const { runAgentSession } = await import('../src/services/investigationSession.js');
    const { codexDesigner } = await import('../src/services/designComparison.js');
    const { claudeSupervisor } = await import('../src/services/problemSupervisor.js');
    const { agyDesigner } = await import('../src/services/agyDesigner.js');
    const settings = { model: '', effort: '' } as const;
    writeFileSync(
      join(bin, 'container'),
      `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const command = process.argv.slice(2);
if (command[0] === 'image' || command[0] === 'delete') process.exit(0);
assert.equal(command[0], 'run');
assert.equal(command[command.indexOf('--network') + 1], 'none');
assert.equal(command[command.indexOf('--cap-drop') + 1], 'ALL');
assert(!process.env.OPENAI_API_KEY);
const mount = suffix => command.find(c => c.endsWith(suffix)).split(':')[0];
const input = mount(':/input:ro');
const task = fs.readFileSync(input + '/task.json','utf8');
assert(!task.includes('host-only-test-token'));
assert(!task.includes('dedicated-test-key'));
const {args, bin: provider} = JSON.parse(task);
assert(!command.join(' ').includes(${JSON.stringify(repo)}));
assert(!fs.existsSync(input + '/project/.git'));
process.stdin.once('data', () => {
  process.stdin.pause();
  fs.writeFileSync(process.env.HOME + '/argv', JSON.stringify(args));
  // More than the old execFile transcript limits, emitted before the answer.
  if (args.includes('--output-last-message') || args.includes('--mcp-config') || args.includes('--json-schema') && provider === 'agy') {
    const event = JSON.stringify({ type: 'tool_result', payload: 'x'.repeat(65536) });
    for (let i = 0; i < 200; i++) console.log(event);
  }
  const value = { conclusion: fs.readFileSync(input + '/project/marker', 'utf8') };
  const response = JSON.stringify(value);
  if (provider === 'codex') {
    assert.equal(args[args.indexOf('--output-last-message')+1],'/tmp/reply.json');
    const socket = require('node:net').connect(mount(':/run/result'));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(Buffer.byteLength(response));
    socket.once('data', ack => {
      assert.deepEqual(ack, Buffer.from([1]));
      socket.end();
      console.log(JSON.stringify({ type: 'turn.completed' }));
    });
    socket.write(header);
    socket.write(response);
  } else if (provider === 'claude') {
    console.log(JSON.stringify({type: 'result', subtype: 'success', structured_output: value, result: response}));
  } else {
    console.log(JSON.stringify({event: 'result', result: {status: 'SUCCESS', response}}));
  }
});
`,
      { mode: 0o755 }
    );
    for (const provider of ['codex', 'claude', 'agy'] as const) {
      const complete = {
        codex: codexDesigner(settings, undefined, repo),
        claude: claudeSupervisor(settings, repo),
        agy: agyDesigner(settings, undefined, repo),
      }[provider];
      for (const session of [true, false]) {
        const prompt = 'Check the marker';
        const publish = () => {};
        const run = async () => session
          ? await runAgentSession({
              repo,
              settings,
              provider,
              prompt,
              publish,
              signal: AbortSignal.timeout(5000),
              read: async () => 'unused',
            })
          : await complete(prompt, publish, { type: 'object' });
        if (provider === 'agy') {
          await assert.rejects(run, /Connect Antigravity/);
          continue;
        }
        const result = await run();
        assert.deepEqual(result, { conclusion: 'Friday' });
        const args = JSON.parse(readFileSync(join(home, 'argv'), 'utf8')) as string[];
        assert.ok(
          args.includes(
            provider === 'codex'
              ? '--dangerously-bypass-approvals-and-sandbox'
              : '--dangerously-skip-permissions'
          )
        );
        assert.ok(
          !args.some((arg) =>
            [
              '--ignore-user-config',
              '--disable',
              '--sandbox',
              '--tools',
              '--restricted',
              '--strict-mcp-config',
              '--settings',
            ].includes(arg)
          )
        );
        if (provider === 'codex') {
          assert.ok(args.includes('web_search="live"'));
          assert.equal(
            args.some((arg) => arg.startsWith('mcp_servers.rodeo.url=')),
            session
          );
        }
        if (provider === 'claude') assert.equal(args.includes('--mcp-config'), session);
      }
    }
  }
);
