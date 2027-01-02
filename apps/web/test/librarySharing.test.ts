import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LibraryFilePreview } from '../src/components/AgentLibrary.tsx';

test('sharing preview identifies the checkout, shared skill directory and scripts as inert text', () => {
  const current = {
    planId: 'private-plan',
    id: 'source',
    label: 'Review',
    checkout: 'branch-a',
    destination: '.agents/skills/review',
    undo: false,
    files: [
      { name: 'SKILL.md', text: 'Use this skill', executable: false },
      { name: 'scripts/check.sh', text: '<script>example</script>', executable: true },
    ],
  };
  const render = (undo: boolean) =>
    renderToStaticMarkup(React.createElement(LibraryFilePreview, { current: { ...current, undo } }));
  const output = render(false);
  assert.match(output, /Codex · branch-a/);
  assert.match(output, /Other agents/);
  assert.match(output, /check.sh · executable/);
  assert.match(output, /&lt;script&gt;/);
  assert.doesNotMatch(output, /private-plan|<script>/);
  assert.match(render(true), /− SKILL.md/);
});
