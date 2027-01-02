import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'rodeo-codex-limit-'));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { codexDesigner } = await import('../src/services/designComparison.js');
const { runHeadlessAgentTurn } = await import('../src/adapters/cliRunner.js');

const settings = { model: '', effort: '' } as const;
const limit = 'Codex reached a usage limit. Check System → Overview for availability.';

function codexSays(message: string) {
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  const events = [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.started' }, { type: 'turn.failed', error: { message } }];
  const lines = events.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))});`).join('\n');
  writeFileSync(join(bin, 'codex'), `#!${process.execPath}\n${lines}\nprocess.exitCode = 1;\n`, { mode: 0o755 });
}

const answer = () => codexDesigner(settings)('Say hello', () => {}, { type: 'object' });
const turn = () =>
  runHeadlessAgentTurn({
    ...{ provider: 'codex', prompt: 'Say hello', cwd: home, targetId: 'codex-limit', settings },
    ...{ autonomyMode: 'autonomous' as const, isolatedPrototype: false },
  });

test('a Codex usage limit is named, and other failures are not taken for one', async () => {
  for (const message of [
    'You’ve hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing) or try again in 3 hours.',
    'exceeded retry limit, last status: 429 Too Many Requests',
  ]) {
    codexSays(message);
    await assert.rejects(answer(), { message: limit });
    const { failure, exitCode } = await turn();
    assert.equal(failure, limit);
    assert.notEqual(exitCode, 0);
  }
  codexSays('stream disconnected before completion');
  await assert.rejects(answer(), /could not finish the request/);
  assert.notEqual((await turn()).failure, limit);
});
