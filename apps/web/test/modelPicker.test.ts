import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialAgents, type PipelineStage } from '@rodeo/protocol';
import { EffortGauge, ProviderGlyph, effortRank } from '../src/components/Icons.tsx';
import {
  LaunchModelMenu,
  PipelineAgentModelPicker,
  modelOptionSummary,
} from '../src/components/LaunchOptions.tsx';
import { TopologyInspector, type TopologyEditor } from '../src/components/TopologyInspector.tsx';

test('ProviderGlyph renders distinct vector brand marks and EffortGauge lights ascending bars', () => {
  const claude = renderToStaticMarkup(React.createElement(ProviderGlyph, { provider: 'claude', tinted: true }));
  const codex = renderToStaticMarkup(React.createElement(ProviderGlyph, { provider: 'codex', tinted: true }));
  const agy = renderToStaticMarkup(React.createElement(ProviderGlyph, { provider: 'agy', tinted: true }));
  const acp = renderToStaticMarkup(React.createElement(ProviderGlyph, { provider: 'acp-custom', tinted: true }));

  assert.match(claude, /<svg [^>]*color:var\(--claude\)/);
  assert.match(codex, /<svg [^>]*color:var\(--codex\)/);
  assert.match(agy, /<svg [^>]*color:var\(--agy\)/);
  assert.match(agy, /linearGradient/);
  assert.match(acp, /<svg [^>]*color:var\(--accent-bright\)/);
  assert.notEqual(claude, codex);
  assert.notEqual(codex, agy);

  assert.equal(effortRank('low'), 1);
  assert.equal(effortRank('medium'), 2);
  assert.equal(effortRank('high'), 3);
  assert.equal(effortRank('xhigh'), 4);
  assert.equal(effortRank('max'), 4);
  assert.equal(effortRank(''), 0);

  const highBars = renderToStaticMarkup(React.createElement(EffortGauge, { level: 'high' }));
  assert.equal(highBars.match(/fill-opacity="1"/g)?.length, 3);
  assert.equal(highBars.match(/fill-opacity="0.22"/g)?.length, 1);
});

test('LaunchModelMenu pairs brand glyph, effort gauge and override state consistently', () => {
  const defaults = { model: 'claude-sonnet-4-6', effort: 'medium' };
  const defaultTrigger = renderToStaticMarkup(
    React.createElement(LaunchModelMenu, {
      provider: 'claude',
      defaults,
      models: ['claude-sonnet-4-6', 'claude-opus-4-7'],
      value: { model: '', effort: '' },
      onChange: () => {},
    })
  );
  assert.match(defaultTrigger, /class="composer-model-trigger"/);
  assert.doesNotMatch(defaultTrigger, /data-override/);
  assert.match(defaultTrigger, /color:var\(--claude\)/);
  assert.match(defaultTrigger, />claude-sonnet-4-6 · Medium</);

  const overridden = renderToStaticMarkup(
    React.createElement(LaunchModelMenu, {
      provider: 'claude',
      defaults,
      models: ['claude-sonnet-4-6', 'claude-opus-4-7'],
      value: { model: 'claude-opus-4-7', effort: 'max' },
      onChange: () => {},
    })
  );
  assert.match(overridden, /data-override="true"/);
  assert.match(overridden, />claude-opus-4-7 · Max</);

  assert.deepEqual(
    modelOptionSummary('codex', { model: 'gpt-5.4', effort: 'medium' }, { model: '', effort: 'xhigh' }),
    { model: 'gpt-5.4', effort: 'Extra high', summary: 'gpt-5.4 · Extra high', hasOverride: true }
  );
});

test('PipelineAgentModelPicker unifies agent and model controls and hides model options for deferred or ACP agents', () => {
  const agentDefaults = {
    ...initialAgents,
    provider: 'claude' as const,
    claude: { model: 'claude-opus-4-7', effort: 'high' },
    codex: { model: 'gpt-5.4', effort: 'medium' },
  };

  const inlineBuiltIn = renderToStaticMarkup(
    React.createElement(PipelineAgentModelPicker, {
      label: 'Judge agent',
      provider: 'claude',
      agentDefaults,
      agentModels: { claude: ['claude-opus-4-7', 'claude-sonnet-4-6'] },
      options: { model: '', effort: 'max' },
      onProviderChange: () => {},
      onOptionsChange: () => {},
    })
  );
  assert.match(inlineBuiltIn, /class="pipeline-agent-control"[^>]*data-has-model="true"/);
  assert.match(inlineBuiltIn, />Claude</);
  assert.match(inlineBuiltIn, />claude-opus-4-7 · Max</);

  const inlineAcp = renderToStaticMarkup(
    React.createElement(PipelineAgentModelPicker, {
      label: 'Judge agent',
      provider: 'acp-local',
      providerChoices: [{ value: 'acp-local', label: 'Local ACP' }],
      agentDefaults,
      onProviderChange: () => {},
      onOptionsChange: () => {},
    })
  );
  assert.doesNotMatch(inlineAcp, /data-has-model|composer-model-trigger/);

  const judgeStage: PipelineStage = {
    id: 's2',
    title: '2. Blinded Judge',
    kind: 'judge',
    workspacePolicy: 'readonly',
    visibility: 'blinded_anonymized',
    gate: 'pause_before',
    continueRule: 'all_succeeded',
    status: 'pending',
    tasks: [
      {
        id: 't1',
        label: 'Codex Judge',
        provider: 'codex',
        agentOptions: { model: 'o3-pro', effort: 'xhigh' },
        instruction: 'Audit upstream diffs.',
        status: 'draft',
      },
    ],
  };
  const editor: TopologyEditor = {
    agentDefaults,
    agentModels: { codex: ['gpt-5.4', 'o3-pro'] },
    stages: [judgeStage],
    objective: 'Ship redesign',
    criteria: ['Consistent design language'],
    checks: [],
    availableChecks: [],
    briefLocked: false,
    setObjective: () => {},
    setCriteria: () => {},
    setChecks: () => {},
    updateStage: () => {},
    addTask: () => 't2',
    addStage: () => 's3',
    removeStage: () => {},
  };

  const inspectorHtml = renderToStaticMarkup(
    React.createElement(TopologyInspector, {
      editor,
      selection: { type: 'task', stageId: 's2', taskId: 't1' },
      select: () => {},
    })
  );
  assert.match(inspectorHtml, /Agent &amp; model/);
  assert.match(inspectorHtml, />Codex</);
  assert.match(inspectorHtml, />o3-pro · Extra high</);

  const deferredHtml = renderToStaticMarkup(
    React.createElement(TopologyInspector, {
      editor: {
        ...editor,
        stages: [
          {
            ...judgeStage,
            tasks: [{ ...judgeStage.tasks[0], provider: 'deferred', agentOptions: undefined }],
          },
        ],
      },
      selection: { type: 'task', stageId: 's2', taskId: 't1' },
      select: () => {},
    })
  );
  assert.match(deferredHtml, /Decide Judge Later/);
  assert.doesNotMatch(deferredHtml, /composer-model-trigger/);
});
