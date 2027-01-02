import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Project, Routine } from '@rodeo/protocol';
import {
  draftedForm,
  emptyBlueprint,
  emptyForm,
  isComplete,
  routineBody,
  routineForm,
  seededForm,
  type RoutineForm,
} from '../src/components/routineForm.ts';

const projects = [
  { id: 'shop', name: 'Shop', primaryRepo: '/work/shop', repos: ['/work/shop', '/work/shop-api'] },
  { id: 'help', name: 'Help center', primaryRepo: '/work/help', repos: ['/work/help'] },
] as Project[];
const form = (props: Partial<RoutineForm> = {}): RoutineForm => ({ ...emptyForm('shop', 'codex'), title: 'Tests', ...props });
const saved = (props: Partial<Routine>) =>
  ({
    id: 'r1', projectId: 'shop', title: 'Tests', description: 'Runs every test', triggerKind: 'schedule', cronExpr: '0 9 * * 1-5',
    catchUpOnWake: true, shape: 'command', checkCommand: 'npm test', provider: 'codex', workspaceMode: 'worktree',
    gateMode: 'worktree_inbox', promptTemplate: '', targetRepo: '/work/shop', enabled: true, ...props,
  }) as Routine;

test('each kind asks only for what it needs', () => {
  assert.equal(isComplete(form()), false);
  assert.equal(isComplete(form({ command: 'npm test' })), true);
  assert.equal(isComplete(form({ command: 'npm test', title: ' ' })), false);
  assert.equal(isComplete(form({ does: 'metrics', command: 'npm test' })), false);
  assert.equal(isComplete(form({ does: 'metrics', sources: ['ga4'] })), true);
  assert.equal(isComplete(form({ does: 'metrics', sources: ['ga4'], project: 'all' })), false);
  assert.equal(isComplete(form({ does: 'agent' })), false);
  assert.equal(isComplete(form({ does: 'agent', prompt: 'Review' })), true);
  // An agent that is asked about a failure has an instruction of its own to fall back on.
  assert.equal(isComplete(form({ command: 'npm test', onFail: 'agent' })), true);
  for (const time of ['', '25:00']) assert.equal(isComplete(form({ command: 'npm test', time })), false);
  assert.equal(isComplete(form({ command: 'npm test', every: 'custom', cron: '0 9 * *' })), false);
  assert.equal(isComplete(form({ command: 'npm test', when: 'manual', time: '' })), true);
});

test('metrics can run on a schedule', () => {
  const body = routineBody(form({ does: 'metrics', sources: ['supabase', 'ga4'], every: 'weekly' }), projects);
  assert.equal(body.shape, 'metrics');
  assert.equal(body.cronExpr, '0 9 * * 1');
  assert.deepEqual(body.reportSources, ['supabase', 'ga4']);
  assert.equal(body.onFail, 'inbox');
  assert.equal(body.checkCommand, undefined);
  assert.equal(body.targetRepo, '/work/shop');
});

test('an instruction for one job never becomes the instruction for another', () => {
  const review = routineForm(saved({ shape: 'prompt', checkCommand: undefined, promptTemplate: 'Review open pull requests' }));
  const command = routineBody({ ...review, does: 'command', command: 'npm test', onFail: 'agent' }, projects);
  assert.equal(command.promptTemplate, '');
  const fixing = routineForm(saved({ onFail: 'agent', promptTemplate: 'Fix the tests' }));
  assert.equal(fixing.fix, 'Fix the tests');
  assert.equal(isComplete({ ...fixing, does: 'agent' }), false);
  // Switching the agent off for a while keeps what it was told.
  assert.equal(routineBody({ ...fixing, onFail: 'save' }, projects).promptTemplate, 'Fix the tests');
});

test('saving without a change changes nothing', () => {
  for (const routine of [
    saved({ onFail: 'agent', promptTemplate: 'Fix the tests', goalId: 'g1' }),
    saved({ shape: 'metrics', checkCommand: undefined, reportSources: ['ga4'], onFail: 'save', triggerKind: 'manual', cronExpr: undefined }),
    saved({ shape: 'prompt', checkCommand: undefined, promptTemplate: 'Review', triggerKind: 'event', cronExpr: undefined }),
    saved({ cronExpr: '*/5 * * * *', targetRepo: '/elsewhere' }),
    saved({ shape: 'blueprint', checkCommand: undefined, promptTemplate: 'compiled', blueprint: { ...emptyBlueprint, objective: 'Raise quality' } }),
  ]) {
    const { description, ...body } = routineBody(routineForm(routine), projects, routine);
    assert.equal(description, undefined);
    for (const [name, value] of Object.entries(body)) {
      if (value === undefined || (name === 'onFail' && !routine.onFail)) continue;
      if (name === 'promptTemplate' && routine.shape === 'blueprint') continue;
      assert.deepEqual(value, routine[name as keyof Routine] ?? '', routine.shape + ' ' + name);
    }
  }
});

test('a new command or instruction renews the description', () => {
  const routine = saved({});
  const next = routineBody({ ...routineForm(routine), command: 'npm run lint' }, projects, routine);
  assert.equal(next.description, 'npm run lint');
  assert.equal(routineBody(form({ does: 'agent', prompt: 'x'.repeat(300) }), projects).description.length, 180);
});

test('what starts to run by itself starts switched on', () => {
  const routine = saved({ triggerKind: 'manual', cronExpr: undefined, enabled: false });
  assert.equal(routineBody({ ...routineForm(routine), when: 'schedule' }, projects, routine).enabled, true);
  assert.equal(routineBody(routineForm(routine), projects, routine).enabled, undefined);
  const paused = saved({ enabled: false });
  assert.equal(routineBody({ ...routineForm(paused), time: '10:00' }, projects, paused).enabled, undefined);
});

test('a described routine fills in the form, which stays editable', () => {
  const filled = draftedForm(form({ project: 'help' }), {
    kind: 'routine', title: 'Broken links', shape: 'command', triggerKind: 'schedule', cronExpr: '0 9 * * 1', catchUpOnWake: true,
    checkCommand: 'npm run test:links', onFail: 'agent', provider: 'codex', promptTemplate: 'Fix the broken links.',
  });
  assert.equal(filled.project, 'help');
  assert.deepEqual([filled.every, filled.time], ['weekly', '09:00']);
  assert.deepEqual([filled.fix, filled.prompt], ['Fix the broken links.', '']);
  assert.equal(isComplete(filled), true);
  const review = draftedForm(filled, {
    kind: 'routine', title: 'Review', shape: 'prompt', triggerKind: 'event', catchUpOnWake: true, provider: 'claude', promptTemplate: 'Fix it',
  });
  assert.deepEqual([review.does, review.command, review.prompt, review.fix], ['agent', '', 'Fix it', '']);
});

test('a run becomes a routine in its own project and repository, by hand', () => {
  const seed = { title: 'Review the API '.repeat(8), prompt: 'Review the API', repoPath: '/work/shop-api/src' };
  const seeded = seededForm(seed, projects, emptyForm('help', 'claude'));
  assert.deepEqual([seeded.project, seeded.repo, seeded.when, seeded.does], ['shop', '/work/shop-api', 'manual', 'agent']);
  assert.ok(seeded.title.length <= 60);
  assert.equal(seededForm({ ...seed, repoPath: '/work/shopping' }, projects, emptyForm('help', 'claude')).project, 'help');
});
