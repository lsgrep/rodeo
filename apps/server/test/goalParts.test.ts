import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildConference, clean, eventually, git, makeProject, open, type Opened } from './partsWorld.js';

// The acceptance tests of RIP-0020 step 1, through the real routes and real Git.
after(clean);

const stateOf = (now: Awaited<ReturnType<Opened['view']>>, id: string) => now.parts.find((p) => p.id === id)!;

test('two parts that are right alone and disagree are caught where they join, and the check stays', async (t) => {
  const repo = makeProject('disagree');
  const seen: Record<string, string[]> = {};
  const redone: ReturnType<typeof stateOf>[] = [];
  const world: Opened = await open({
    name: 'disagree',
    repo,
    build: async (call, write) => {
      const all = ['budget', 'venue', 'tickets', 'talks', 'food', 'badges'];
      seen[call.title + call.n] = all.filter((id) => existsSync(join(call.dir, id, 'result')));
      if (call.title === 'Food' && call.n === 2)
        assert.equal(readFileSync(join(call.dir, 'food/lunches'), 'utf8'), '500\n', 'it continues from the last try');
      if (call.title === 'Food') redone.push(stateOf(await world.view(), 'food'));
      return buildConference(call, write, call.n === 1 ? 500 : 600);
    },
    judge: ({ title, n }) =>
      title === 'Conference' && n === 1
        ? {
            status: 'fail',
            evidence: 'food/lunches says 500 and tickets/sold says 600.',
            blame: [{ part: 'food', text: 'Food plans exactly as many lunches as tickets/sold says.' }],
          }
        : undefined,
  });
  t.after(world.close);
  await world.start();
  const done = await world.until('a finished conference', (now) => now.status === 'ready');

  assert.equal(done.done, 6);
  // Each agent sees what its part rests on, all the way down, and no other part.
  assert.deepEqual(seen.Budget1, []);
  assert.deepEqual(seen.Badges1, ['budget', 'venue', 'tickets', 'talks']);
  assert.deepEqual(seen.Food2, ['budget', 'venue', 'food']);
  assert.equal(world.of('work', 'Food').length, 2, 'Food was rebuilt once');
  for (const title of ['Budget', 'Venue', 'Tickets', 'Talks', 'Badges'])
    assert.equal(world.of('work', title).length, 1, title + ' was not touched');
  const food = stateOf(done, 'food');
  const joint = food.checks.find((check) => check.source === 'joint');
  assert.equal(joint?.text, 'Food plans exactly as many lunches as tickets/sold says.');
  assert.equal(food.verdicts.find((verdict) => verdict.check === joint!.id)?.status, 'pass');
  assert.match(world.of('work', 'Food')[1].prompt, /Food plans exactly as many lunches/);
  assert.ok(food.history.some((entry) => entry.text === 'It did not fit the parts around it.'));
  assert.deepEqual(redone.map((part) => [part.state, part.misfit]), [['working', undefined], ['working', true]]);
  assert.equal(food.misfit, undefined, 'it fits now');

  // Nothing reaches the project before the owner accepts.
  assert.equal(git(repo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1);
  const { body } = await world.send({ action: 'accept' });
  assert.equal(body.status, 'accepted');
  const branch = body.result!.branch!;
  assert.match(branch, /^rodeo\/goal\/conference-/);
  assert.equal(git(repo, 'show', branch + ':food/lunches'), '600');
  const commits = git(repo, 'log', '--format=%s', 'main..' + branch).split('\n');
  assert.deepEqual([...commits].sort(), ['Badges', 'Budget', 'Food', 'Talks', 'Tickets', 'Venue']);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'branch', '--show-current'), 'main');
});

test('a changed promise is checked only where something rests on it', async (t) => {
  const repo = makeProject('changed');
  const world = await open({ name: 'changed', repo });
  t.after(world.close);
  await world.start();
  await world.until('a finished conference', (now) => now.status === 'ready');
  const before = world.calls.length;
  const { body } = await world.send({ action: 'change', part: 'tickets', promise: 'Tickets are sold in two waves.' });
  assert.deepEqual(stateOf(body, 'tickets').affects, ['badges']);
  assert.equal((await world.send({ action: 'accept' })).status, 409, 'the finished conference is out of date');
  assert.equal(git(repo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
  await world.until('a conference with the new promise', (now) => now.status === 'ready');

  const since = world.calls.slice(before).map(({ kind, title }) => kind + ' ' + title);
  assert.deepEqual(since, ['work Tickets', 'check Tickets', 'check Badges', 'check Conference']);
});

test('Stop ends every running turn, and nothing new starts until you continue', async (t) => {
  let hang = true;
  const world = await open({
    name: 'stop',
    repo: makeProject('stop'),
    build: async (call, write) => {
      if (hang) await new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason)));
      return buildConference(call, write);
    },
  });
  t.after(world.close);
  await world.start();
  await world.until('both first parts being built', () => world.of('work').length === 2);
  const running = world.of('work');
  const { body } = await world.send({ action: 'stop' });
  assert.equal(body.status, 'stopped');
  assert.equal(body.working, 0);
  assert.ok(running.length === 2 && running.every((call) => call.signal.aborted));
  const count = world.calls.length;
  await delay(150);
  world.parts.runner.tick();
  assert.equal(world.calls.length, count);

  // Stopped again while the files are still being prepared: no agent hears of it.
  await world.send({ action: 'continue' });
  assert.equal((await world.send({ action: 'stop' })).body.working, 0);
  await delay(300);
  assert.equal(world.calls.length, count);

  hang = false;
  await world.send({ action: 'continue' });
  const done = await world.until('a finished conference', (now) => now.status === 'ready');
  assert.equal(done.used, world.log().filter((e) => e.t === 'start' && e.kind !== 'join').length);
});

test('no part is finished without a pass from an agent that did not build it, or from Rodeo', async (t) => {
  const world = await open({ name: 'independent', repo: makeProject('independent') });
  t.after(world.close);
  await world.start();
  const done = await world.until('a finished conference', (now) => now.status === 'ready');
  const log = world.log();
  const agentOf = (turn: string) => log.flatMap((e) => (e.t === 'start' && e.turn === turn ? [e.agent] : []))[0];
  const makers = new Map<string, string | undefined>();
  const passed = new Set<string>();
  for (const e of log) {
    if (e.t === 'made') makers.set(e.part, agentOf(e.turn));
    if (e.t !== 'judged' || !e.pass) continue;
    passed.add(e.part);
    assert.notEqual(agentOf(e.turn), makers.get(e.part), e.part + ' was judged by its own maker');
    assert.ok(e.verdicts.length > 0 && e.verdicts.every((verdict) => verdict.status === 'pass'));
    for (const verdict of e.verdicts) assert.ok([agentOf(e.turn), 'rodeo'].includes(verdict.by));
  }
  assert.equal(passed.size, 7, 'six parts and the whole');
  assert.ok(done.parts.every((p) => !p.sameVendor));
});

test('a part nobody can verify is never finished. The owner is asked', async (t) => {
  const world = await open({
    name: 'unsure',
    repo: makeProject('unsure'),
    judge: ({ title }) => (title === 'Venue' ? { status: 'unknown', evidence: 'The hall has no phone number.' } : undefined),
  });
  t.after(world.close);
  await world.start();
  const asked = await world.until('a question', (now) => now.asks === 1 && now.working === 0);
  const venue = stateOf(asked, 'venue');
  assert.equal(venue.state, 'owner');
  assert.equal(venue.question?.kind, 'unsure');
  assert.match(venue.question!.detail!, /no phone number/);
  assert.deepEqual(asked.parts.filter((p) => p.state === 'done').map((p) => p.id), ['budget', 'tickets']);
  await world.send({ action: 'answer', part: 'venue', pass: true, note: 'I called them.' });
  const done = await world.until('a finished conference', (now) => now.status === 'ready');
  assert.equal(stateOf(done, 'venue').verdicts.find((v) => v.by === 'owner')?.evidence, 'I called them.');
});

test('a goal without a project ends in a folder, and nothing done later deletes it', async (t) => {
  const world = await open({ name: 'folder' });
  t.after(world.close);
  await world.start();
  const done = await world.until('a finished conference', (now) => now.status === 'ready');
  assert.equal(done.delivers, 'folder');
  const { folder } = (await world.send({ action: 'accept' })).body.result!;
  assert.ok(existsSync(folder + '/food/lunches'));
  // Building goes on after accepting, and then the owner gives up on it.
  await world.send({ action: 'change', part: 'food', check: 'There is something for vegans.' });
  assert.equal((await world.view()).result, undefined);
  await world.send({ action: 'remove' });
  assert.ok(existsSync(folder + '/food/lunches'), 'removing the parts keeps what you accepted');
  await eventually('the working copy is gone', () => readdirSync(dirname(folder!)).length === 1);
  assert.deepEqual(readdirSync(dirname(folder!)), [basename(folder!)]);
});
