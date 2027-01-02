import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { GoalPartsView } from '@rodeo/protocol';
import { AgentLimit } from '../src/goals/parts/agents.js';
import type { SplitAnswer } from '../src/goals/parts/plan.js';
import { buildConference, clean, conferencePlan, eventually, git, makeProject, open } from './partsWorld.js';

after(clean);
const ready = (now: GoalPartsView) => now.status === 'ready';
const stateOf = (now: GoalPartsView, id: string) => now.parts.find((p) => p.id === id)!;

test('nothing is built before you approve the parts, and your notes shape the next split', async (t) => {
  const world = await open({
    name: 'approve',
    repo: makeProject('approve'),
    review: ({ n }) => (n === 1 ? { ok: false, findings: 'Nobody buys the coffee.' } : { ok: true, findings: 'Good.' }),
  });
  t.after(world.close);
  assert.equal((await world.send({ action: 'approve' })).status, 404);
  assert.equal((await world.send({ action: 'build', promise: 'A conference.', limit: 0 })).status, 400);
  await world.send({ action: 'build', promise: 'A conference for 600 people.', limit: 60 });
  assert.equal((await world.send({ action: 'build', promise: 'Another one.', limit: 60 })).status, 409);
  const first = await world.until('a plan to approve', (now) => now.status === 'plan');
  assert.equal(world.of('split').length, 2, 'the split that was turned down never reached the owner');
  assert.match(world.of('split')[1].prompt, /Nobody buys the coffee/);
  assert.notEqual(world.of('review')[0].agent, world.of('split')[0].agent);
  assert.equal(first.plan!.parts.length, 6);
  assert.deepEqual(first.plan!.rows[0], ['budget', 'venue']);
  assert.equal(first.parts.length, 0);

  await world.send({ action: 'replan', note: 'We need childcare too.' });
  await world.until('another plan', (now) => now.status === 'plan' && world.of('split').length === 3);
  assert.match(world.of('split')[2].prompt, /We need childcare too/);
  assert.equal(world.of('work').length, 0);
  await world.send({ action: 'approve' });
  await world.until('a finished conference', ready);
  assert.equal((await world.send({ action: 'approve' })).status, 409);
});

test('an agent can ask you something, and your answer reaches the next one', async (t) => {
  const world = await open({
    name: 'question',
    repo: makeProject('question'),
    build: (call, write) =>
      call.title === 'Venue' && call.n === 1
        ? 'I found two halls.\nRODEO_QUESTION: {"question":"Which hall?","options":["North","South"]}'
        : buildConference(call, write),
  });
  t.after(world.close);
  await world.start();
  const asked = await world.until('a question while the rest goes on', (now) => now.asks === 1 && stateOf(now, 'tickets').state === 'done');
  const { question, built } = stateOf(asked, 'venue');
  assert.deepEqual(question, { kind: 'agent', text: 'Which hall?', options: ['North', 'South'] });
  assert.equal(built, false, 'there is no venue to accept as it is');
  assert.equal(stateOf(asked, 'tickets').built, true);
  assert.deepEqual(world.parts.signals(), { 'goal-question': { state: 'review', label: 'Needs you' } });
  assert.equal((await world.send({ action: 'answer', part: 'venue' })).status, 400);
  await world.send({ action: 'answer', part: 'venue', note: 'South' });
  await world.until('a finished conference', ready);
  assert.match(world.of('work', 'Venue')[1].prompt, /Which hall\? → South/);
});

test('the page can follow each turn without loading the whole history', async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const world = await open({
    name: 'live',
    repo: makeProject('live'),
    connected: ['codex'],
    build: async (call, write) => {
      if (call.title === 'Venue') {
        call.progress('Measuring the hall');
        await held;
      }
      return buildConference(call, write);
    },
  });
  t.after(world.close);
  const live = async () => {
    const response = await world.app.inject({ url: '/api/goals/goal-live/parts/live' });
    return { status: response.statusCode, body: response.json() };
  };
  assert.equal((await live()).status, 404);
  await world.start();
  const now = await world.until('the venue being built', (view) => !!stateOf(view, 'venue').turn?.headline);
  assert.equal(now.whole.state, 'waiting', 'the whole comes after its parts');
  const { id } = stateOf(now, 'venue').turn!;
  assert.equal((await live()).body[id], 'Measuring the hall');
  assert.deepEqual(world.parts.signals(), { 'goal-live': { state: 'live', label: 'Building' } });
  release();
  const done = await world.until('a finished conference', ready);
  assert.ok(done.revision > now.revision);
  assert.equal(done.revision, world.log().length);
  assert.deepEqual((await live()).body, {});
  await world.send({ action: 'accept' });
  assert.deepEqual(world.parts.signals(), {}, 'nothing is left to do');
});

test('an agent at its usage limit rests while the others go on, and nobody pays for it', async (t) => {
  let limited = 0;
  const world = await open({
    name: 'limit',
    repo: makeProject('limit'),
    restMs: 400,
    build: (call, write) => {
      if (call.agent !== 'codex') return buildConference(call, write);
      limited++;
      throw new AgentLimit('Codex reached a usage limit.');
    },
  });
  t.after(world.close);
  await world.start();
  const resting = await world.until('Codex resting', (now) => now.resting.length > 0);
  assert.equal(resting.resting[0].agent, 'codex');
  const done = await world.until('a finished conference', ready);
  assert.ok(limited > 0 && !done.parts.some((p) => p.builtBy === 'codex'));
  assert.equal(done.used, world.calls.length - limited);
  assert.equal(world.log().filter((e) => e.t === 'ask' && e.question.kind === 'lost').length, 0);
});

test('when the turns run out you are asked once, with everything finished so far kept', async (t) => {
  const world = await open({ name: 'turns', repo: makeProject('turns'), limit: 9 });
  t.after(world.close);
  await world.start();
  const asked = await world.until('a question', (now) => now.asks > 0 && now.working === 0);
  const waiting = [asked.whole, ...asked.parts].filter((p) => p.question);
  assert.deepEqual(waiting.map((p) => p.question!.kind), ['limit']);
  assert.ok(asked.used <= 9);
  const finished = asked.parts.filter((p) => p.state === 'done').map((p) => p.title);
  assert.ok(finished.length > 0);
  assert.equal((await world.send({ action: 'answer', part: waiting[0].id })).status, 400);
  assert.equal((await world.send({ action: 'answer', part: waiting[0].id, turns: 1000 })).status, 400);
  await world.send({ action: 'answer', part: waiting[0].id, turns: 20 });
  const done = await world.until('a finished conference', ready);
  assert.equal(done.limit, 29);
  for (const title of finished) assert.equal(world.of('work', title).length, 1);
});

test('parts that never fit are divided again, and the ones that stay keep their results', async (t) => {
  const again: SplitAnswer = {
    ...conferencePlan,
    keep: ['budget', 'venue', 'tickets', 'talks', 'badges'],
    parts: [{ ...conferencePlan.parts.find((p) => p.id === 'food')!, needs: ['budget', 'venue', 'tickets'] }],
  };
  const world = await open({
    name: 'fit',
    repo: makeProject('fit'),
    split: ({ n }) => (n === 1 ? conferencePlan : again),
    // Food only gets it right once it can see how many tickets were sold.
    build: (call, write) => buildConference(call, write, call.prompt.includes('tickets · Tickets') ? 600 : 500),
    judge: ({ title, prompt }) =>
      title === 'Conference' && prompt.includes('exit 1; }: fail')
        ? { status: 'fail', evidence: '500 lunches, 600 tickets.', blame: [{ part: 'food', text: 'Lunches match tickets.' }] }
        : undefined,
  });
  t.after(world.close);
  await world.start();
  const done = await world.until('a finished conference', ready);
  assert.equal(world.of('split').length, 2);
  assert.match(world.of('split')[1].prompt, /Put together, they failed these checks:[^]*Lunches match the tickets sold/);
  assert.equal(world.of('work', 'Food').length, 3, 'twice in the first split and once in the second');
  for (const title of ['Budget', 'Venue', 'Tickets', 'Talks', 'Badges']) assert.equal(world.of('work', title).length, 1);
  const fit = done.whole.checks.find((check) => check.text === 'Lunches match the tickets sold.');
  assert.equal(fit?.source, 'joint', 'a check that found something stays for good');
  assert.equal(world.log().filter((e) => e.t === 'ask').length, 1, 'only the first set of parts was put to the owner');
});

test('an agent cannot overrule a command that failed', async (t) => {
  const world = await open({
    name: 'overrule',
    repo: makeProject('overrule'),
    build: (call, write) => buildConference(call, write, 500),
    judge: () => ({ status: 'pass', evidence: 'Looks fine to me.' }),
  });
  t.after(world.close);
  await world.start();
  await world.until('a second split', () => world.of('split').length === 2);
  const judged = world.log().flatMap((e) => (e.t === 'judged' && e.part === 'whole' ? [e] : []));
  assert.ok(judged.length > 0 && judged.every((e) => !e.pass));
  assert.match(judged[0].verdicts.find((verdict) => verdict.by === 'rodeo')!.evidence, /500\n600/);
});

test('a failed check goes back with its evidence, to somebody else first', async (t) => {
  const world = await open({
    name: 'retry',
    repo: makeProject('retry'),
    build: (call, write) => {
      if (call.title !== 'Talks' || call.n > 1) return buildConference(call, write);
      write('README.md', 'Not yours to change');
      return 'All talks are planned.';
    },
  });
  t.after(world.close);
  await world.start();
  const done = await world.until('a finished conference', ready);
  const [first, second] = world.of('work', 'Talks');
  assert.notEqual(second.agent, first.agent);
  assert.match(second.prompt, /It failed because:\n- The talks are written down\.\n  Exit code 1/);
  const talks = stateOf(done, 'talks');
  assert.equal(world.of('check', 'Talks').length, 1, 'no agent is needed to see a command fail');
  assert.equal(talks.turnsUsed, 3);
  assert.ok(talks.history.some((entry) => entry.detail?.includes('belong to other parts: README.md')));
  const { body } = await world.send({ action: 'accept' });
  assert.equal(git(makeProjectPath(world), 'show', body.result!.branch + ':README.md'), 'Conference');
});
const makeProjectPath = (world: Awaited<ReturnType<typeof open>>) => world.parts.runner.goals.get(world.goal.id)!.site.repo!;

test('a paused goal starts nothing new and goes on when you resume it', async (t) => {
  const world = await open({ name: 'paused', repo: makeProject('paused') });
  t.after(world.close);
  await world.send({ action: 'build', promise: 'A conference.', limit: 60 });
  await world.until('a plan to approve', (now) => now.status === 'plan');
  world.goal.status = 'paused';
  await world.send({ action: 'approve' });
  world.parts.runner.tick();
  assert.ok(!world.log().some((e) => e.t === 'start' && e.kind === 'work'));
  assert.deepEqual(world.parts.signals(), { 'goal-paused': { state: 'waiting', label: 'Paused' } });
  world.goal.status = 'achieved';
  assert.deepEqual(world.parts.signals(), {}, 'an achieved goal asks for nothing');
  world.goal.status = 'active';
  world.parts.runner.tick();
  await world.until('a finished conference', ready);
});

test('Rodeo can restart as soon as the running turns end, because nothing new starts', async (t) => {
  let free!: () => void;
  const gate = new Promise<void>((resolve) => (free = resolve));
  const world = await open({
    name: 'drain',
    repo: makeProject('drain'),
    build: async (call, write) => {
      await gate;
      return buildConference(call, write);
    },
  });
  t.after(world.close);
  await world.start();
  await world.until('two builds', () => world.of('work').length === 2);
  assert.equal(world.parts.busy(), true);
  free();
  await world.until('both builds saved', (now) => now.working === 0);
  assert.equal(world.parts.busy(), false);
  await delay(100);
  assert.equal(world.of('check').length, 0, 'nothing new started while Rodeo wants to restart');
});

test('removing the parts ends their turns and deletes their files, even what is written afterwards', async (t) => {
  let late = 0;
  const world = await open({
    name: 'remove',
    repo: makeProject('remove'),
    build: async ({ signal, title }, write) => {
      await new Promise((stopped) => signal.addEventListener('abort', stopped));
      await delay(300);
      write(title.toLowerCase() + '/late', 'Written after the parts were gone.');
      late++;
    },
  });
  t.after(world.close);
  await world.start();
  await world.until('two builds', () => world.of('work').length === 2);
  const { dir } = world.parts.runner.goals.get(world.goal.id)!.site;
  assert.ok(world.parts.building(world.goal.id) && existsSync(dir));
  await world.send({ action: 'remove' });
  assert.ok(world.of('work').every((call) => call.signal.aborted));
  assert.equal(world.parts.building(world.goal.id), false);
  await eventually('both agents write once more', () => late === 2);
  await eventually('the folder is gone', () => !existsSync(dir), 3);
  await delay(100);
  assert.ok(!existsSync(dir), 'and stays gone');
  assert.equal((await world.send({ action: 'stop' })).status, 404);
  assert.deepEqual(world.log(), []);
});
