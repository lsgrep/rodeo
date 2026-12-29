import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('a preview can keep the CLI home without writing trust settings or claiming a login error is resumable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-login-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(repo);
  const original = { ...process.env };
  const preview = { HOME: home, RODEO_DATA_DIR: join(root, 'preview'), RODEO_AUTO_TRUST: '0' };
  Object.assign(process.env, preview);
  t.after(() => {
    for (const key of Object.keys(preview)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
test -f "$HOME/local-profile" || exit 2
echo '{"type":"system","subtype":"init","session_id":"before-login"}'
echo '{"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"Sign-in required"}]}}'
echo '{"type":"result","is_error":true,"result":"Sign-in required"}'
exit 1
`, { mode: 0o755 });
  writeFileSync(join(home, 'local-profile'), '');
  const { pretrustLocalWorkspaces } = await import('../src/adapters/agentBootstrap.js');
  const { resolveCliBinary, runHeadlessAgentTurn } = await import('../src/adapters/cliRunner.js');
  assert.equal(resolveCliBinary('claude'), join(bin, 'claude'));
  assert.equal(pretrustLocalWorkspaces([repo]).trustedFoldersCount, 0);
  let terminal = '';
  const timers = t.mock.method(globalThis, 'setTimeout');
  const turn = await runHeadlessAgentTurn({
    provider: 'claude', cwd: repo, prompt: 'hi', slotKey: 'test',
    onAnsiStream: (_, text) => { terminal += text; },
  });
  const delays = timers.mock.calls.map(call => call.arguments[1]);
  assert.ok(delays.includes(20 * 60_000), 'stop silent agents after 20 minutes');
  assert.ok(delays.includes(24 * 60 * 60_000), 'allow active agents to run for a day');
  assert.equal(turn.exitCode, 1);
  assert.match(turn.text, /claude auth status/);
  assert.doesNotMatch(turn.text, /checkpoint|Continue Run/i);
  assert.doesNotMatch(terminal, /Turn completed|Ready for interactive TUI/);
  for (const file of ['.claude.json', '.codex/config.toml', '.gemini/antigravity-cli/settings.json']) {
    assert.equal(existsSync(join(home, file)), false, file);
  }
});
