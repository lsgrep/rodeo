import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorktreeRecipeEditor, WorktreeRetention } from '../src/components/ProjectWorktrees.tsx';

const repo = { repo: '/source', lockfile: 'pnpm-lock.yaml', install: 'pnpm install --frozen-lockfile' };

test('worktree setup is opt-in and previews the exact install before the custom steps', () => {
  const disabled = renderToStaticMarkup(createElement(WorktreeRecipeEditor, { project: 'one', repo }));
  assert.match(disabled, /Setup is off/);
  assert.doesNotMatch(disabled, /Save recipe/);
  const recipe = { install: repo.install, commands: ['pnpm generate', 'pnpm build'], variables: ['APP_TOKEN'] };
  const html = renderToStaticMarkup(createElement(WorktreeRecipeEditor, { project: 'one', repo: { ...repo, recipe } }));
  assert.match(html, /pnpm-lock.yaml/);
  assert.match(html, /Setup preview.*pnpm install --frozen-lockfile.*pnpm generate.*pnpm build.*Pass APP_TOKEN/s);
  assert.match(html, /Save recipe/);
});

test('a changed install command needs a new review', () => {
  const recipe = { install: 'npm ci', commands: [], variables: [] };
  const html = renderToStaticMarkup(createElement(WorktreeRecipeEditor, { project: 'one', repo: { ...repo, recipe } }));
  assert.match(html, /npm ci.*no longer matches.*Setup preview.*pnpm install --frozen-lockfile/s);
});

test('automatic cleanup shows the saved policy and explains the effect on existing sessions', () => {
  const render = (initial: null | 7 | 14 | 30) =>
    renderToStaticMarkup(createElement(WorktreeRetention, { project: 'one', initial }));
  assert.match(render(null), />Off</);
  assert.match(render(7), /existing checkouts.*can’t resume.*After 7 days/s);
  assert.match(render(30), /After 30 days/);
});
