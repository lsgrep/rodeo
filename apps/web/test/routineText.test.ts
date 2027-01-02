import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InboxItem, RoutineReading, RoutineView, RunRecord } from '@rodeo/protocol';
import {
  failText,
  lastDays,
  nextStep,
  readSchedule,
  recentText,
  resultText,
  routineStatus,
  subtitle,
  whenText,
  writeSchedule,
} from '../src/components/routineText.ts';

const routine = (props: Partial<RoutineView>) =>
  ({ shape: 'command', triggerKind: 'schedule', enabled: true, provider: 'codex', readings: [], ...props }) as RoutineView;
const reading = (props: Partial<RoutineReading>) =>
  ({ id: 'r', routineId: 'x', status: 'ok', summary: '', createdAt: '', ...props }) as RoutineReading;

test('schedules read as words, and unusual ones as they were written', () => {
  for (const [cronExpr, text] of [
    ['0 * * * *', 'Hourly'],
    ['hourly', 'Hourly'],
    ['*/2 * * * *', 'Every 2 min'],
    ['* * * * *', 'Every 1 min'],
    ['every-30m', 'Every 30 min'],
    ['0 */4 * * *', 'Every 4 hours'],
    ['0 9 * * *', 'Daily 9:00'],
    ['5 17 * * 1-5', 'Weekdays 17:05'],
    ['0 9 * * 1', 'Mondays 9:00'],
    ['30 18 * * 5', 'Fridays 18:30'],
    ['0 8 * * 0', 'Sundays 8:00'],
    ['0 8 * * 7', 'Sundays 8:00'],
    // Fires at minute 0 and 45, not every 45 minutes.
    ['*/45 * * * *', '*/45 * * * *'],
    ['0 9,17 * * 1-5', '0 9,17 * * 1-5'],
    ['0 9 1 * *', '0 9 1 * *'],
    ['90 55 * * *', 'No valid schedule'],
    [undefined, 'No valid schedule'],
  ] as const)
    assert.equal(whenText(routine({ cronExpr })), text, cronExpr);
  assert.equal(whenText(routine({ triggerKind: 'manual', cronExpr: '0 9 * * *' })), 'By hand');
  assert.equal(whenText(routine({ triggerKind: 'event' })), 'When CI fails');
});

test('the form reads the common schedules and writes the same ones back', () => {
  for (const cron of ['0 * * * *', '0 9 * * *', '5 17 * * 1-5', '0 9 * * 1']) {
    const { every, time } = readSchedule(cron);
    assert.notEqual(every, 'custom');
    assert.equal(writeSchedule(every, time), cron);
  }
  assert.deepEqual(readSchedule('5 17 * * 1-5'), { every: 'weekdays', time: '17:05' });
  assert.equal(readSchedule('weekdays-09:00').every, 'weekdays');
  for (const cron of ['0 9 * * 5', '*/2 * * * *', '0 9 1 * *', '', undefined])
    assert.equal(readSchedule(cron).every, 'custom', cron);
});

test('a row says what the routine does and who hears about a failure', () => {
  assert.equal(subtitle(routine({ checkCommand: 'npm test' })), 'npm test');
  assert.equal(
    subtitle(routine({ shape: 'metrics', reportSources: ['supabase', 'ga4'] })),
    'Signups · Users and sessions'
  );
  assert.equal(subtitle(routine({ shape: 'blueprint', description: 'Raise answer quality' })), 'Raise answer quality');
  assert.equal(failText(routine({ onFail: 'agent' })), 'Codex');
  assert.equal(failText(routine({ onFail: 'inbox' })), 'Inbox');
  assert.equal(failText(routine({})), 'Inbox');
  assert.equal(failText(routine({ onFail: 'save' })), '');
  assert.equal(failText(routine({ shape: 'prompt', onFail: 'inbox' })), '');
});

const report = {
  startDate: '2026-12-15',
  endDate: '2026-12-21',
  totals: { signups: 12, visitors: 12431 },
  daily: { '2026-12-15': { visitors: 1700, signups: 1 }, '2026-12-16': { visitors: 1800 }, '2026-12-18': { visitors: 1650 } },
  notices: [],
};

test('a result shows the headline, the main number or what is missing', () => {
  assert.equal(resultText(routine({}), reading({ summary: '128 passed' })), '128 passed');
  assert.equal(resultText(routine({ shape: 'prompt' }), reading({})), 'Completed');
  assert.equal(resultText(routine({ shape: 'prompt' }), reading({ status: 'warn' })), 'Failed');
  const metrics = routine({ shape: 'metrics' });
  assert.equal(resultText(metrics, reading({ report, summary: 'long text' })), '12,431 users');
  assert.equal(resultText(metrics, reading({ report, status: 'warn', summary: 'GA4 unavailable' })), 'Incomplete');
  assert.equal(resultText(metrics, reading({ summary: '7 accounts' })), '7 accounts');
});

test('the small line needs at least two days of numbers', () => {
  assert.deepEqual(lastDays(report), { metric: 'visitors', points: [1700, 1800, 1650] });
  assert.equal(lastDays({ ...report, daily: { '2026-12-15': { visitors: 1700 } } }), undefined);
  assert.equal(lastDays(undefined), undefined);
});

test('recent results are counted for people who cannot see the marks', () => {
  const [ok, bad] = [reading({}), reading({ status: 'warn' })];
  assert.equal(recentText([ok, bad, ok]), '2 of the last 3 runs went well');
  assert.equal(recentText([]), '');
});

test('a result leads to the agent that is fixing it, then to what waits in the Inbox', () => {
  const failed = reading({ status: 'warn', runId: 'fix 1' });
  const run = { id: 'fix 1', provider: 'codex', status: 'running' } as RunRecord;
  const item = { id: 'i', runId: 'fix 1' } as InboxItem;
  const command = routine({});
  assert.deepEqual(nextStep(command, failed, [run], [item]), { text: 'Codex is fixing it', href: '#runs/fix%201' });
  const done = { ...run, status: 'completed' } as RunRecord;
  assert.deepEqual(nextStep(command, failed, [done], [item]), { text: 'Fix in Inbox', href: '#inbox/i' });
  assert.equal(nextStep(command, failed, [done], []), undefined);
  assert.equal(nextStep(command, reading({ status: 'warn' }), [run], [item]), undefined);
  // The run of an agent routine is the result itself.
  const agent = routine({ shape: 'prompt' });
  assert.deepEqual(nextStep(agent, reading({ runId: 'fix 1' }), [done], [item]), { text: 'Waiting in Inbox', href: '#inbox/i' });
  assert.equal(nextStep(agent, reading({ runId: 'fix 1' }), [done], []), undefined);
});

test('a CI routine says what it watches, without leftover switch text', () => {
  const ci = routine({ triggerKind: 'event', shape: 'prompt', lastStatus: 'Armed at #42' });
  assert.equal(routineStatus(ci), 'Watching from #42');
  assert.equal(routineStatus({ ...ci, lastStatus: 'Healthy · Checked #43' }), 'Healthy · Checked #43');
  assert.equal(routineStatus({ ...ci, enabled: false }), 'Monitoring paused');
  for (const lastStatus of ['Armed', 'Ready', 'Schedule on', 'Schedule off', 'Paused'])
    assert.equal(routineStatus({ ...ci, lastStatus }), '');
  assert.equal(routineStatus(routine({ lastStatus: 'Failed' })), '');
});
