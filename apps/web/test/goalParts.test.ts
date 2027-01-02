import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DiffViewer, goalPartsDiffToSummary } from '../src/components/WorkspaceDiff.tsx';
import type { Goal } from '@rodeo/protocol';
import { recommendClaimFlow, type GoalPartsView, type GoalPartView, type PartEntry, type PartQuestion } from '@rodeo/protocol/pro';
import { pace, story } from '../src/goals/parts/Activity';
import { QuestionCard } from '../src/goals/parts/Decision';
import { PartPanel } from '../src/goals/parts/Panel';
import { PartsButtons, PartsStats } from '../src/goals/parts/PartsHeader';
import { PartsPage } from '../src/goals/parts/PartsPage';
import { shapeOf, unrelated } from '../src/goals/parts/shape';
import { newer } from '../src/goals/parts/useGoalParts';
import { statusText, statusTone } from '../src/goals/parts/words';

const at = (minute: number) => new Date(Date.UTC(2027, 0, 5, 9, minute)).toISOString();
const promised = { id: 'promise', text: 'It delivers what it promises.' };

function part(id: string, needs: string[] = [], more: Partial<GoalPartView> = {}): GoalPartView {
  return {
    ...{ id, needs, title: id[0].toUpperCase() + id.slice(1), promise: `The ${id} are ready.`, paths: [id] },
    ...{ checks: [promised], state: 'waiting', usedBy: [], turnsUsed: 0, tries: 0, verdicts: [] },
    ...{ built: false, affects: [], history: [] },
    ...more,
  };
}

const conference = [
  part('budget', [], { state: 'done', built: true, builtBy: 'claude' }),
  part('tickets', ['budget'], {
    state: 'checking',
    built: true,
    turn: { id: 't1', kind: 'check', agent: 'codex', of: 'claude', startedAt: at(20), headline: 'Reading' },
  }),
  part('food', ['budget'], { state: 'working', turn: { id: 't2', kind: 'work', agent: 'agy', startedAt: at(25) } }),
  part('guide', ['tickets', 'food']),
];

function view(more: Partial<GoalPartsView> = {}): GoalPartsView {
  return {
    ...{ status: 'building', done: 1, total: 4, working: 2, used: 9, limit: 60, asks: 0, revision: 12 },
    ...{ goalId: 'g', promise: 'Two good days.', startedAt: at(0), delivers: 'branch', resting: [] },
    whole: part('whole', [], { title: 'Conference', promise: 'Two good days.' }),
    rows: [['budget'], ['tickets', 'food'], ['guide']],
    parts: conference,
    ...more,
  };
}

const goal = { id: 'g', title: 'Conference', brief: 'Two good days.', status: 'active' } as Goal;
const quiet = { send: async () => true, sending: undefined };

function page(now: GoalPartsView | undefined, more: Partial<ComponentProps<typeof PartsPage>> = {}, live = {}, error = '') {
  const parts = { ...quiet, view: now, live, error, retry() {} };
  return renderToStaticMarkup(
    createElement(PartsPage, { goal, parts, exists: !!now, tab: 'Structure', panel: true, ...more })
  );
}
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, inner]) => inner.replace(/<[^>]*>/g, '').trim());
const stone = (html: string, title: string) =>
  html.match(new RegExp(`<button[^>]*class="gp-stone"[^>]*title="${title}"[^>]*>`))?.[0] ?? '';

test('goal metrics are available before launching the first Claim run', () => {
  const html = page(undefined, { panel: false, metricsPanel: createElement('section', {}, 'Log values') });
  assert.match(html, /Log values/);
});

test('a goal without parts explains itself, offers Flow selection, and asks for a promise and a limit', () => {
  const html = page(undefined);
  assert.match(html, /Run composed agents on this goal/);
  assert.match(html, /Autonomous Deep Solve/);
  assert.match(html, />Conference\n\nTwo good days\.<\/textarea>/);
  assert.match(html, /value="60"/);
  assert.match(html, /Interrupts you only for external actions/);
  assert.deepEqual(buttons(html).filter(Boolean), ['Autonomous Deep Solve', 'Launch autonomous flow']);
  // The empty stones are only a picture.
  assert.doesNotMatch(html.replace(/<button[^>]*disabled=""[^>]*>/g, ''), /class="gp-stone"/);
});

test('refuted closure, autonomous pivots, quantitative guardrails, and observing states render clearly', () => {
  const refuted = page(
    view({
      status: 'refuted',
      parts: [],
      rows: [],
      total: 0,
      done: 0,
      working: 0,
      whole: part('whole', [], {
        title: 'Duplicate orders',
        state: 'refuted',
        resolution: 'refuted',
        positiveControl: 'caught',
        reopenIf: 'checkout.js changes',
        report: 'Already deduplicated in checkout.js.',
      }),
    })
  );
  assert.match(refuted, /Closed · Not real/);
  assert.match(refuted, /Proved with positive-control check/);
  assert.match(refuted, /checkout\.js changes/);
  assert.equal(shapeOf(view({ status: 'refuted', parts: [], rows: [], whole: part('whole', [], { state: 'refuted' }) })).blocks.length, 1);

  const pivoted = page(
    view({
      flow: { id: 'abc', key: 'autonomous-solve', name: 'Autonomous Deep Solve', gate: 'autonomous' },
      lessonsCaptured: ['Verified non-issue on Form Hypothesis: 98% of users submit cleanly.'],
      pivots: [
        {
          at: at(12),
          part: 'whole',
          fromPromise: 'Rebuild signup form',
          toPromise: 'Fix invite queue worker starvation',
          reason: 'Form Hypothesis refuted; invite queue stalls 45m',
        },
      ],
      whole: part('whole', [], {
        measures: [
          { id: 'prec', metric: 'Precision', command: 'echo 69', direction: 'higher', minDelta: 15 },
          { id: 'rec', metric: 'Recall', command: 'echo 91', direction: 'higher', target: 90, guardrail: true },
        ],
        measureVerdicts: [
          { measure: 'prec', metric: 'Precision', observed: 69, delta: 17, status: 'pass', evidence: 'Observed 69' },
          { measure: 'rec', metric: 'Recall', observed: 91, status: 'pass', guardrail: true, evidence: 'Observed 91' },
        ],
      }),
    })
  );
  assert.match(pivoted, /What changed our mind/);
  assert.match(pivoted, /Form Hypothesis refuted/);
  assert.match(pivoted, /Quantitative targets &amp; guardrails/);
  assert.match(pivoted, /Guardrail · ≥ 90 · now 91/);
  assert.match(pivoted, /Lessons captured to Memory/);
  assert.match(pivoted, /98% of users submit cleanly/);

  const observing = page(
    view({
      status: 'observing',
      working: 0,
      whole: part('whole', [], {
        state: 'observing',
        observe: {
          source: 'reading',
          description: 'Await 7-day post-release retention cohort',
          untilAt: at(120),
        },
      }),
    })
  );
  assert.match(observing, /Observing window · 0 seats held/);
  assert.match(observing, /Await 7-day post-release retention cohort/);
  assert.ok(buttons(observing).includes('Verify outcome'));
  assert.ok(buttons(observing).includes('Flag regression'));

  const findingPanel = renderToStaticMarkup(
    createElement(PartPanel, {
      part: part('h1', [], {
        title: 'Form Hypothesis',
        kind: 'finding',
        state: 'refuted',
        positiveControl: 'caught',
      }),
      live: {},
      now: Date.parse(at(30)),
      name: (id) => id,
      pick() {},
      mark() {},
      ...quiet,
    })
  );
  assert.match(findingPanel, /Hypothesis/);
  assert.match(findingPanel, /Positive control passed/);
  assert.match(findingPanel, /Hypothesis to test/);

  assert.equal(statusText(view({ status: 'observing', asks: 0 }), 'active'), 'Observing');
  assert.equal(statusText(view({ status: 'refuted', asks: 0 }), 'active'), 'Closed · not real');
});

test('parts that exist but have not arrived are never offered as a new start', () => {
  assert.match(page(undefined, { exists: true }), /Loading the parts…/);
  const failed = page(undefined, { exists: true }, {}, 'No connection.');
  assert.match(failed, /role="alert"[^>]*>No connection\./);
  assert.deepEqual(buttons(failed), ['Retry']);
});

test('the plan shows every proposed part, the objection, and the two answers', () => {
  const proposed = conference.map(({ id, title, promise, needs, paths, checks }) => ({ id, title, promise, needs, paths, checks }));
  const html = page(
    view({
      ...{ status: 'plan', parts: [], rows: [], done: 0, total: 0, working: 0, asks: 1 },
      plan: {
        parts: proposed,
        rows: [['budget'], ['tickets', 'food'], ['guide']],
        fits: [{ id: 'fit-1', text: 'Lunches match the tickets.', between: ['food', 'tickets'] }],
        summary: 'Money first.',
        objections: 'Nobody books the hall.',
      },
    })
  );
  for (const { title } of proposed) assert.match(stone(html, title), /data-state="plan"/);
  for (const words of ['Nothing has been built yet', 'Money first.', 'Nobody books the hall.', 'Lunches match the tickets.'])
    assert.ok(html.includes(words), words);
  assert.deepEqual(buttons(html).slice(0, 2), ['Start building', 'Change the parts']);
  assert.doesNotMatch(html, /Change what it must deliver/, 'there is nothing to change yet');
});

test('while it builds, the page says who does what, with the latest news of each turn', () => {
  const html = page(view(), {}, { t1: 'Counting tickets' });
  assert.match(stone(html, 'Budget'), /data-state="done"/);
  assert.match(html, /Working now.*2 agents/s);
  assert.match(html, /Checking the work of Claude/);
  assert.match(html, /Counting tickets/);
  assert.doesNotMatch(html, /Reading/, 'older news is replaced');
  assert.match(page(view()), /Reading/, 'and shown until there is newer news');
});

test('a goal that is not active says so instead of “Building”', () => {
  const paused = page(view(), { goal: { ...goal, status: 'paused' } });
  assert.match(paused, /This goal is paused, so nothing new starts\./);
  const achieved = page(view(), { goal: { ...goal, status: 'achieved' } });
  assert.match(achieved, /This goal is achieved, so nothing new starts\./);
  assert.equal(statusText(view(), 'active'), 'Building');
  assert.equal(statusText(view(), 'paused'), 'Paused');
  assert.equal(statusText(view(), 'achieved'), 'Achieved');
  // What the owner can still do comes first.
  assert.equal(statusText(view({ status: 'plan', asks: 1 }), 'paused'), 'Needs you');
  assert.equal(statusText(view({ status: 'planning', asks: 1 }), 'paused'), 'Needs you');
  assert.equal(statusText(view({ status: 'building', asks: 1 }), 'active'), 'Needs you');
  assert.equal(statusText(view({ status: 'ready', asks: 1 }), 'paused'), 'Ready for review');
  assert.equal(statusTone(view({ status: 'ready', asks: 1 }), 'active'), 'warn');
  assert.equal(statusTone(view({ status: 'building', asks: 0 }), 'active'), 'live');
  assert.equal(statusTone(view({ status: 'accepted', asks: 0 }), 'active'), 'good');
  assert.equal(statusTone(undefined, 'active'), 'muted');
});

test('agents that have to wait are named with the reason and the time', () => {
  const html = page(view({ resting: [{ agent: 'codex', reason: 'Usage limit reached.', until: at(40) }] }));
  assert.match(html, /Agents that have to wait/);
  assert.match(html, /Codex.*Usage limit reached\..*until /s);
});

test('a finished goal can be accepted once, and then says where it is', () => {
  const done = conference.map((p): GoalPartView => ({ ...p, state: 'done', built: true, turn: undefined }));
  const ready = view({ status: 'ready', parts: done, done: 4, working: 0, asks: 1 });
  assert.match(page(ready), /4 parts, built and checked/);
  assert.match(page(ready), /creates a new branch in your project/);
  assert.match(page({ ...ready, delivers: 'folder' }), /puts the result in a folder on this computer/);
  assert.ok(buttons(page(ready)).includes('Accept'));
  const accepted: GoalPartsView = { ...ready, status: 'accepted', asks: 0, finishedAt: at(59) };
  const branch = page({ ...accepted, result: { branch: 'rodeo/goal/conference-abc1234', commit: 'abc' } });
  assert.match(branch, /It is in this branch.*rodeo\/goal\/conference-abc1234/s);
  assert.ok(!buttons(branch).includes('Accept'));
  assert.match(page({ ...accepted, result: { folder: '/tmp/result', commit: 'abc' } }), /It is in this folder/);
});

test('each question asks for what it needs, and “It’s right as it is” only judges something that exists', () => {
  const ask = (kind: PartQuestion['kind'], built: boolean, more: Partial<PartQuestion> = {}) => {
    const asked = part('food', [], { built, state: 'owner', question: { kind, text: 'What now?', ...more } });
    return renderToStaticMarkup(createElement(QuestionCard, { part: asked, names: (ids) => ids.join(), ...quiet }));
  };
  const right = 'It’s right as it is';
  const wanted = {
    agent: ['Your answer', 'Send answer'],
    unsure: ['What would help to check it?', 'Check again'],
    fit: ['What should be different?', 'Divide it again'],
    limit: ['More turns', 'Add turns'],
    stuck: ['What should the next try do differently?', 'Try again'],
    lost: ['What should the next try do differently?', 'Try again'],
  } as const;
  for (const [kind, [label, go]] of Object.entries(wanted) as [keyof typeof wanted, readonly [string, string]][]) {
    for (const built of [true, false]) {
      const html = ask(kind, built);
      assert.ok(html.includes(label), kind);
      assert.deepEqual(buttons(html), built && kind !== 'agent' ? [go, right] : [go], `${kind}, built: ${built}`);
    }
  }
  const empty = ask('agent', false, { options: ['Day one', 'Day two'] });
  assert.deepEqual(buttons(empty), ['Day one', 'Day two', 'Send answer']);
  assert.match(empty, /<button[^>]*disabled=""[^>]*>Send answer/, 'an agent needs a real answer');
  const effectHtml = ask('effect', true, { detail: 'Deploy shadow traffic' });
  assert.deepEqual(buttons(effectHtml), ['Approve external step', 'Hold for now']);
  assert.match(ask('stuck', true, { detail: 'Two rooms clash.' }), /What was found.*Two rooms clash\./s);
  // Out of turns means that nothing else is running either.
  assert.match(ask('stuck', true), /Everything else goes on while you decide/);
  assert.doesNotMatch(ask('limit', true), /Everything else goes on/);
});

test('one decision is open at a time, and the others are counted', () => {
  const asking = (p: GoalPartView, text: string): GoalPartView => ({ ...p, state: 'owner', question: { kind: 'agent', text } });
  const parts = [conference[0], asking(conference[1], 'Which day?'), asking(conference[2], 'Which menu?'), conference[3]];
  const html = page(view({ parts, asks: 2 }));
  assert.match(html, /Which day\?/);
  assert.doesNotMatch(html, /Which menu\?/);
  assert.match(html, /1 more decision after this one/);
  assert.match(stone(html, 'Food'), /data-state="owner"/);
  const stuck = page(view({ whole: asking(part('whole'), 'Nobody could verify the whole.'), asks: 1 }));
  assert.match(stuck, /Nobody could verify the whole\./);
  assert.doesNotMatch(stuck, /Everything else goes on/, 'the whole comes last');
});

test('parts that do not fit show what was found and the check that stays', () => {
  const joint = { id: 'joint-1', text: 'Food orders as many lunches as tickets were sold.', source: 'joint' as const };
  const food = { ...conference[2], misfit: true, checks: [promised, joint] };
  const whole = part('whole', [], {
    verdicts: [{ check: 'fit-1', status: 'fail', evidence: '500 lunches, 600 tickets.', by: 'codex' }],
  });
  const html = page(view({ whole, parts: [conference[0], conference[1], food, conference[3]] }));
  assert.match(html, /Parts that don’t fit.*Food.*500 lunches, 600 tickets\..*as many lunches as tickets/s);
  assert.match(stone(html, 'Food'), /data-misfit="true"/);
  assert.match(html, /<small>fixing<\/small>/);
});

test('a part shows its proof, who judged it, and when only its own vendor did', () => {
  const venue = part('venue', [], {
    ...{ state: 'done', built: true, builtBy: 'claude', sameVendor: true, usedBy: ['guide'], report: 'I booked it.' },
    files: Array.from({ length: 15 }, (_, i) => `venue/${i}.md`),
    checks: [promised, { id: 'rooms', text: 'Every room has a name.', command: 'node rooms.mjs', source: 'owner' }],
    verdicts: [
      { check: 'promise', status: 'pass', evidence: 'The contract is signed.', by: 'claude' },
      { check: 'rooms', status: 'pass', evidence: '18 rooms.', by: 'rodeo' },
    ],
  });
  const html = renderToStaticMarkup(
    createElement(PartPanel, { part: venue, live: {}, now: Date.parse(at(30)), name: (id) => id, pick() {}, mark() {}, ...quiet })
  );
  assert.match(html, /Judged by Claude.*The contract is signed\./s);
  assert.match(html, /Run by Rodeo · Added by you.*\$ node rooms\.mjs.*18 rooms\./s);
  assert.match(html, /Only its own vendor checked this part/);
  assert.match(html, /and 3 more/);
  assert.match(html, /What Claude said.*I booked it\./s);
});

test('the header counts, and offers Stop or Continue, never both', () => {
  const stats = (now: GoalPartsView) => renderToStaticMarkup(createElement(PartsStats, { summary: now })).replace(/<[^>]*>/g, ' ');
  assert.match(stats(view()).replace(/\s+/g, ' '), /1 of 4 parts checked 2 agents working 9 of 60 turns used/);
  assert.match(stats(view({ asks: 2 })).replace(/\s+/g, ' '), /2 waiting on you/);
  const offered = (['planning', 'plan', 'building', 'stopped', 'ready', 'accepted'] as const).map((status) =>
    buttons(renderToStaticMarkup(createElement(PartsButtons, { status, ...quiet }))).join()
  );
  assert.deepEqual(offered, ['Stop', '', 'Stop', 'Continue', '', '']);
});

test('picking a part dims only what it neither rests on nor carries', () => {
  const parts = [...conference, part('website')];
  assert.deepEqual([...unrelated(parts, 'tickets')!], ['food', 'website']);
  assert.deepEqual([...unrelated(parts, 'budget')!], ['website']);
  assert.deepEqual([...unrelated(parts.toReversed(), 'budget')!], ['website'], 'whatever order they come in');
  assert.equal(unrelated(parts, undefined), undefined);
  assert.equal(unrelated(parts, 'gone'), undefined, 'a part that a new split removed');
});

test('the finished goal goes on top, and says what happens to it', () => {
  const top = (now: GoalPartsView) => shapeOf(now).blocks.at(-1)!;
  assert.deepEqual(shapeOf(view()).rows.at(-1), ['whole']);
  assert.equal(top(view()).note, '');
  const joining = part('whole', [], { state: 'working', turn: { id: 't', kind: 'join', startedAt: at(1) } });
  assert.equal(top(view({ whole: joining })).note, 'joining');
  assert.equal(top(view({ status: 'ready' })).note, 'all checks pass');
  assert.equal(top(view({ status: 'accepted' })).note, 'accepted');
});

const entry = (minute: number, text: string, tone?: PartEntry['tone']): PartEntry => ({ at: at(minute), text, tone });

test('the activity tells one story, and the graph marks failures and what the owner did', () => {
  const now = view({
    whole: part('whole', [], {
      history: [entry(0, 'Divided'), entry(45, 'You added a check', 'you'), entry(60, 'Did not fit', 'bad')],
    }),
    parts: [
      part('budget', [], { history: [entry(5, 'Built'), entry(60, 'You answered', 'you')] }),
      part('tickets', [], {
        history: [entry(3, 'Built'), entry(30, 'Failed a check', 'bad'), entry(45, 'Failed it again', 'bad')],
      }),
    ],
  });
  assert.deepEqual(story(now).map(({ part: id, text }) => id + ': ' + text), [
    ...['whole: Divided', 'tickets: Built', 'budget: Built', 'tickets: Failed a check'],
    ...['whole: You added a check', 'tickets: Failed it again', 'whole: Did not fit', 'budget: You answered'],
  ]);
  const { bars, dots } = pace(now, Date.parse(at(60)));
  assert.equal(bars.reduce((sum, n) => sum + n, 0), 6, 'what the owner does is not work');
  assert.deepEqual(dots, [[30, 'bad'], [45, 'you'], [59, 'you']], 'the owner shows where both happened at once');
  assert.match(page(now, { tab: 'Activity' }), /You answered.*Divided/s);
});

test('a late answer never replaces a newer one, and a new start replaces everything', () => {
  const [old, now] = [view({ revision: 4 }), view({ revision: 9 })];
  assert.equal(newer(now, old), now);
  assert.equal(newer(old, now), now);
  assert.equal(newer(undefined, old), old);
  const anew = view({ revision: 1, startedAt: at(90) });
  assert.equal(newer(now, anew), anew);
});

test('quantitative Goals auto-recommend Metric Hill-Climb only with a probe command, and settled or failed runs render cycle history, diff preview, Studio handoff, and recursive sub-claims', () => {
  assert.equal(
    recommendClaimFlow({ metricLabel: 'Latency', targetValue: '200', metricProbeCommand: 'node bench.mjs' }).key,
    'hill-climb'
  );
  assert.equal(
    recommendClaimFlow({ metricLabel: 'GitHub stars', baselineValue: '1', targetValue: '100' }).key,
    'autonomous-solve'
  );
  assert.equal(recommendClaimFlow({ title: 'Clean refactor' } as Goal).key, 'autonomous-solve');

  const lostRootHtml = page(
    view({
      whole: part('whole', [], {
        state: 'owner',
        question: { kind: 'lost', text: 'Agents could not finish their turns on the whole.', detail: 'Schema rejected.' },
      }),
    })
  );
  assert.ok(buttons(lostRootHtml).includes('Archive and start fresh'));

  const metricGoal = {
    ...goal,
    metricLabel: 'p95 Latency',
    baselineValue: '420',
    targetValue: '200',
    direction: 'lower',
    metricProbeCommand: 'node bench.mjs',
  } as Goal;
  const startHtml = page(undefined, { goal: metricGoal });
  assert.match(startHtml, /Metric Hill-Climb/);
  assert.match(startHtml, /node bench\.mjs/);

  const acceptedWithStudio = page(
    view({
      status: 'accepted',
      asks: 0,
      finishedAt: at(59),
      result: { branch: 'rodeo/goal/conference-abc1234', commit: 'abc123456789' },
      pastRuns: [
        {
          id: 'crun-1',
          flowKey: 'direct-verify',
          flowName: 'Direct & Verify',
          status: 'accepted',
          promise: 'Cycle 1 baseline delivery',
          summary: 'Shipped v1 baseline.',
          branch: 'rodeo/goal/conference-1111111',
          turnsUsed: 4,
          startedAt: at(0),
          finishedAt: at(25),
        },
      ],
    }),
    { openRun() {} }
  );
  assert.match(acceptedWithStudio, /Preview diff/);
  assert.match(acceptedWithStudio, /Previous cycles/);
  assert.match(acceptedWithStudio, /Shipped v1 baseline\./);
  assert.ok(buttons(acceptedWithStudio).includes('Open in Studio'));
  assert.ok(buttons(acceptedWithStudio).includes('Start next cycle'));

  // Recursive sub-claim projection (`shapeOf(view, focused)`) renders 1 depth level at a time
  const parentWithSubs = part('reconcile', [], {
    title: 'Reconcile Reports',
    state: 'working',
    children: [part('totals', [], { state: 'done' }), part('digest', ['totals'], { state: 'working' })],
    childRows: [['totals'], ['digest']],
  });
  const topShape = shapeOf(view({ parts: [parentWithSubs], rows: [['reconcile']] }));
  assert.match(topShape.blocks[0].note ?? '', /2 sub-parts/);
  const drilledShape = shapeOf(view({ parts: [parentWithSubs], rows: [['reconcile']] }), parentWithSubs);
  assert.deepEqual(drilledShape.rows, [['totals'], ['digest'], ['reconcile']]);
  assert.equal(drilledShape.blocks.at(-1)?.cap, true);
});

test('depth-2 sub-claim Gates surface in WholePanel, archived cycles hide live mutation buttons, and Cycle 2 StartCard seeds from currentValue', () => {
  // 1. Depth-2 Gate inside a child's `children` must render QuestionCard in WholePanel!
  const deepGatedParent = part('reconcile', [], {
    title: 'Reconcile Reports',
    state: 'working',
    children: [
      part('totals', [], {
        title: 'Totals Sub-claim',
        state: 'owner',
        question: { kind: 'agent', text: 'Include refunded invoices in total?', options: ['Yes', 'No'] },
      }),
    ],
    childRows: [['totals']],
  });
  const deepGateHtml = page(view({ parts: [deepGatedParent], rows: [['reconcile']], asks: 1 }));
  assert.match(deepGateHtml, /Include refunded invoices in total\?/, 'WholePanel rendered depth-2 sub-claim Gate');

  // 2. Viewing an archived cycle (`archived: true`) that ended at a Gate or unaccepted `ready` must NOT render live mutation buttons!
  const archivedGatedHtml = page(
    view({
      archived: true,
      runId: 'crun-old',
      whole: part('whole', [], {
        state: 'owner',
        question: { kind: 'effect', text: 'Approve production rollout?' },
      }),
      asks: 1,
    }),
    { selectRun() {} }
  );
  assert.doesNotMatch(archivedGatedHtml, /Approve external step|Hold for now/, 'archived view hid live Gate buttons');

  const archivedReadyHtml = page(
    view({
      archived: true,
      runId: 'crun-ready',
      status: 'ready',
      asks: 1,
    }),
    { selectRun() {} }
  );
  assert.doesNotMatch(archivedReadyHtml, />Accept</, 'archived view hid live Accept button');

  // 3. Cycle 2+ StartCard pre-fills baseline from achieved `currentValue` ('215') instead of stale `baselineValue` ('420')!
  const cycle2Goal = {
    ...goal,
    metricLabel: 'p95 Latency',
    baselineValue: '420',
    currentValue: '215',
    targetValue: '150',
    direction: 'lower',
    metricProbeCommand: 'node bench.mjs',
  } as Goal;
  const cycle2StartHtml = page(undefined, { goal: cycle2Goal });
  assert.match(cycle2StartHtml, /value="215"/, 'StartCard seeded baseline from latest currentValue');
});

test('goalPartsDiffToSummary adapts GoalPartsDiff for the shared DiffViewer', () => {
  const patch = [
    'diff --git a/experiments/patch-review/public/post.md b/experiments/patch-review/public/post.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/experiments/patch-review/public/post.md',
    '@@ -0,0 +1,2 @@',
    '+# Patch review challenge',
    '+Try Rodeo.',
    'diff --git a/experiments/patch-review/verify.mjs b/experiments/patch-review/verify.mjs',
    '--- a/experiments/patch-review/verify.mjs',
    '+++ b/experiments/patch-review/verify.mjs',
    '@@ -1,2 +1,2 @@',
    '-console.log("old");',
    '+console.log("new");',
    ' export const ok = true;',
  ].join('\n');

  const summary = goalPartsDiffToSummary({
    baseCommit: 'abc123',
    headCommit: 'def456',
    stat: '2 files changed, 3 insertions(+), 1 deletion(-)',
    files: [
      { path: 'experiments/patch-review/public/post.md', status: 'A' },
      { path: 'experiments/patch-review/verify.mjs', status: 'M' },
    ],
    patch,
  });

  assert.equal(summary.isGitRepo, true);
  assert.equal(summary.files.length, 2);
  assert.deepEqual(summary.files[0], {
    path: 'experiments/patch-review/public/post.md',
    status: 'A',
    additions: 2,
    deletions: 0,
    patchIndex: 0,
    binary: undefined,
  });
  assert.deepEqual(summary.files[1], {
    path: 'experiments/patch-review/verify.mjs',
    status: 'M',
    additions: 1,
    deletions: 1,
    patchIndex: 1,
    binary: undefined,
  });

  const html = renderToStaticMarkup(
    createElement(DiffViewer, {
      diff: summary,
      initialSelected: 'experiments/patch-review/public/post.md',
    })
  );
  assert.match(html, /patch-layout/);
  assert.match(html, /# Patch review challenge/);
});

test('single-claim review renders lifecycle steps, formatted markdown file links, Request changes, and a non-duplicated file list', () => {
  const starsGoal = {
    id: 'g-stars',
    title: 'Reach 50 GitHub Stars',
    brief: 'Grow stars through developer tutorials.',
    status: 'active',
    metricLabel: 'GitHub stars',
    baselineValue: '1',
    currentValue: '1',
    targetValue: '50',
  } as Goal;
  const singleReady = view({
    status: 'ready',
    parts: [],
    rows: [],
    done: 0,
    total: 0,
    working: 0,
    asks: 1,
    flow: { id: 'hc', key: 'hill-climb', name: 'Metric Hill-Climb', gate: 'autonomous' },
    whole: part('whole', [], {
      title: 'Reach 50 GitHub Stars',
      state: 'done',
      built: true,
      builtBy: 'codex',
      report:
        'Built a [launch-ready DEV tutorial](experiments/worktree-duel/article.md) and [experiment plan](experiments/worktree-duel/README.md).',
      files: ['experiments/worktree-duel/README.md', 'experiments/worktree-duel/article.md'],
      verdicts: [{ check: 'promise', status: 'pass', evidence: 'Verified all links.', by: 'claude' }],
    }),
  });
  const html = page(singleReady, { goal: starsGoal });

  // 4-step lifecycle stepper shows current Review & accept pause and open Goal outcome target
  assert.match(html, /gp-lifecycle/);
  assert.match(html, /Review &amp; accept.*Waiting for your review/s);
  assert.match(html, /GitHub stars: 1 → 50/);

  // Markdown report links render as interactive file buttons instead of raw [text](path) syntax
  assert.doesNotMatch(html, /\[launch-ready DEV tutorial\]\(/);
  assert.match(html, /class="gp-inline-file"[^>]*title="experiments\/worktree-duel\/article\.md"/);

  // Primary review actions include Accept, Preview diff, and Request changes
  const allButtons = buttons(html);
  assert.ok(allButtons.includes('Accept'));
  assert.ok(allButtons.some((b) => b.startsWith('Preview diff')));
  assert.ok(allButtons.includes('Request changes'));

  // Delivered files section appears once (never duplicated across main canvas and right panel)
  assert.equal(html.match(/What it delivered/g)?.length, 1);
  // Single-claim container & cross-vendor orchestration pipeline track renders instead of a truncated single stone
  assert.doesNotMatch(html, /class="gp-stone"/);
  assert.match(html, /gp-track-card/);
  assert.match(html, /Workspace snapshot/);
  assert.match(html, /Isolated build.*Codex/s);
  assert.match(html, /Cross-vendor check.*Claude/s);
});

test('launch studio renders bespoke SVG Flow blueprint schematics and Claim DAG computes dependency edges, check meters, and cross-vendor handoffs', () => {
  const launchHtml = page(undefined);
  assert.match(launchHtml, /gp-blueprint-svg/);
  assert.match(launchHtml, /Isolated containers/);
  assert.match(launchHtml, /Cross-vendor check/);
  assert.match(launchHtml, /Premise probe/);

  const verifiedBudget = part('budget', [], {
    state: 'done',
    built: true,
    builtBy: 'codex',
    paths: ['apps/server/src/billing/budget.ts', 'apps/server/src/billing/ledger.ts'],
    verdicts: [{ check: 'promise', status: 'pass', evidence: 'Verified math.', by: 'claude' }],
  });
  const dagView = view({
    parts: [verifiedBudget, conference[1], conference[2], conference[3]],
    pastRuns: [
      {
        id: 'crun-prev',
        flowKey: 'autonomous-solve',
        flowName: 'Autonomous Deep Solve',
        status: 'accepted',
        promise: 'Phase 1',
        summary: 'Completed phase 1.',
        turnsUsed: 5,
        startedAt: at(0),
        finishedAt: at(10),
      },
    ],
  });
  const shape = shapeOf(dagView);
  assert.deepEqual(shape.edges, [
    { from: 'budget', to: 'tickets' },
    { from: 'budget', to: 'food' },
    { from: 'tickets', to: 'guide' },
    { from: 'food', to: 'guide' },
    { from: 'guide', to: 'whole', toCap: true },
  ]);
  const budgetBlock = shape.blocks.find((b) => b.id === 'budget')!;
  assert.equal(budgetBlock.agent, 'codex');
  assert.equal(budgetBlock.verifier, 'claude');
  assert.equal(budgetBlock.scopePath, 'apps/…/budget.ts');
  assert.equal(budgetBlock.extraPaths, 1);
  assert.equal(budgetBlock.checksPassed, 1);
  assert.equal(budgetBlock.checksTotal, 1);

  const dagHtml = page(dagView, { parts: { ...quiet, view: dagView, live: {}, error: '', retry() {}, selectRun() {} } });
  assert.match(dagHtml, /gp-horizon-bar/);
  assert.match(dagHtml, /gp-stone-handoff/);
  assert.match(dagHtml, /gp-check-meter/);
  assert.match(dagHtml, /Execution specs/);
});

test('single-block ready runs surface visual lineage, stopping point, open metric gap, and Request changes', () => {
  const starGoal = {
    ...goal,
    title: 'Reach 100 GitHub Stars',
    metricLabel: 'GitHub stars',
    baselineValue: '1',
    currentValue: '1',
    targetValue: '100',
    direction: 'higher',
  } as Goal;
  const readySingle = view({
    status: 'ready',
    parts: [],
    rows: [],
    done: 0,
    total: 0,
    working: 0,
    used: 2,
    limit: 12,
    asks: 1,
    flow: { id: 'hc', key: 'hill-climb', name: 'Metric Hill-Climb', gate: 'autonomous' },
    whole: part('whole', [], {
      title: 'Reach 100 GitHub Stars',
      state: 'done',
      built: true,
      builtBy: 'codex',
      report: 'Prepared an unpublished DEV Community article.\n\nMore details.',
      files: ['experiments/patch-review/README.md', 'experiments/patch-review/public/post.md'],
      history: [
        entry(0, 'Codex built the first experiment'),
        entry(2, 'Claude verified all checks', 'good'),
      ],
    }),
  });
  const html = page(readySingle, { goal: starGoal });
  assert.doesNotMatch(html, /gp-board-card/, 'single-block run leaves room for execution history');
  assert.match(html, /Stopped for review/);
  assert.match(html, /What has been done/);
  assert.match(html, /Current stopping point/);
  assert.match(html, /What needs to be done next/);
  assert.match(html, /GitHub stars.*1 → 100/s);
  assert.match(html, /Prepared an unpublished DEV Community article\./);
  assert.ok(buttons(html).includes('Accept'));
  assert.ok(buttons(html).includes('Request changes'));
  assert.doesNotMatch(html, /Open a part/, 'does not tell the user to open a part when there are no parts');
});
