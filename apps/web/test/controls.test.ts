import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Picker, Segments, TickBox } from '../src/components/Controls.tsx';
import { api } from '../src/api.ts';

test('picker shows an explicit empty selection and switches to search for longer lists', () => {
  const options = [
    { value: '', label: 'All projects' },
    { value: 'one', label: 'First' },
  ];
  const props = { label: 'Project', value: '', options, onChange: () => {} };
  const short = renderToStaticMarkup(createElement(Picker, props));
  assert.match(short, /data-slot="select-trigger"/);
  assert.match(short, /aria-label="Project"/);
  assert.match(short, /All projects/);
  const long = renderToStaticMarkup(
    createElement(Picker, {
      ...props,
      value: 'one',
      options: [
        ...options,
        ...Array.from({ length: 10 }, (_, i) => ({ value: String(i), label: 'Item ' + i })),
      ],
    })
  );
  assert.match(long, /data-slot="combobox-trigger"/);
  assert.match(long, />First</);
  const empty = renderToStaticMarkup(createElement(Picker, { ...props, options: [] }));
  assert.match(empty, /<button[^>]*disabled/);
});

test('segmented controls expose one active choice and blocked files cannot be selected', () => {
  const group = renderToStaticMarkup(
    createElement(Segments, {
      label: 'Direction',
      value: 'higher',
      onChange: () => {},
      options: [
        { value: 'higher', label: 'Higher' },
        { value: 'lower', label: 'Lower' },
      ],
    })
  );
  assert.equal(group.match(/aria-pressed="true"/g)?.length, 1);
  assert.equal(group.match(/aria-pressed="false"/g)?.length, 1);
  const box = renderToStaticMarkup(
    createElement(TickBox, {
      label: 'Include file',
      checked: false,
      disabled: true,
      onChange: () => {},
    })
  );
  assert.match(box, /role="checkbox"/);
  assert.match(box, /aria-disabled="true"/);
});

test('bodyless deletion does not declare a JSON payload', async (t) => {
  const seen: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    seen.push(init);
    return Response.json({ ok: true });
  });
  await api.deleteRoutine('sample');
  await api.saveRoutine({ projectId: 'sample', title: 'New routine' });
  assert.equal(seen[0].method, 'DELETE');
  assert.equal(new Headers(seen[0].headers).has('content-type'), false);
  assert.equal(new Headers(seen[1].headers).get('content-type'), 'application/json');
});
