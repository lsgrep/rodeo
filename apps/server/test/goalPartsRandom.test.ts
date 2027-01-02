import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PartPlan, PartVerdict } from '@rodeo/protocol';
import { apply, replay, stamp } from '../src/goals/parts/apply.js';
import type { Build, NewEvent, Part, PartEvent, PartRules } from '../src/goals/parts/record.js';
import { afford, due, free, partOf, ready, settled, total } from '../src/goals/parts/rules.js';

// Random agents, splits, answers, stops and restarts. Every rule is checked
// after every event, against a second description of it written on its own.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const counts = { goals: 0, events: 0, restarts: 0, stops: 0, finished: 0, asked: 0, late: 0, changed: 0, misfits: 0 };
const plain = (build: Build) => JSON.stringify([build.stopped, build.accepted, [...build.parts.entries()]]);

class World {
  log: PartEvent[] = [];
  build: Build = replay([]);
  open = new Map<string, { part: string; kind: string }>();
  passed = new Set<string>();
  given = new Map<string, string>();
  blamed = new Map<string, number>();
  shown = new Set<string>();
  failed = new Set<string>();
  costs = new Map<string, number>();
  used = 0;
  n = 0;
  readonly rand: () => number;
  readonly rules: PartRules;
  readonly easy: boolean;
  readonly pass: number;

  constructor(readonly seed: number) {
    this.rand = random(seed);
    const r = this.rand;
    this.rules = { tries: 1 + Math.floor(r() * 3), depth: 1 + Math.floor(r() * 3), keep: 0.25 };
    this.easy = seed % 4 === 0;
    this.pass = this.easy ? 0.97 : 0.3 + r() * 0.65;
    const limit = this.easy ? 4000 : 15 + Math.floor(r() * 400);
    this.add({ t: 'goal', id: 'goal', title: 'Goal', promise: 'All of it', limit });
  }

  fail(why: string): never {
    const tail = this.log.slice(-8).map((e) => JSON.stringify({ ...e, at: undefined }));
    throw Error(`seed ${this.seed}: ${why}\n${tail.join('\n')}`);
  }

  inputs = (part: Part) => [...part.needs, ...part.children];
  standing = (part: Part) =>
    JSON.stringify(this.inputs(part).map((id) => [id, partOf(this.build, id).output?.id]));
  claimed = (part: Part, from: Record<string, string>) =>
    JSON.stringify(this.inputs(part).map((id) => [id, from[id]]));
  // Finished all the way down, worked out without the engine's own helpers.
  sound = (id: string): boolean => {
    const part = partOf(this.build, id);
    const { output } = part;
    return (
      part.state === 'done' &&
      !!output &&
      output.contract === part.contract &&
      this.inputs(part).every(
        (input) => output.from[input] === partOf(this.build, input).output?.id && this.sound(input)
      )
    );
  };
  above = (part: Part): Part[] =>
    part.parent === undefined ? [part] : [part, ...this.above(partOf(this.build, part.parent))];

  beforeStart(e: Extract<NewEvent, { t: 'start' }>) {
    const part = partOf(this.build, e.part);
    this.given.set(e.turn, this.standing(part));
    if (part.turn) this.fail('two turns on one part');
    if (this.build.stopped) this.fail('started after a stop');
    for (const up of this.above(part)) {
      if (!up.needs.every(this.sound)) this.fail('started before its inputs were done');
      if (up !== part && up.state === 'owner') this.fail('started inside a part that waits for the owner');
    }
    if (['check', 'join'].includes(e.kind) && !part.children.every(this.sound))
      this.fail('joined or checked before everything inside was done');
    const { draft } = part;
    const untouched =
      draft?.contract === part.contract &&
      part.children.every((id) => draft?.from[id] === partOf(this.build, id).output?.id);
    if ((e.kind === 'work' || e.kind === 'join') && untouched) this.fail('threw away an unchecked try');
  }

  add(event: NewEvent): boolean {
    if (event.t === 'start') this.beforeStart(event);
    const stamped = stamp(event, 'then');
    const target = 'part' in event ? this.build.parts.get(event.part) : undefined;
    const output = target?.draft?.id ?? target?.output?.id;
    const contracts = new Map([...this.build.parts.values()].map((p) => [p.id, p.contract]));
    this.log.push(stamped);
    const took = apply(this.build, stamped);
    counts.events++;
    if (took) this.count(event);
    if (took) this.afterResult(event, output, contracts);
    this.everywhere();
    return took;
  }

  // The bill, added up from the turns themselves.
  count(event: NewEvent) {
    if (event.t === 'start') {
      this.costs.set(event.turn, event.cost);
      this.used += event.cost;
    }
    if (event.t === 'judged' || event.t === 'lost')
      this.used -= Math.min(event.refund ?? 0, this.costs.get(event.turn)!);
  }

  afterResult(event: NewEvent, output: string | undefined, contracts: Map<string, number>) {
    if (event.t === 'made') {
      const { draft } = partOf(this.build, event.part);
      if (this.claimed(partOf(this.build, event.part), draft!.from) !== this.given.get(event.turn))
        this.fail('says it was built on something it never saw');
    }
    if (event.t === 'answer' && event.pass) {
      const part = partOf(this.build, event.part);
      if (part.output) this.passed.add(part.output.id);
      if (part.output) this.failed.delete(part.output.id);
      this.blamed.delete(part.id);
    }
    if (event.t !== 'judged') return;
    if (event.pass) {
      const part = partOf(this.build, event.part);
      if (this.claimed(part, part.output!.from) !== this.given.get(event.turn))
        this.fail('says it was checked against something its checker never saw');
      if (this.failed.has(output!)) this.fail('a try that failed passed without a change');
      this.passed.add(output!);
      const was = this.blamed.get(part.id);
      if (was !== undefined && part.contract <= was) this.fail('a part that did not fit came back without a new check');
      this.blamed.delete(part.id);
    } else {
      if (!event.unsure) this.failed.add(output!);
      const { replan } = partOf(this.build, event.part);
      for (const { part } of replan ? [] : (event.blame ?? [])) this.blamed.set(part, contracts.get(part)!);
    }
  }

  everywhere() {
    const { build } = this;
    const turns = new Set<string>();
    for (const part of build.parts.values()) {
      const { turn, id } = part;
      if (turn && turns.has(turn.id)) this.fail('one turn on two parts');
      if (turn) turns.add(turn.id);
      if (turn && build.stopped) this.fail('a turn is running after a stop');
      if (turn && ['check', 'join'].includes(turn.kind) && !part.children.every(this.sound))
        this.fail('still checking on top of unfinished work');
      if (total(build, part) > part.limit) this.fail(`${id} spent ${total(build, part)} of ${part.limit}`);
      if (free(build, part) < 0) this.fail('children were promised more than the parent has');
      if (part.state === 'done' && !this.passed.has(part.output!.id)) this.fail(id + ' is done without passing');
      if (part.children.length && id === 'goal' && !this.shown.has(id)) this.fail('parts nobody approved');
      for (const child of part.children)
        if (partOf(build, child).parent !== id) this.fail('a part inside two others');
      if (part.state === 'owner' && !part.question) this.fail('waits for the owner without a question');
    }
    if (settled(build, 'goal') !== this.sound('goal')) this.fail('settled disagrees');
    if (total(build, partOf(build, 'goal')) !== this.used) this.fail('lost count of the turns');
  }

  plans(part: Part): PartPlan[] {
    const r = this.rand;
    const kept = part.children.filter(() => r() < 0.6).map((id) => partOf(this.build, id));
    const size = Math.max(2, kept.length) + Math.floor(r() * 4);
    const ids = [...kept.map((k) => k.id), ...Array.from({ length: size - kept.length }, () => `${part.id}.${this.n++}`)];
    return ids.map((id, index) => {
      const old = kept.find((k) => k.id === id);
      const untouched = old && r() < 0.7;
      return {
        id,
        title: id,
        promise: untouched ? old.promise : 'Deliver ' + this.n++,
        needs: ids.slice(0, index).filter(() => r() < 0.3),
        paths: [id],
        checks: untouched ? old.checks.filter((c) => !c.source) : [{ id: 'c' + this.n++, text: 'It works' }],
      };
    });
  }

  finish(turn: string) {
    const r = this.rand;
    const { part: id, kind } = this.open.get(turn)!;
    this.open.delete(turn);
    const part = this.build.parts.get(id);
    if (part?.turn?.id !== turn) return this.late(id, turn); // Cancelled when something above or below changed.
    const base = { part: id, turn };
    if (r() < 0.05) return this.add({ t: 'lost', ...base, why: 'agent', refund: r() < 0.5 ? 1 : 0 });
    if (kind !== 'check' && kind !== 'review' && r() < 0.02)
      return this.add({ t: 'ask', ...base, question: { kind: 'agent', text: 'Which one?' } });
    if (kind === 'split')
      return this.add({ t: 'planned', ...base, parts: this.plans(part), fits: this.fits(), summary: '' });
    if (kind === 'review') return this.add({ t: 'reviewed', ...base, pass: r() < this.pass, findings: 'Too vague' });
    if (kind === 'work' || kind === 'join')
      return this.add({ t: 'made', ...base, output: 'o' + turn, commit: 'k' + turn, report: '' });
    this.judge(part, base);
  }

  fits = () => [{ id: 'f' + this.n++, text: 'They agree' }];

  judge(part: Part, base: { part: string; turn: string }) {
    const r = this.rand;
    const pass = r() < this.pass;
    const unsure = !pass && r() < 0.2;
    const verdicts: PartVerdict[] = part.checks.map(({ id: check }) => ({
      check,
      status: pass ? 'pass' : unsure ? 'unknown' : 'fail',
      evidence: '500 and 600',
      by: 'codex',
    }));
    const blame =
      !pass && !unsure && part.children.length && r() < 0.9
        ? [{ part: part.children[Math.floor(r() * part.children.length)], text: 'Match the other one' }]
        : undefined;
    if (blame) counts.misfits++;
    this.add({ t: 'judged', ...base, pass, unsure: unsure || undefined, verdicts, blame, refund: r() < 0.1 ? 1 : 0 });
  }

  // Nobody waits for this result any more, so it has to change nothing.
  late(part: string, turn: string) {
    counts.late++;
    const before = plain(this.build);
    const took = this.add({ t: 'made', part, turn, output: 'late', commit: 'late', report: '' });
    if (took || plain(this.build) !== before) this.fail('a late result was accepted');
    this.log.pop();
  }

  // Memory is gone and only the log is left. Every turn that was open is lost.
  restart() {
    counts.restarts++;
    this.build = replay(this.log);
    const lost = [...this.build.parts.values()].flatMap((p) => (p.turn ? [{ part: p.id, turn: p.turn.id }] : []));
    for (const { part, turn } of lost) this.add({ t: 'lost', part, turn, why: 'restart' });
    for (const { part, turn } of lost) if (this.rand() < 0.5) this.late(part, turn);
    this.open.clear();
  }

  // What Rodeo does by itself, and what the owner answers.
  settleQuestions() {
    for (let next = due(this.build, this.rules); next; next = due(this.build, this.rules)) {
      if ('split' in next) this.add({ t: 'split', part: next.split });
      else this.add({ t: 'ask', part: next.ask, question: { kind: next.kind, text: '?' } });
    }
    for (const part of [...this.build.parts.values()]) {
      if (!part.question || this.rand() < 0.3) continue;
      counts.asked++;
      this.answer(part);
    }
  }

  answer(part: Part) {
    const r = this.rand;
    const { kind } = part.question!;
    if (kind === 'plan' && r() < 0.8) {
      this.shown.add(part.id);
      this.add({ t: 'split', part: part.id });
      return;
    }
    const pass = kind !== 'plan' && kind !== 'agent' && r() < 0.3;
    this.add({ t: 'answer', part: part.id, note: 'Like this', turns: 1 + Math.floor(r() * 20), pass });
  }

  interrupt() {
    const r = this.rand;
    if (r() < 0.02) this.restart();
    if (r() < (this.seed % 4 === 1 ? 0.1 : 0.01)) {
      counts.changed++;
      const ids = [...this.build.parts.keys()];
      const part = ids[Math.floor(r() * ids.length)];
      this.add({ t: 'change', part, promise: r() < 0.6 ? 'Changed ' + this.n++ : undefined });
    }
    if (r() < 0.01) {
      counts.stops++;
      this.add({ t: 'stop' });
      if (ready(this.build, this.rules).length || due(this.build, this.rules)) this.fail('work after a stop');
      this.open.clear();
      this.add({ t: 'continue' });
    }
  }

  // True once the goal is finished or nothing is left to try.
  step(lanes: number) {
    this.interrupt();
    this.settleQuestions();
    for (const { part, kind } of ready(this.build, this.rules)) {
      if (this.open.size >= lanes) break;
      const cost = kind === 'join' ? 0 : 1;
      const pay = afford(this.build, part, cost);
      if (!pay) {
        if (![...this.build.parts.values()].some((p) => p.turn))
          this.add({ t: 'ask', part, question: { kind: 'limit', text: 'Out of turns' } });
        continue;
      }
      pay.forEach((e) => this.add(e));
      const turn = 't' + this.n++;
      this.add({ t: 'start', part, turn, kind, cost, agent: 'claude' });
      this.open.set(turn, { part, kind });
    }
    if (settled(this.build, 'goal')) return true;
    if (!this.open.size) {
      const waiting = [...this.build.parts.values()].some((p) => p.state === 'owner');
      if (!waiting && !ready(this.build, this.rules).length && !due(this.build, this.rules))
        this.fail('stuck: nothing to do and nobody to ask');
      return false;
    }
    const turns = [...this.open.keys()];
    this.finish(turns[Math.floor(this.rand() * turns.length)]);
    if (plain(replay(this.log)) !== plain(this.build)) this.fail('replaying the log gave a different record');
    return false;
  }

  run() {
    const lanes = 1 + Math.floor(this.rand() * 6);
    let finished = false;
    for (let step = 0; step < (this.easy ? 20000 : 600) && !finished; step++) finished = this.step(lanes);
    if (finished) {
      counts.finished++;
      for (const id of this.build.parts.keys()) if (!this.sound(id)) this.fail('finished on top of ' + id);
    } else if (this.easy) this.fail('good agents and plenty of turns, and it never finished');
    counts.goals++;
  }
}

test('no rule breaks in random goals with restarts, stops, changed promises and wrong splits', () => {
  const goals = Number(process.env.PARTS_GOALS ?? 250);
  const from = Number(process.env.PARTS_SEED ?? 1);
  for (let seed = from; seed < from + goals; seed++) new World(seed).run();
  assert.equal(counts.goals, goals);
  for (const [name, count] of Object.entries(counts)) assert.ok(count > 0, name + ' never happened');
  if (process.env.PARTS_GOALS) console.log(JSON.stringify(counts));
});
