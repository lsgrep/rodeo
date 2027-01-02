import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildPipelinePreset, type AcpAgent, type SwarmMessage } from '@rodeo/protocol';
import { AcpSettings } from '../src/components/AcpSettings';
import { acpOptions, agentOptions } from '../src/components/Controls';
import { Transcript } from '../src/components/Transcript';

const agent: AcpAgent = {
  id: 'acp-local',
  implementation: 'Test 1',
  autonomyMode: 'supervised',
  protocolVersion: 1,
  loadSession: true,
  image: false,
  audio: false,
  embeddedContext: true,
};

test('ACP capability labels, image restrictions and pipeline names are independent of built-in defaults', () => {
  const html = renderToStaticMarkup(createElement(AcpSettings, { agents: [agent], refresh: async () => {} }));
  assert.match(html, /local \(ACP\)/);
  assert.match(html, /Test 1 · ACP v1 · supervised/);
  assert.match(html, /Text · Embedded context · Session loading/);
  assert.deepEqual(
    agentOptions.map((o) => o.value),
    ['claude', 'codex', 'agy']
  );
  const agents = [agent, { ...agent, id: 'acp-images' as const, image: true }];
  assert.equal(acpOptions(agents)[0].disabled, false);
  const [disabled, enabled] = acpOptions(agents, true);
  assert.equal(disabled.disabled, true);
  assert.match(disabled.detail!, /does not support image prompts/);
  assert.equal(enabled.disabled, false);
  const plan = buildPipelinePreset({
    pattern: 'compare',
    objective: 'review',
    contenders: agents.map((a) => a.id),
  });
  assert.deepEqual(
    plan.stages[0].tasks.map((t) => t.label),
    ['local (ACP) Contender', 'images (ACP) Contender']
  );
});

test('persisted ACP steps use the expandable transcript controls and respect Messages only', () => {
  const message: SwarmMessage = {
    id: 'a',
    targetId: 'solo-1',
    provider: agent.id,
    author: 'local (ACP)',
    text: 'Reviewed',
    createdAt: '2026-11-01T12:00:00Z',
    steps: [
      {
        index: 1,
        kind: 'tool_output',
        timestamp: '2026-11-01T12:00:00Z',
        title: 'Denied · edit',
        isError: true,
      },
    ],
  };
  const render = (mode: 'all' | 'messages') =>
    renderToStaticMarkup(
      createElement(Transcript, {
        messages: [message],
        mode,
        highlight: '',
      })
    );
  assert.match(render('all'), /Denied · edit/);
  assert.match(render('messages'), /Reviewed/);
  assert.doesNotMatch(render('messages'), /Denied|activity-toggle/);
});
