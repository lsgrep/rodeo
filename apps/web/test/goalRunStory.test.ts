import { goalOverview, layoutGoalMap, runMap } from '../src/components/goalMap.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  goalWorkflows,
  type Decision,
  type Finding,
  type GoalCycle,
  type GoalDecisionStep,
  type GoalGraph,
  type GoalRanking,
} from '@rodeo/protocol';
import { itemHistory, runRail, runStory, runWork, type StoryContext } from '../src/components/goalRunStory.ts';

function at(day: number, minute: number) {
  return new Date(Date.UTC(2026, 11, day, 9, minute)).toISOString();
}
function step(time: string, move: GoalDecisionStep['move'], fields: Partial<GoalDecisionStep> = {}): GoalDecisionStep {
  return {
    kind: 'prioritize',
    move,
    at: time,
    gear: 'design',
    verdict: 'advance',
    subject: 'Subject',
    reason: 'Reason for ' + move,
    rule: 'Impact and effort',
    ...fields,
  };
}
function ranked(decisionIndex: number, time: string, outcome: GoalRanking['outcome']): GoalRanking {
  return {
    at: time,
    options: [
      { kind: 'investigate', title: 'Chosen', why: 'Best' },
      { kind: 'discover', title: 'Find more problems', why: 'Coverage' },
    ],
    selected: 0,
    decisionIndex,
    eventStart: 0,
    finishedAt: time,
    outcome,
  };
}
function finding(id: string, time: string, status: Finding['status'] = 'verified'): Finding {
  return {
    id,
    problemId: 'p1',
    investigationId: 'i',
    passId: id,
    observedAt: time,
    status,
    verdict: 'supported',
    answer: 'Answer ' + id,
    evidence: [],
    limitations: [],
  };
}
function logged(cycle: GoalCycle): Decision[] {
  return (cycle.decisions ?? []).map((d, i) => ({
    ...d,
    id: 'g/' + cycle.at + '/' + i,
    cycleAt: cycle.at,
    approachId: 'a',
    findingIds: d.findingIds ?? [],
  }));
}

// Run A discovers, investigates, prepares an action and lets the action produce evidence.
const runA: GoalCycle = {
  id: 'A',
  at: at(9, 0),
  workflow: goalWorkflows.Solutions,
  budget: { limit: 4, used: 4 },
  stoppedBy: 'budget',
  decisions: [
    step(at(9, 0), 'discover'),
    step(at(9, 5), 'investigate', { problemId: 'p1' }),
    step(at(9, 10), 'design', { findingIds: ['f1'], problemId: 'p1' }),
    step(at(9, 15), 'evaluate', { actionId: 'a1' }),
  ],
  rankings: [
    ranked(0, at(9, 1), { status: 'discovered', detail: 'Two ideas', ideas: ['Measure scroll depth', 'Test a reminder'] }),
    ranked(1, at(9, 6), { status: 'verified', detail: 'Blank page', problemId: 'p1', findingId: 'f1' }),
    ranked(2, at(9, 11), { status: 'review', detail: 'Three options', actionId: 'a1' }),
    ranked(3, at(9, 16), { status: 'verified', detail: 'Prototype fits', actionId: 'a1', findingId: 'f2' }),
  ],
  events: [{ at: at(9, 20), stage: 'finish', detail: 'Done' }],
};
// Run B does nothing new.
const runB: GoalCycle = {
  id: 'B',
  at: at(10, 0),
  workflow: goalWorkflows.Solutions,
  stoppedBy: 'waiting',
  decisions: [step(at(10, 0), undefined, { verdict: 'stop', reason: 'Waiting on you' })],
  events: [{ at: at(10, 1), stage: 'finish', detail: 'Nothing ready' }],
};
// Run C re-plans the action with the evidence it produced in run A.
const runC: GoalCycle = {
  id: 'C',
  at: at(11, 0),
  workflow: goalWorkflows.Solutions,
  budget: { limit: 4, used: 1 },
  decisions: [step(at(11, 0), 'revise', { actionId: 'a1', findingIds: ['f2'] })],
  rankings: [ranked(0, at(11, 1), { status: 'review', detail: 'Plan 2', actionId: 'a1' })],
  events: [],
};

const graph: GoalGraph = {
  goalId: 'g',
  runs: [runC, runB, runA].map((c) => ({ id: c.id!, at: c.at })),
  problems: [{ id: 'p1', projectId: 'x', goalId: 'g', title: 'Why no day-2 visits?', investigationIds: ['i'] }],
  investigations: [],
  findings: [finding('f1', at(9, 7)), finding('f2', at(9, 17))],
  actions: [
    {
      id: 'a1',
      projectId: 'x',
      goalId: 'g',
      title: 'Show saved memory',
      origin: { problemId: 'p1', passId: 'f1', title: 'Why no day-2 visits?', checkedAt: at(9, 7), verified: true },
      plans: [],
    },
  ],
  results: [],
  approaches: [],
  decisions: [...logged(runC), ...logged(runB), ...logged(runA)],
};
const context: StoryContext = {
  live: false,
  problems: [],
  actions: [],
  suggestions: [{ id: 's1', title: 'Measure scroll depth' }],
};

test('The rail lists runs oldest first, counts what each produced and marks quiet and live runs', () => {
  const rail = runRail(graph, 'C');
  assert.deepEqual(
    rail.map((r) => r.id),
    ['A', 'B', 'C']
  );
  assert.deepEqual(
    { moves: rail[0].moves, findings: rail[0].findings, discovered: rail[0].discovered, actionSteps: rail[0].actionSteps },
    { moves: 4, findings: 2, discovered: 1, actionSteps: 2 }
  );
  assert.equal(rail[0].quiet, false);
  assert.equal(rail[1].quiet, true);
  assert.equal(rail[2].live, true);
  assert.equal(rail[2].quiet, false);
});

test('A run reads Before → moves → After and links an output to a later move in the same run', () => {
  const story = runStory(runA, graph, context);
  assert.deepEqual(
    story.before.map((b) => b.key),
    ['b:goal', 'b:p1']
  );
  assert.deepEqual(
    story.moves.map((m) => m.title),
    ['Discover', 'Investigate', 'Prepare action', 'Review']
  );
  assert.deepEqual(
    story.moves[0].produced.map((p) => [p.title, p.tone, p.lane]),
    [
      ['Measure scroll depth', 'suggested', 'problem'],
      ['Test a reminder', 'done', 'problem'],
    ]
  );
  assert.deepEqual(story.moves[0].considered, ['Find more problems']);
  // The design move uses the finding the investigation just produced, not an earlier copy.
  assert.ok(story.edges.some((e) => e.from === 'b:p1' && e.to === 'm1:f1'));
  assert.ok(story.edges.some((e) => e.from === 'm1:f1' && e.to === 'm2:a1'));
  // An action that produces a finding is evidence flowing back, not a new question.
  const evidence = story.edges.find((e) => e.from === 'm2:a1' && e.to === 'm3:f2');
  assert.equal(evidence?.evidence, true);
});

test('Work carried between runs links back to where it came from and forward to where it is used', () => {
  const story = runStory(runC, graph, context);
  assert.deepEqual(
    story.before.map((b) => [b.key, b.from?.id]),
    [
      ['b:a1', 'A'],
      ['b:f2', 'A'],
    ]
  );
  const earlier = runStory(runA, graph, context);
  const carried = earlier.after.find((a) => a.id === 'f2');
  assert.equal(carried?.next?.id, 'C');
  // A pending suggestion stays open after the run that proposed it.
  assert.ok(earlier.after.some((a) => a.title === 'Measure scroll depth' && a.tone === 'suggested'));
  assert.ok(!earlier.after.some((a) => a.title === 'Test a reminder'));
});

// The decision log names an action only once it exists, so the move that
// created it is shown in that run's canvas rather than in the history.
test('An item’s history spans every run whose decisions used it', () => {
  const history = itemHistory('a1', graph);
  assert.deepEqual(
    history.map((h) => [h.runId, h.verb]),
    [
      ['A', 'Review'],
      ['C', 'Revise'],
    ]
  );
  assert.deepEqual(
    itemHistory('f2', graph).map((h) => [h.runId, h.verb]),
    [
      ['A', 'Recorded'],
      ['C', 'Revise'],
    ]
  );
});

test('An accepted idea is the problem it became, so later moves in the run link from it', () => {
  const cycle: GoalCycle = {
    id: 'D',
    at: at(12, 0),
    workflow: goalWorkflows.Solutions,
    decisions: [step(at(12, 0), 'discover'), step(at(12, 5), 'investigate', { problemId: 'p1' })],
    rankings: [
      ranked(0, at(12, 1), { status: 'discovered', detail: 'One idea', ideas: ['Why no day-2 visits?'] }),
      ranked(1, at(12, 6), { status: 'partial', detail: 'Some signal', problemId: 'p1', findingId: 'f1' }),
    ],
    events: [],
  };
  const story = runStory(cycle, graph, { ...context, goalTitle: 'Grow returning users' });
  assert.deepEqual(
    story.before.map((b) => [b.key, b.title]),
    [['b:goal', 'Grow returning users']]
  );
  assert.equal(story.moves[0].produced[0].key, 'm0:p1');
  assert.ok(story.edges.some((e) => e.from === 'm0:p1' && e.to === 'm1:f1'));
});

test('A single-question recheck reads like any other run: the problem it checked and what it found', () => {
  const cycle: GoalCycle = {
    id: 'R',
    at: at(13, 0),
    workflow: goalWorkflows.Solutions,
    problemId: 'p1',
    events: [
      { at: at(13, 0), stage: 'investigate', problemId: 'p1', detail: 'Checking' },
      { at: at(13, 9), stage: 'finish', detail: '1 checked · 0 verified · 1 unresolved' },
    ],
  };
  const recheck: GoalGraph = { ...graph, findings: [...graph.findings, finding('f9', at(13, 5), 'partial')] };
  const story = runStory(cycle, recheck, context);
  assert.deepEqual(
    story.moves.map((m) => [m.title, m.reason, m.trace]),
    [['Recheck', '1 checked · 0 verified · 1 unresolved', undefined]]
  );
  assert.deepEqual(
    story.moves[0].produced.map((p) => [p.key, p.tone]),
    [['m0:f9', 'review']]
  );
  assert.ok(story.edges.some((e) => e.from === 'b:p1' && e.to === 'm0:f9'));
});

test('run work deduplicates references and keeps outcomes separate across runs', () => {
  const first = runWork(runA, graph);
  assert.deepEqual(
    first.Problems.map((p) => p.id),
    ['p1']
  );
  assert.deepEqual(
    first.Actions.map((a) => a.id),
    ['a1']
  );
  assert.equal(first.Actions[0].detail, 'Prototype fits');
  assert.deepEqual(runWork(runB, graph), { Problems: [], Actions: [], Results: [] });
  const later = runWork(runC, graph);
  assert.equal(later.Actions[0].detail, 'Plan 2');
  assert.deepEqual(later.Problems, []);
});

test('rechecks, event-only links and new actions are scoped to the run that recorded them', () => {
  const cycle: GoalCycle = {
    at: at(12, 0),
    workflow: goalWorkflows.Solutions,
    problemId: 'p1',
    events: [{ at: at(12, 1), stage: 'pause', resultId: 'removed', detail: 'Review the result' }],
    rankings: [
      {
        ...ranked(0, at(12, 1), { status: 'review', detail: 'Draft', actionId: 'a1' }),
        options: [{ kind: 'investigate', title: 'Alternative', why: 'Other', problemId: 'not-picked' }],
      },
      { ...ranked(1, at(12, 2), { status: 'review', detail: 'Old', actionId: 'stale' }), superseded: true },
    ],
  };
  const work = runWork(cycle, graph);
  assert.deepEqual(
    work.Problems.map((p) => p.id),
    ['p1']
  );
  assert.deepEqual(
    work.Actions.map((a) => a.destination),
    ['a1']
  );
  assert.equal(work.Results[0].id, 'removed');
  assert.equal(work.Results[0].destination, undefined);
});

test('the map groups outputs by move, connects consumers and preserves carry-over', () => {
  const map = runMap('Retention', runStory(runA, graph, context));
  assert.equal(map.cards[0].id, 'goal');
  assert.equal(map.cards.find((c) => c.id === 'move-0')?.rows.length, 2);
  assert.equal(map.cards.find((c) => c.id === 'move-1')?.rows[0].text, graph.findings[0].answer);
  assert.equal(map.cards.find((c) => c.id === 'a:f2')?.message, graph.findings[1].answer);
  assert.ok(map.links.some((l) => l.source === 'move-1' && l.target === 'move-2'));
  assert.ok(map.links.some((l) => l.source === 'move-3' && l.target === 'a:f2' && l.dashed));
  const { boxes, edges } = layoutGoalMap(map);
  for (const edge of edges) {
    const a = boxes.find((box) => box.id === edge.source)!;
    const b = boxes.find((box) => box.id === edge.target)!;
    assert.ok(a.x + a.width < b.x, 'dependencies run left to right');
  }
  for (const a of boxes) {
    for (const b of boxes) {
      if (a !== b && a.x === b.x && a.y <= b.y) assert.ok(a.y + a.height < b.y, 'cards have room for every output');
    }
  }
});

test('the map leaves room for full messages when a card grows after measurement', () => {
  const map = runMap('Retention', runStory(runC, graph, context));
  const heights = new Map([['b:a1', 360], ['b:f2', 512]]);
  const { boxes } = layoutGoalMap(map, heights);
  const inputs = boxes.filter((box) => heights.has(box.id)).sort((a, b) => a.y - b.y);
  assert.equal(inputs.length, 2);
  for (const box of inputs) assert.equal(box.height, heights.get(box.id));
  assert.equal(inputs[0].x, inputs[1].x);
  assert.ok(inputs[0].y + inputs[0].height < inputs[1].y);
});

test('two inputs converge on a move and a live move stays connected before an outcome arrives', () => {
  const map = runMap('Retention', runStory(runC, graph, context));
  assert.deepEqual(map.links.filter((l) => l.target === 'move-0').map((l) => l.source), ['b:a1', 'b:f2']);
  const live = runStory({ ...runC, problemId: 'p1', decisions: [], rankings: [] }, graph, { ...context, live: true });
  const recheck = runMap('Retention', live);
  assert.equal(live.moves[0].produced.length, 0);
  assert.ok(recheck.links.some((l) => l.source === 'b:p1' && l.target === 'move-0'));
  assert.equal(recheck.cards.find((c) => c.id === 'move-0')?.tone, 'live');
  assert.deepEqual(runMap('Retention', runStory(runB, graph, context)).cards.map((c) => c.id), ['goal']);
});

test('the overview preserves pinned evidence, including when an older check is hidden', () => {
  const reason = 'We need another week of data to compare returning visitors.';
  const answer = 'The experiment increased first visits but very few players returned. ' +
    'We still need to measure what happens after players reach the second chapter.';
  const history = {
    ...graph,
    problems: [{ ...graph.problems[0], investigationIds: ['i', 'other', 'latest'] }],
    investigations: ['i', 'other', 'latest'].map((id, i) => ({
      id, problemId: 'p1', startedAt: at(9, i), lastCheckedAt: at(9, i),
      reason: id === 'i' ? reason : undefined,
      status: 'ready' as const, passIds: [id], findingIds: ['f' + i],
    })),
    findings: ['i', 'other', 'latest'].map((id, i) => ({ ...finding('f' + i, at(9, i)), investigationId: id, answer })),
    actions: [{ ...graph.actions[0], plans: [{ id: 'plan', findingIds: ['f0'], executionPlanIds: [] }] }],
  };
  const overview = (showHistory: boolean) => goalOverview({
    history, showHistory, results: [], suggestions: [],
    goal: {
      id: 'g', projectId: 'x', title: 'Retention', brief: '', status: 'active',
      metricLabel: 'Retention', targetValue: '30%', baselineValue: '20%', direction: 'higher',
      currentValue: '22%', trendPoints: [], progressPct: 20, checklist: [], links: [], ledger: [],
      createdAt: at(9, 0), updatedAt: at(9, 8),
    },
    problems: [{ ...history.problems[0], revision: 1, state: 'Working' }],
    actions: [{
      id: 'a1', projectId: 'x', revision: 1, plans: [], title: 'Change', actionOrigin: graph.actions[0].origin,
      actionState: { phase: 'planning', status: 'running', total: 1, completed: 0, inconclusive: 0, label: 'Planning' },
    }],
  });
  const current = overview(false);
  assert.equal(current.cards.find((c) => c.id === 'inv-i')?.message, reason);
  assert.equal(current.cards.find((c) => c.id === 'inv-latest')?.message, graph.problems[0].title);
  assert.equal(current.cards.find((c) => c.id === 'finding-f0')?.message, answer);
  assert.equal(current.cards.find((c) => c.id === 'act-a1')?.message, 'Change');
  assert.ok(current.links.some((l) => l.source === 'finding-f0' && l.target === 'act-a1'));
  assert.ok(!current.links.some((l) => l.source === 'finding-f2' && l.target === 'act-a1'));
  assert.ok(current.cards.some((c) => c.id === 'inv-latest'));
  assert.ok(!current.cards.some((c) => c.id === 'inv-other'));
  assert.ok(overview(true).cards.some((c) => c.id === 'inv-other'));
});
