import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clean, git, home, makeProject, open } from './partsWorld.js';

after(clean);
const child = fileURLToPath(new URL('./partsChild.ts', import.meta.url));

// Kills the process that called it when it saves the joined conference.
function deadlyGit() {
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\ncase "$*" in *commit-tree*"-m Conference"*) kill -9 $PPID ;; esac\nexec ${real} "$@"\n`
  );
  chmodSync(join(bin, 'git'), 0o755);
  return bin + ':' + process.env.PATH;
}

test('Rodeo is killed during a build, a check and a join, and only those three run again', async (t) => {
  const repo = makeProject('killed');
  // Everything that does not wait for the hanging turn is finished before each death.
  const deaths: [last: string, path?: string][] = [['check Talks'], ['work Badges'], ['the join', deadlyGit()]];
  for (const [last, PATH = process.env.PATH] of deaths) {
    const run = spawnSync(process.execPath, ['--import', 'tsx', child, 'killed', repo, last], {
      env: { ...process.env, PATH, PARTS_HOME: home },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(run.signal, 'SIGKILL', `It should have died in ${last}.\n${run.stderr}`);
  }

  const world = await open({ name: 'killed', repo });
  t.after(world.close);
  const done = await world.until('a finished conference', (now) => now.status === 'ready');
  const log = world.log();
  const started = log.flatMap((e) => (e.t === 'start' ? [e] : []));
  const cut = log.flatMap((e) => (e.t === 'lost' ? [e] : []));
  assert.deepEqual(
    cut.map((e) => [started.find((s) => s.turn === e.turn)?.kind, e.part, e.why]),
    [['check', 'talks', 'restart'], ['work', 'badges', 'restart'], ['join', 'whole', 'restart']]
  );

  const times = new Map<string, number>();
  for (const e of started) times.set(e.kind + ' ' + e.part, (times.get(e.kind + ' ' + e.part) ?? 0) + 1);
  const again = [...times].filter(([, n]) => n > 1).map(([what]) => what);
  assert.deepEqual(again.sort(), ['check talks', 'join whole', 'work badges']);
  assert.ok([...times.values()].every((n) => n <= 2));
  const finished = log.filter((e) => ['planned', 'reviewed', 'judged'].includes(e.t) || (e.t === 'made' && e.part !== 'whole'));
  assert.equal(done.used, finished.length, 'each finished turn counts once, and the ones cut off cost nothing');

  // Nothing is left behind, and the result is whole.
  const { dir } = world.parts.runner.goals.get(world.goal.id)!.site;
  assert.deepEqual(readdirSync(join(dir, 'work')), []);
  const { body } = await world.send({ action: 'accept' });
  assert.equal(git(repo, 'show', body.result!.branch + ':food/lunches'), '600');
});
