import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProjectMcp } from '../src/components/ProjectMcp.tsx';
import type { ProjectMcpReport } from '@rodeo/protocol';

test('draft MCP preview is provider-specific and read-only, management shows running turns', () => {
  const report: ProjectMcpReport = {
    project: 'Storefront',
    revision: 'initial',
    servers: [
      { provider: 'codex', port: 3845, id: 'first' },
      { provider: 'claude', port: 8123, id: 'second' },
    ],
    running: [
      { provider: 'codex', port: 4444, id: 'removed', title: 'Existing review', sessionId: 'session' },
    ],
  };
  const render = (draftAgent?: string) =>
    renderToStaticMarkup(
      React.createElement(ProjectMcp, {
        draftAgent,
        report,
        target: '{}',
        disabled: false,
        refresh: () => {},
      })
    );
  assert.match(render('codex'), /127.0.0.1:3845/);
  assert.doesNotMatch(render('codex'), /8123|Remove|Review assignment|Existing review/);
  const manage = render();
  assert.match(manage, /Review assignment/);
  assert.match(manage, /Existing review/);
  assert.match(manage, /4444/);
  assert.match(manage, /8123/);
});
