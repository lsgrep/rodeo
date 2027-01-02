import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a missing VM never falls back to an installed host agent', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-sandbox-'));
  const original = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (original === undefined) delete process.env.HOME;
    else process.env.HOME = original;
    rmSync(home, { recursive: true, force: true });
  });
  const cwd = join(home, 'work');
  const bin = join(home, '.local/bin');
  mkdirSync(cwd);
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, 'codex');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
require('node:fs').writeFileSync('argv', JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({type:'turn.completed'}));
`,
    { mode: 0o755 }
  );
  const { resolveCliBinary, runHeadlessAgentTurn } = await import('../src/adapters/cliRunner.js');
  assert.equal(resolveCliBinary('codex'), executable);
  const params = { provider: 'codex' as const, cwd, isolatedPrototype: true, prompt: 'Test this prototype' };
  assert.equal((await runHeadlessAgentTurn({ ...params, cwd: join(home, 'missing') })).exitCode, 1);
  assert.equal((await runHeadlessAgentTurn({ ...params, nativeSessionId: 'old' })).exitCode, 1);
  const result = await runHeadlessAgentTurn(params);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.text, /Apple isolation|Docker|Git|git/);
  assert.equal(existsSync(join(cwd, 'argv')), false);
});
