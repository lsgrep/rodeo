import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { relocate, TransferDialog, WorkspaceTransfer } from '../src/components/WorkspaceTransfer.tsx';

test('moving a set of repositories keeps distinct subtrees and leaves registered checkouts alone', () => {
  const repos = ['/old/src/mobile/app', '/old/src/web/app', '/old/src/web/app/tools', '/old/keep']
    .map(source => ({ source, project: 'Example', existing: source === '/old/keep',
      destination: source.replace('/old', '/new') }));
  assert.deepEqual(relocate(repos, '~/code/'), [
    '~/code/mobile/app', '~/code/web/app', '~/code/web/app/tools', '/new/keep',
  ]);
  assert.deepEqual(relocate(repos, ''), repos.map(r => r.destination));
  assert.deepEqual(relocate(repos.slice(1, 3), '/work'), ['/work/app', '/work/app/tools']);
  assert.deepEqual(relocate([repos[0]], '/work'), ['/work/app']);
});

test('transfer is local-only and the export dialog describes sensitive history', () => {
  const props = { projectCount: 3, onImported: () => {} };
  assert.equal(renderToStaticMarkup(React.createElement(WorkspaceTransfer, props)), '');
  const html = renderToStaticMarkup(React.createElement(TransferDialog, { ...props, close: () => {} }));
  for (const term of ['Claude', 'Codex', 'Antigravity', '3 projects', 'Include run history', 'unencrypted',
    'Import', 'Create ZIP']) assert.ok(html.includes(term), term);
});
