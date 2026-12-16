import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Routine } from '@rodeo/protocol';
import { RoutineTrigger, routineStatus } from '../src/components/RoutineTrigger.tsx';

function render(props: Partial<Routine>) {
  const routine = { title: 'Digest', enabled: true, ...props } as Routine;
  return renderToStaticMarkup(createElement(RoutineTrigger, { routine, toggle: async () => {} }));
}

test('only a scheduled routine with a valid cron has a switch beside its expression', () => {
  for (const triggerKind of ['manual', 'event', 'check'] as const) {
    assert.doesNotMatch(
      render({ triggerKind, cronExpr: '0 9 * * *' }),
      /switch|Schedule on|Schedule off/
    );
  }
  for (const cronExpr of [undefined, '', 'off', '90 55 * * *']) {
    assert.doesNotMatch(render({ triggerKind: 'schedule', cronExpr }), /switch|0 9 \* \* \*/);
  }
  const on = render({ triggerKind: 'schedule', cronExpr: '0 9 * * *', catchUpOnWake: true });
  assert.match(on, /0 9 \* \* \*/);
  assert.match(on, /role="switch".*aria-checked="true".*Schedule on/);
  const off = render({
    triggerKind: 'schedule',
    cronExpr: 'hourly',
    enabled: false,
    catchUpOnWake: true,
  });
  assert.match(off, /0 \* \* \* \*/);
  assert.match(off, /aria-checked="false".*Schedule off/);
  assert.doesNotMatch(off, /Catch up on wake/);
});

test('legacy switch text is hidden without losing outcomes or paused monitors', () => {
  const routine = { triggerKind: 'manual', runCount: 1, lastStatus: 'Armed' } as Routine;
  assert.equal(routineStatus(routine), null);
  assert.equal(routineStatus({ ...routine, lastStatus: 'Paused' }), null);
  assert.equal(routineStatus({ ...routine, lastStatus: 'Completed' }), 'Completed');
  assert.equal(
    routineStatus({ ...routine, triggerKind: 'event', enabled: false }),
    'Monitoring paused'
  );
});
