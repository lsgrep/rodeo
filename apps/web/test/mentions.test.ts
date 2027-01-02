import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DashboardSnapshot } from '@rodeo/protocol';
import { mentionChoices, resolveMentions, searchMentions } from '../src/components/UpgradeMentions.tsx';
import { rankReferences, launchSelection } from '../src/components/useLaunchMentions';
import { mentionSegments } from '../src/components/MentionArtifacts.tsx';

const choices = mentionChoices({
  projects: [{ id: 'p', name: 'Atlas' }],
  goals: [
    { id: 'g1', projectId: 'p', title: 'Weekly sales' },
    { id: 'g2', projectId: 'p', title: 'Weekly sales' },
  ],
  routines: [
    { id: 'r', title: 'Review', projectId: 'all' },
    { id: 'c', title: 'Lint', projectId: 'p' },
  ],
  rules: [{ id: 's', title: 'Formatting', targetRepo: '/tmp/atlas' }],
} as DashboardSnapshot);

test('type matches precede project context and duplicate titles remain distinct', () => {
  assert.equal(searchMentions(choices, 'project')[0].kind, 'project');
  assert.equal(searchMentions(choices, 'mr review')[0].kind, 'mr_review');
  assert.equal(searchMentions(choices, 'PR review')[0].kind, 'mr_review');
  assert.equal(searchMentions(choices, 'correctness')[0].kind, 'mr_review');
  assert.equal(searchMentions(choices, 'atlas lint')[0].id, 'c');
  const [first, second] = searchMentions(choices, 'goal weekly');
  assert.notEqual(first.token, second.token);
  const request = resolveMentions('Update ' + second.token + ' and ' + second.token, choices, {
    kind: 'routine',
    id: 'r',
  });
  assert.deepEqual(
    request.selected.map((c) => c.id),
    ['g2', 'r']
  );
  assert.equal(request.unresolved, false);
  assert.equal(request.hasRequest, true);
});

test('broken and stale mentions block preview, email addresses are ordinary text', () => {
  for (const text of ['Update @', 'Update @goal', 'Update @[Goal · Gone]', 'Update [Goal · Gone]']) {
    assert.equal(resolveMentions(text, choices).unresolved, true);
  }
  assert.equal(resolveMentions('Update', choices, { kind: 'goal', id: 'missing' }).unresolved, true);
  assert.equal(resolveMentions('Use dev@example.com', choices).unresolved, false);
  assert.equal(resolveMentions(choices[0].token, choices).hasRequest, false);
});

test('Inbox presents a mix of types, prioritizes the chosen project and resolves repeated references once', () => {
  const run = {
    kind: 'run' as const,
    id: 'a',
    projectId: 'other',
    title: 'Weekly',
    context: 'Other',
    token: '@[Run · Weekly]',
  };
  const recent = {
    ...run,
    id: 'b',
    projectId: 'p',
    context: 'Atlas',
    title: 'Onboarding',
    token: '@[Run · Onboarding]',
  };
  const pipeline = { ...run, kind: 'pipeline' as const, id: 'p1', token: '@[Pipeline · Weekly]' };
  const rows = rankReferences([run, recent, pipeline, ...choices], 'p');
  assert.equal(rows[0].id, 'b');
  assert.notEqual(rows[1].kind, 'run');
  assert.equal(searchMentions(rows, 'session atlas')[0].id, 'b');
  assert.equal(searchMentions(rows, 'pipeline weekly')[0].id, 'p1');
  assert.deepEqual(searchMentions(rows, 'run weekly'), [run, pipeline]);
  assert.deepEqual(launchSelection('Use ' + run.token + ' and ' + run.token, rows).selected, [run]);
  assert.equal(launchSelection('Use @[Goal · Missing]', rows).unresolved, true);
  assert.equal(launchSelection('dev@example.com', rows).unresolved, false);
  assert.equal(launchSelection(run.token, rows).hasRequest, false);
});

test('only resolved references render as inline artifacts, everything else stays plain text', () => {
  const [goal] = choices;
  const text = 'Fix @[' + goal.token + ' then @[Goal · Gone] and ' + goal.token + goal.token;
  const segments = mentionSegments(text, [goal]);
  assert.equal(segments.map((s) => s.text).join(''), text);
  assert.deepEqual(
    segments.map((s) => !!s.ref),
    [false, true, false, true, true]
  );
  assert.deepEqual(mentionSegments('No refs', [goal]), [{ text: 'No refs' }]);
  assert.deepEqual(mentionSegments('', [goal]), []);
});
