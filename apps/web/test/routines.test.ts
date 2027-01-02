import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxItem, Project, RoutineReading, RoutineView, RunRecord } from '@rodeo/protocol';
import { DeleteItem } from '../src/components/DeleteItem.tsx';
import { Routines } from '../src/components/Routines.tsx';

const now = new Date().toISOString();
const reading = (props: Partial<RoutineReading>): RoutineReading =>
  ({ id: 'e1', routineId: 'r1', status: 'ok', summary: '128 passed', createdAt: now, ...props });
const routine = (props: Partial<RoutineView>) =>
  ({
    id: 'r1', title: 'Tests', description: '', projectId: 'shop', shape: 'command', checkCommand: 'npm test', triggerKind: 'schedule',
    cronExpr: '0 9 * * 1-5', enabled: true, catchUpOnWake: true, provider: 'codex', onFail: 'agent', promptTemplate: 'Fix the tests',
    gateMode: 'worktree_inbox', workspaceMode: 'worktree', lastStatus: 'Ready', readings: [reading({})], ...props,
  }) as RoutineView;
const none = () => {};

function render(routines: RoutineView[], props: Partial<Parameters<typeof Routines>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(Routines, {
      routines, projects: [{ id: 'shop', name: 'Shop', emblem: 'generic', repos: [] } as unknown as Project], goals: [], runs: [], inbox: [],
      project: 'all', projectFilter: null, filter: 'all', setFilter: none, clearFilters: none, setOpen: none, create: none, edit: none,
      remove: async () => {}, openRun: none, refresh: async () => {}, notify: none, ...props,
    })
  );
}
const switches = (html: string) => html.match(/role="switch"[^>]*/g) ?? [];

test('only a routine that starts by itself has a switch', () => {
  assert.equal(switches(render([routine({ triggerKind: 'manual' })])).length, 0);
  for (const cronExpr of [undefined, '', 'off', '90 55 * * *'])
    assert.equal(switches(render([routine({ cronExpr })])).length, 0, cronExpr);
  const [on] = switches(render([routine({})]));
  assert.match(on, /aria-checked="true"/);
  assert.match(on, /aria-label="Run Tests automatically"/);
  assert.match(switches(render([routine({ enabled: false })]))[0], /aria-checked="false"/);
  assert.match(switches(render([routine({ triggerKind: 'event', shape: 'prompt' })]))[0], /aria-checked="true"/);
});

test('one list shows commands, metrics and agents, and a filter narrows it', () => {
  const all = [
    routine({ id: 'c', title: 'Tests' }),
    routine({ id: 'm', title: 'Numbers', shape: 'metrics', reportSources: ['ga4'], readings: [] }),
    routine({ id: 'a', title: 'Review', shape: 'blueprint', projectId: 'all', readings: [reading({ status: 'warn', summary: '' })] }),
  ];
  const ids = (html: string) => [...html.matchAll(/id="routines-(\w+)"/g)].map(([, id]) => id);
  assert.deepEqual(ids(render(all)), ['c', 'm', 'a']);
  assert.deepEqual(ids(render(all, { filter: 'metrics' })), ['m']);
  assert.deepEqual(ids(render(all, { project: 'help' })), ['a']);
  assert.match(render(all), /1 failing/);
  assert.doesNotMatch(render(all, { filter: 'agent' }), /Run all/);
  assert.match(render(all, { filter: 'command' }), /Run all/);
  assert.match(render(all, { filter: 'metrics', project: 'help' }), /No matching routines.*Clear filters/s);
  assert.match(render([]), /No routines yet/);
  assert.doesNotMatch(render([]), /Clear filters/);
});

test('a running routine cannot be started twice', () => {
  const run = (html: string) => html.match(/<button[^>]*aria-label="Run Tests now"[^>]*>/)?.[0] ?? '';
  assert.doesNotMatch(run(render([routine({})])), / disabled=/);
  const html = render([routine({ running: true })]);
  assert.match(run(html), / disabled=/);
  assert.match(html, /Running…/);
});

test('an open command shows what happens on failure, its results and their output', () => {
  const readings = Array.from({ length: 6 }, (_, i) =>
    reading({ id: 'e' + i, status: i ? 'ok' : 'warn', summary: 'result ' + i, rawOutput: 'result ' + i + '\nmore', runId: i ? undefined : 'fix' })
  );
  const runs = [{ id: 'fix', provider: 'codex', status: 'running' }] as RunRecord[];
  const html = render([routine({ readings })], { open: 'r1', runs });
  assert.match(html, /<b>If it fails<\/b> Fix the tests The diff goes to Inbox\./);
  assert.equal(html.match(/href="#runs\/fix"[^>]*>Codex is fixing it/g)?.length, 2);
  assert.match(html, /Show 2 more/);
  assert.doesNotMatch(html, /result 5/);
  // A link to an older result opens the whole list with its output.
  const linked = render([routine({ readings })], { open: 'r1', linked: 'e5' });
  assert.match(linked, /id="reports-e5"/);
  assert.match(linked, /<pre[^>]*>result 5\nmore<\/pre>/);
});

test('what an agent left in the Inbox is marked as waiting', () => {
  const agent = routine({ shape: 'prompt', readings: [reading({ runId: 'run', summary: 'Plan ready' })] });
  const inbox = [{ id: 'i1', runId: 'run' }] as InboxItem[];
  assert.match(render([agent], { inbox }), /yours.*Plan ready.*href="#inbox\/i1"[^>]*>Waiting in Inbox/s);
  assert.doesNotMatch(render([agent]), /Waiting in Inbox/);
  assert.match(render([agent], { open: 'r1' }), /href="#runs\/run"[^>]*>Open run/);
});

test('compact routine delete trigger exposes accessible label on routine cards', () => {
  const html = renderToStaticMarkup(
    createElement(DeleteItem, {
      kind: 'routine',
      compact: true,
      title: 'Digest',
      description: 'This routine will no longer be available for new runs.',
      remove: async () => {},
    })
  );
  assert.match(html, /class="[^"]*delete-trigger[^"]*"/);
  assert.match(html, /aria-label="Delete routine “Digest”"/);
  assert.doesNotMatch(html, />Delete</);
});
