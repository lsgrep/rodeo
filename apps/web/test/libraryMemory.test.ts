import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MemoryRevision } from '@rodeo/protocol';
import { DraftMemory, type DraftReview } from '../src/components/LibraryMemory';

test('draft context identifies each source and revision and reflects composer exclusions', () => {
  const rows = [
    { id: 'a', text: 'First record', scope: 'personal', version: 4, pinned: true, author: 'owner' },
    {
      id: 'b',
      text: 'Second record',
      scope: 'project',
      version: 3,
      pinned: false,
      author: 'agent',
      source: { runId: 'run-42' },
    },
  ] as MemoryRevision[];
  const review: DraftReview = {
    enabled: true,
    available: true,
    sending: false,
    rows,
    error: undefined,
    excluded: ['a'],
    onEnable() {},
    onExclude() {},
    onRefresh() {},
  };
  const render = (changes: Partial<DraftReview>) =>
    renderToStaticMarkup(createElement(DraftMemory, { review: { ...review, ...changes } }));
  const html = render({});
  assert.match(html, /Personal · Owner · v4 · Pinned/);
  assert.match(html, /Project · Agent · v3 · Source run run-42 · Task match/);
  assert.match(html, /aria-checked="false"/);
  assert.doesNotMatch(html, /Promote to instruction/);
  assert.doesNotMatch(render({ enabled: false }), /First record|Second record/);
  assert.doesNotMatch(render({ error: 'Unavailable' }), /First record|Second record/);
});
