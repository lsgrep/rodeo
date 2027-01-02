import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { Investigator } from '@rodeo/protocol';
import { AgentLimit, asLimit, type CommandRun } from '../src/goals/parts/agents.js';
import {
  probeSchema,
  reviewSchema,
  rowsOf,
  splitMistakes,
  splitSchema,
  toSplit,
  verdictSchema,
  type SplitAnswer,
} from '../src/goals/parts/plan.js';
import type { Build, Part } from '../src/goals/parts/record.js';
import { seatFor } from '../src/goals/parts/seats.js';
import { questionIn, ranVerdict } from '../src/goals/parts/turns.js';
import { strictJsonSchema } from '../src/services/problemSupervisor.js';
import { clean, conferencePlan, git, home, makeProject } from './partsWorld.js';

const files = await import('../src/goals/parts/files.js');
after(clean);

const none = { current: [], within: [] };
const change = (edit: (split: SplitAnswer) => void) => {
  const split = structuredClone(conferencePlan);
  edit(split);
  return split;
};

test('a split is refused with a reason the agent can act on', () => {
  const cases: [why: RegExp, split: SplitAnswer, context?: Partial<Parameters<typeof splitMistakes>[1]>][] = [
    [/Use 2 to 12 parts\. This has 1/, change((s) => void s.parts.splice(1))],
    [/Two parts are called venue/, change((s) => void (s.parts[0].id = 'venue'))],
    [/needs “hotel”, which is not another part/, change((s) => void s.parts[0].needs.push('hotel'))],
    [/needs “budget”, which is not another part/, change((s) => void s.parts[0].needs.push('budget'))],
    [/wait for each other in a circle/, change((s) => void s.parts[0].needs.push('badges'))],
    [/Parts budget and venue would both change “venue\/hall\.md”/, change((s) => void s.parts[0].paths.push('venue/hall.md'))],
    [/Parts budget and food would both change “Food”/, change((s) => void s.parts[0].paths.push('./Food/'))],
    [/“\.\.\/other” has to be a file or folder inside the project/, change((s) => void (s.parts[0].paths = ['../other']))],
    [/“\/etc” has to be/, change((s) => void (s.parts[0].paths = ['/etc']))],
    [/“docs\/\*\.md” has to be/, change((s) => void (s.parts[0].paths = ['docs/*.md']))],
    [/“\.” has to be/, change((s) => void (s.parts[0].paths = ['.']))],
    [/“config\/\.env” is a secret/, change((s) => void (s.parts[0].paths = ['config/.env']))],
    [/“budget” is outside event/, conferencePlan, { within: ['event'] }],
    [/Git ignores “dist”/, change((s) => void (s.parts[0].paths = ['dist'])), { ignored: () => ['dist'] }],
    [/at least one check on how the parts fit/, change((s) => void (s.fits = []))],
    [/“Lunches match the tickets sold\.” has to name two or more/, change((s) => void (s.fits[0].between = ['food', 'hotel']))],
    [/no part called hotel to keep/, change((s) => void (s.keep = ['hotel']))],
  ];
  assert.deepEqual(splitMistakes(conferencePlan, none), []);
  for (const [why, split, context] of cases) {
    const mistakes = splitMistakes(split, { ...none, ...context });
    assert.ok(mistakes.some((mistake) => why.test(mistake)), `${why} not in ${JSON.stringify(mistakes)}`);
    const checked = splitSchema({ ...none, ...context }).safeParse(split);
    assert.ok(!checked.success && checked.error.issues.some((issue) => why.test(issue.message)));
  }
  const asking = change((s) => void ((s.question = { text: 'Which city?', options: [] }), (s.parts = [])));
  assert.ok(splitSchema(none).safeParse(asking).success, 'a question needs no parts');
});

test('a kept part comes back exactly as it was, and the same check keeps its id', () => {
  const first = toSplit(conferencePlan, []);
  assert.ok(first.parts.every((part) => part.checks[0].id === 'promise' && !part.checks[0].command));
  const again = change((s) => {
    s.keep = ['budget', 'venue', 'tickets', 'talks', 'badges'];
    s.parts = s.parts.filter((part) => part.id === 'food');
    s.parts[0].needs.push('tickets');
  });
  assert.deepEqual(splitMistakes(again, { ...none, current: first.parts }), []);
  const second = toSplit(again, first.parts);
  assert.deepEqual(second.parts.find((part) => part.id === 'budget'), first.parts[0]);
  assert.deepEqual(second.fits, first.fits);
  const food = (split: typeof first) => split.parts.find((part) => part.id === 'food')!.checks;
  assert.deepEqual(food(second), food(first));
});

test('rows put every part above what it needs', () => {
  assert.deepEqual(rowsOf(conferencePlan.parts), [['budget', 'venue'], ['tickets', 'talks', 'food'], ['badges']]);
  assert.equal(rowsOf([{ id: 'a', needs: ['b'] }, { id: 'b', needs: ['a'] }]), undefined);
});

test('a judge has to answer every check once and can only blame parts that exist', () => {
  const answer = (ids: string[], blame: string[] = []) => ({
    checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Seen.' })),
    blame: blame.map((part) => ({ part, text: 'Fix it.' })),
  });
  const schema = verdictSchema(['a', 'b'], ['food']);
  assert.ok(schema.safeParse(answer(['b', 'a'], ['food'])).success);
  for (const wrong of [answer(['a']), answer(['a', 'a']), answer(['a', 'b', 'c']), answer(['a', 'b'], ['hotel'])])
    assert.ok(!schema.safeParse(wrong).success);
});

test('a command that could not run says nothing about the work, unless the work is why', () => {
  const run = (more: Partial<CommandRun>): CommandRun => ({ status: 'fail', output: '', exitCode: 1, setup: false, ...more });
  const check = { id: 'c', text: 'It works', command: 'pytest -q' };
  const verdict = (more: Partial<CommandRun>, paths = ['food'], command = check.command) =>
    ranVerdict({ paths }, { ...check, command }, run(more)).status;
  assert.equal(verdict({}), 'fail');
  assert.equal(verdict({ status: 'pass', exitCode: 0 }), 'pass');
  assert.equal(verdict({ exitCode: 127, output: 'sh: 1: pytest: not found' }), 'unknown');
  assert.equal(verdict({ exitCode: 127, output: 'sh: 1: food/run.sh: not found' }, ['food'], 'sh food/run.sh'), 'fail');
  assert.equal(verdict({ setup: true }), 'unknown');
  assert.equal(verdict({ setup: true }, ['package.json']), 'fail');
  assert.equal(verdict({ status: 'unknown', exitCode: null, output: 'Stopped after 120 seconds.' }), 'unknown');
});

test('only a marked last line is a question for the owner', () => {
  const asked = questionIn('I looked.\nRODEO_QUESTION: {"question":"Which hall?","options":["A","B"]}\n');
  assert.deepEqual(asked, { kind: 'agent', text: 'Which hall?', options: ['A', 'B'] });
  assert.equal(questionIn('`RODEO_QUESTION: {"question":"Which hall?"}`')?.text, 'Which hall?');
  assert.equal(questionIn('Should I go on?'), undefined);
  assert.equal(questionIn('RODEO_QUESTION: not json'), undefined);
});

test('a judge comes from another vendor when there is one, even if it has to wait', () => {
  const part = { id: 'food', fails: 0, draft: { by: 'claude' }, last: { by: 'claude' } } as unknown as Part;
  const build = { root: 'whole', parts: new Map([['food', part]]), stopped: false } as Build;
  const seat = (kind: 'check' | 'work', agents: Investigator[], running: Investigator[] = []) =>
    seatFor(build, { part: 'food', kind }, { agents, running });
  assert.equal(seat('check', ['claude', 'codex']), 'codex');
  assert.equal(seat('check', ['claude', 'agy'], ['agy']), undefined, 'waits for Antigravity');
  assert.equal(seat('check', ['claude']), 'claude', 'nobody else is connected');
  assert.equal(seat('work', ['claude', 'codex', 'agy']), 'claude');
  assert.equal(seat('work', ['claude', 'codex', 'agy'], ['claude', 'codex']), 'agy', 'the least busy one');
  assert.equal(seat('work', ['codex'], ['codex', 'codex']), undefined);
  part.fails = 1;
  assert.equal(seat('work', ['claude', 'codex', 'agy']), 'codex', 'somebody else after a failure');
});

test('a usage limit is recognised, and an ordinary failure is not taken for one', () => {
  const isLimit = (message: string) => asLimit(Error(message)) instanceof AgentLimit;
  for (const message of [
    'Claude reached a usage limit. Check System → Overview for availability.',
    'Codex reached a usage limit. Check System → Overview for availability.',
    'Antigravity reached the model quota. Check the reset time in System or choose a model with remaining quota.',
    'Antigravity reached a rate or quota limit (HTTP 429). Check usage in System and retry after the limit resets.',
    'Antigravity reported insufficient AI credits. Check the model’s quota in System or choose another model before retrying.',
    'Antigravity temporarily throttled this model. Wait a few seconds and try fewer simultaneous runs.',
    'You’ve hit your limit · resets 3pm',
    'Claude AI usage limit reached|1734567890',
    'HTTP 429 Too Many Requests',
    'Error: rate_limit_error: This request would exceed your account rate limit.',
    'API Error: 529 Overloaded (overloaded_error)',
    'RESOURCE_EXHAUSTED: Quota exceeded for metric generativelanguage.googleapis.com',
  ])
    assert.ok(isLimit(message), message);
  for (const message of [
    'Codex could not finish the request. Check CLI sign-in, model and usage limits.',
    'Claude Code exited before finishing. Check CLI sign-in and usage limits.',
    'Claude reached its response limit before completing the requested fields.',
    'Isolated run stopped (ran for 24 hours). No changes were imported.',
  ])
    assert.ok(!isLimit(message), message);
});

test('only a part’s own files are kept, whatever they are called', async () => {
  const repo = makeProject('files');
  const write = (dir: string, file: string, text: string) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  write(repo, 'app/[slug]/page.txt', 'old');
  write(repo, 'app/s/page.txt', 'a pattern would match this');
  write(repo, '.gitignore', 'dist/\n*.log\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Pages');
  const start = git(repo, 'rev-parse', 'HEAD');
  const dir = join(home, 'site');
  assert.equal(await files.openSite(dir, { repo, commit: start }), start);

  const work = await files.checkOut(dir, 'turn-1', start);
  write(work, 'app/[slug]/new.txt', 'new');
  rmSync(join(work, 'app/[slug]/page.txt'));
  write(work, 'app/s/page.txt', 'changed by the wrong part');
  write(work, 'README.md', 'changed by the wrong part');
  const made = await files.keep(dir, 'turn-1', start, ['app/[slug]'], 'Page');
  assert.deepEqual(made.files, ['app/[slug]/new.txt', 'app/[slug]/page.txt']);
  assert.deepEqual(made.dropped, ['README.md', 'app/s/page.txt']);
  const store = join(dir, 'store');
  assert.deepEqual(git(store, 'ls-tree', '-r', '--name-only', made.commit).split('\n'), [
    ...['.gitignore', 'README.md', 'app/[slug]/new.txt', 'app/s/page.txt'],
  ]);
  assert.equal(git(store, 'show', made.commit + ':README.md'), 'Conference');
  assert.deepEqual(files.ignoredPaths(work, ['dist', 'app', 'dist/report', 'run.log']), ['dist', 'dist/report', 'run.log']);

  // Two parts together: each brings its own files and nothing else.
  const other = await files.compose(dir, start, [{ commit: git(store, 'rev-parse', start), paths: ['README.md'] }], 'Same');
  const both = await files.compose(dir, start, [{ commit: made.commit, paths: ['app/[slug]'] }, { commit: other, paths: ['app/s'] }], 'Both');
  assert.equal(git(store, 'rev-parse', both + '^{tree}'), git(store, 'rev-parse', made.commit + '^{tree}'));

  await files.putAway(dir, 'turn-1');
  assert.equal(git(store, 'worktree', 'list').split('\n').length, 1);
  assert.equal(git(repo, 'status', '--porcelain') + git(repo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
});

test('every Claim supervisor schema satisfies strict OpenAI/Codex JSON Schema requirements and accepts null optionals', () => {
  const assertStrictObjects = (node: unknown, path = '$') => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((child, i) => assertStrictObjects(child, `${path}[${i}]`));
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)) {
      const keys = Object.keys(obj.properties as Record<string, unknown>);
      assert.equal(obj.additionalProperties, false, `${path} must set additionalProperties: false`);
      assert.deepEqual(obj.required, keys, `${path} must list every property in required`);
      for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
        assertStrictObjects(v, `${path}.properties.${k}`);
      }
    }
    for (const key of ['items', 'anyOf', 'oneOf', 'allOf', 'definitions', '$defs']) {
      if (key in obj) assertStrictObjects(obj[key], `${path}.${key}`);
    }
  };

  for (const [name, schema] of [
    ['splitSchema', splitSchema(none)],
    ['reviewSchema', reviewSchema],
    ['probeSchema', probeSchema],
    ['verdictSchema', verdictSchema(['whole'], ['budget', 'venue'])],
  ] as const) {
    const strict = strictJsonSchema(zodToJsonSchema(schema, { $refStrategy: 'none' }));
    assertStrictObjects(strict, name);
  }

  // Codex strict mode emits explicit `null` for nullable optional fields.
  const codexSplit = {
    question: null,
    summary: 'Investigate traffic before building experiment.',
    reduceMode: null,
    keep: [],
    parts: [
      {
        id: 'audit',
        title: 'Audit Traffic',
        kind: 'finding' as const,
        promise: 'Measure organic search discovery.',
        needs: [],
        paths: [],
        checks: [{ text: 'Verified via API.', command: null, positiveControl: null }],
        observe: null,
      },
      {
        id: 'readme',
        title: 'README Update',
        kind: null,
        promise: 'Update README.md.',
        needs: ['audit'],
        paths: ['README.md'],
        checks: [
          {
            text: 'Check passes.',
            command: 'test -s README.md',
            positiveControl: { faultCommand: 'rm README.md', description: null },
          },
        ],
        observe: null,
      },
    ],
    fits: [{ text: 'README matches audit.', command: null, positiveControl: null, between: ['audit', 'readme'] }],
  };
  const parsedSplit = splitSchema(none).safeParse(codexSplit);
  assert.equal(parsedSplit.success, true);
  const normalized = toSplit(parsedSplit.data!, []);
  assert.equal(normalized.parts[1].kind, undefined);
  assert.equal(normalized.parts[1].observe, undefined);
  assert.equal(normalized.parts[1].checks[1].positiveControl?.description, undefined);

  const parsedProbe = probeSchema.safeParse({
    verdict: 'verified',
    report: 'Confirmed missing topics.',
    rivalHypothesis: null,
    discriminatingCommand: null,
    plantedFaultCommand: null,
    reopenIf: null,
    reframedPromise: null,
  });
  assert.equal(parsedProbe.success, true);
});

test('seatFor rotates split and work turns away from agents that lost a turn', () => {
  const part = { id: 'whole', fails: 1, lost: 1, lostBy: ['codex'], last: { by: 'codex' } } as unknown as Part;
  const build = { root: 'whole', parts: new Map([['whole', part]]), stopped: false } as Build;
  assert.equal(seatFor(build, { part: 'whole', kind: 'split' }, { agents: ['codex', 'claude', 'agy'], running: [] }), 'claude');
  part.lostBy = ['codex', 'claude'];
  assert.equal(seatFor(build, { part: 'whole', kind: 'split' }, { agents: ['codex', 'claude', 'agy'], running: [] }), 'agy');
});
