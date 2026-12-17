import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluationState, type ExecutionPlan, type ProblemAttempt } from '@rodeo/protocol';
import { reviewExcerpt, reviewSteps, workPlanStatus } from '../src/components/workPlanSummary.ts';

function example(): ExecutionPlan {
  const at = '2026-01-01T00:00:00Z';
  const attempt: ProblemAttempt = {
    provider: 'codex',
    runId: 'run',
    sessionId: 'session',
    startedAt: at,
    direction: '',
    review: {
      reviewedAt: at,
      summary: 'Unverified',
      nextStep: 'Gather evidence',
      evidenceId: 'test',
      diffStat: '1 file',
      partial: true,
      checks: [
        { status: 'fail', evidence: 'Unexpected output' },
        { status: 'pass', evidence: 'OK' },
        { status: 'unknown', evidence: 'No trace' },
      ],
    },
  };
  return {
    projectId: 'test',
    id: 'a',
    revision: 1,
    title: 'Check result',
    repo: 'repo',
    prompt: 'Check counts',
    status: 'ready',
    latestResult: 'Agent finished',
    attempts: [attempt],
    plan: { title: 'Test', objective: 'Count', criteria: ['one', 'two', 'three'], approaches: [], steps: [] },
    contract: { baseCommit: 'commit', rules: [1, 2, 3].map(() => ({ stage: 'review', checks: [] })) },
  };
}

function status(p: ExecutionPlan, i = p.attempts.length - 1) {
  return workPlanStatus(p, i, evaluationState(p.contract, p.attempts[i], p.evidenceStale), false);
}

test('a finished agent with a failed or unverified criterion still needs a revision', () => {
  const p = example();
  assert.equal(status(p), 'Needs revision');
  p.attempts[0].review!.checks[0].status = 'pass';
  assert.equal(status(p), 'Needs revision');
  p.contract!.rules[2].stage = 'observe';
  assert.equal(status(p), 'Observations needed');
  p.contract!.rules[2].stage = 'review';
  p.attempts[0].review!.checks[2].status = 'pass';
  assert.equal(status(p), 'Ready to accept');
  p.evidenceStale = true;
  assert.equal(status(p), 'Review required');
  p.contract!.rules[0].checks.push('test');
  assert.equal(status(p), 'Recheck required');
});

test('earlier, accepted, active and superseded revisions take precedence over review text', () => {
  const p = example();
  p.attempts.push({ ...p.attempts[0], sessionId: 'next' });
  p.status = 'running';
  assert.equal(status(p, 0), 'Earlier revision');
  assert.equal(status(p), 'In progress');
  p.status = 'ready';
  p.originSuperseded = true;
  assert.equal(status(p), 'Plan superseded');
  p.acceptedAt = '2026-01-02';
  assert.equal(status(p), 'Accepted');
});

test('distinguishes missing work, pending checks and a pending review', () => {
  const p = example();
  delete p.attempts[0].review;
  assert.equal(status(p), 'Review required');
  p.contract!.rules[0].checks.push('test');
  assert.equal(status(p), 'Checks required');
  delete p.latestResult;
  assert.equal(status(p), 'Retry needed');
});

test('review excerpts fold at a sentence boundary and preserve all text', () => {
  const intro = 'First finding. '.repeat(14);
  const more = 'Unresolved qualification. '.repeat(8);
  const text = intro + more;
  const parts = reviewExcerpt(text);
  assert.equal(parts.length, 2);
  assert.equal(parts.join(''), text);
  assert.ok(parts[0].trim().endsWith('.'));
  assert.deepEqual(reviewExcerpt('Short verdict.'), ['Short verdict.']);
});

test('numbered steps preserve details and do not split decimals or prose', () => {
  assert.deepEqual(reviewSteps('1) Inspect v1.4. 2) Record observations. 3) Recheck.'), [
    'Inspect v1.4.',
    'Record observations.',
    'Recheck.',
  ]);
  assert.deepEqual(reviewSteps('1. First\n2. Second'), ['First', 'Second']);
  assert.deepEqual(reviewSteps('Check 1.5 and 2.0.'), ['Check 1.5 and 2.0.']);
  assert.deepEqual(reviewSteps('1) Check. 3) Recheck.'), ['1) Check. 3) Recheck.']);
  assert.deepEqual(reviewSteps('  '), []);
});
