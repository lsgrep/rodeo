import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'rodeo-run-limits-'));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { isTargetProcessActive, runHeadlessAgentTurn } = await import('../src/adapters/cliRunner.js');

const minute = 60_000;
const script = join(home, 'says');
const bin = join(home, '.local/bin');
mkdirSync(bin, { recursive: true });
// Prints each line the test adds, like an agent that reports its steps, and ends with its result.
writeFileSync(
  join(bin, 'claude'),
  `#!${process.execPath}
const { readFileSync } = require('node:fs');
let shown = 0;
setInterval(() => {
  const lines = readFileSync(${JSON.stringify(script)}, 'utf8').split('\\n').filter(Boolean);
  for (; shown < lines.length; shown++) console.log(lines[shown]);
  if (lines.at(-1)?.includes('"result"')) process.exit(0);
}, 5);
`,
  { mode: 0o755 }
);

/** Starts a run on a clock the test moves. */
function start(t: TestContext, targetId: string) {
  writeFileSync(script, '');
  let steps = 0;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const turn = runHeadlessAgentTurn({
    ...{ provider: 'claude', prompt: 'Build it', cwd: home, targetId, autonomyMode: 'autonomous' },
    onTool: () => steps++,
  });
  const seen = async (done: () => boolean) => {
    for (const until = performance.now() + 5_000; !done() && performance.now() < until; )
      await new Promise((resolve) => setImmediate(resolve));
    assert.ok(done(), 'the run stopped');
  };
  return {
    turn,
    say: (event: object) => appendFileSync(script, JSON.stringify(event) + '\n'),
    async work() {
      const next = steps + 1;
      const command = 'step ' + next;
      this.say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
      await seen(() => steps >= next);
    },
    pass: (minutes: number) => t.mock.timers.tick(minutes * minute),
    running: () => isTargetProcessActive(targetId),
  };
}

test('a run that keeps working is not cut off after a few hours', async (t) => {
  const run = start(t, 'long');
  for (let i = 0; i < 30; i++) {
    await run.work();
    run.pass(19);
  }
  assert.ok(run.running(), 'still going after nine and a half hours');
  run.say({ type: 'result', subtype: 'success', result: 'Built.' });
  const { finalAnswer, interrupted, exitCode } = await run.turn;
  assert.deepEqual({ finalAnswer, interrupted, exitCode }, { finalAnswer: 'Built.', interrupted: false, exitCode: 0 });
});

test('a run that never ends stops after a day, and a silent one after 20 minutes', async (t) => {
  const endless = start(t, 'endless');
  for (let i = 0; i < 76; i++) {
    await endless.work();
    endless.pass(19);
  }
  assert.match((await endless.turn).text, /Run Interrupted \(ran for 24 hours\)/);
  t.mock.timers.reset();

  const silent = start(t, 'silent');
  await silent.work();
  silent.pass(19);
  assert.ok(silent.running());
  silent.pass(1);
  assert.match((await silent.turn).text, /Run Interrupted \(no output for 20 minutes\)/);
});
