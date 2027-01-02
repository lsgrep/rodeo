import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { clip, failureKey, headline, runCommand } from '../src/services/routineCommand.js';

test('only the exit code decides whether a command passed', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-command-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(await runCommand('echo "2 passed, 0 failed, no error"', dir), {
    ok: true,
    output: '2 passed, 0 failed, no error',
  });
  assert.deepEqual(await runCommand('echo all good; exit 3', dir), { ok: false, output: 'all good' });
  assert.deepEqual(await runCommand('pwd; echo problem >&2; false', dir), { ok: false, output: dir + '\nproblem' });
  assert.equal((await runCommand('kill -9 $$', dir)).ok, false);
  const missing = await runCommand('pwd', join(dir, 'gone'));
  assert.equal(missing.ok, false);
  assert.match(missing.output, /^Could not start in .*gone/);
  // A command that waits for input gets none, so it ends.
  assert.equal((await runCommand('cat', dir)).ok, true);
});

test('long output cannot fail a passing command', async () => {
  const { ok, output } = await runCommand('seq 1 600000; echo done', tmpdir());
  assert.equal(ok, true);
  assert.match(output, /^1\n2\n/);
  assert.match(output, /\n600000\ndone$/);
  assert.ok(output.length < 1_100_000);
});

test('a command that runs too long stops with everything it started', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-timeout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ok, output } = await runCommand('echo started; (sleep 1.2; touch survived) & sleep 30', dir, 400);
  assert.equal(ok, false);
  assert.match(output, /^started\nStopped after/);
  await delay(1200);
  assert.equal((await runCommand('ls', dir)).output, '');
});

test('the saved output keeps both ends', () => {
  assert.equal(clip('short'), 'short');
  const long = 'first\n' + 'x'.repeat(9000) + '\nlast';
  assert.ok(clip(long).length <= 4000);
  assert.match(clip(long), /^first\n/);
  assert.match(clip(long), /\nlast$/);
});

test('the headline is the line that says what happened', () => {
  const npm = '> shop@1.0.0 test\n> node --test\n\n';
  // The page has its own mark for the result.
  assert.equal(headline(npm + '✔ pays (1ms)\n✖ charges once (3ms)\nℹ fail 1', false), 'charges once (3ms)');
  assert.equal(headline(npm + '✔ pays (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0', true), 'pass 1');
  assert.equal(headline(npm + '\u001b[31msrc/cart.ts(3,5): error TS2322: Bad type\u001b[0m\nmore', false), 'src/cart.ts(3,5): error TS2322: Bad type');
  assert.equal(headline('# npm audit report\n\ntar-fs 2.0.0\nSeverity: high', false), '# npm audit report · tar-fs 2.0.0 · Severity: high');
  assert.equal(headline(npm + 'ok 1\nTests:       12 passed, 12 total\nTime: 2s', true), 'Tests: 12 passed, 12 total');
  assert.equal(headline('a1 Fix error page\nb2 Add receipts\nc3 Docs\nd4 More', true), 'a1 Fix error page · b2 Add receipts · c3 Docs');
  assert.equal(headline(npm, true), 'Passed');
  assert.equal(headline('', false), 'Failed without any output');
  assert.equal(headline('x'.repeat(500), true).length, 180);
});

test('the same failure has the same key, whatever the timings', () => {
  const first = failureKey('ran in 1.23s at 9f2c1ab\n✖ charges once (3ms)\n✔ pays (1ms)');
  assert.equal(failureKey('ran in 4.56s at 0b77e21\n✔ pays (8ms)\n✖ charges once (9ms)'), first);
  assert.notEqual(failureKey('ran in 1.23s\n✖ charges once (3ms)\n✖ refunds (1ms)'), first);
  assert.notEqual(failureKey('Severity: high'), failureKey('Severity: low'));
});
