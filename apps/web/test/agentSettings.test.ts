import { QuotaUsage } from '../src/components/SystemOverview.tsx';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialAgents, type DashboardSnapshot } from '@rodeo/protocol';
import { AgentSettings } from '../src/components/AgentSettings.tsx';

test('Antigravity highlights the chosen model family without hiding the other quota', () => {
  const html = renderToStaticMarkup(
    React.createElement(QuotaUsage, {
      model: 'claude-opus-5-5-medium',
      quota: {
        provider: 'agy',
        checkedAt: '2026-12-15T01:00:00Z',
        groups: [
          { name: 'Gemini Models', windows: [{ label: 'Weekly', remainingPercent: 60 }] },
          { name: 'Claude and GPT models', windows: [{ label: 'Weekly', remainingPercent: 0 }] },
        ],
      },
    })
  );
  const [visible, extra] = html.split('<details');
  assert.match(visible, /Mac quota.*Claude and GPT.*0% left/);
  assert.match(extra, /Gemini Models.*60% left/);
});

test('agent cards show local defaults and quota without VM sign-in, even with an older snapshot', () => {
  const runtime = { installed: true, activeCount: 0, vmAuthConfigured: false };
  const snapshot = {
    agentDefaults: {
      ...initialAgents,
      provider: 'codex',
      codex: { model: 'my-model', effort: 'high' },
    },
    systemVersion: 3,
    runtimes: {
      claude: runtime,
      codex: { ...runtime, vmAuthConfigured: true },
      agy: { ...runtime, installed: false },
    },
  } as DashboardSnapshot;
  const html = renderToStaticMarkup(
    React.createElement(AgentSettings, {
      snapshot,
      revision: 0,
      refreshSnapshot: async () => {},
      children: (id) => 'limits-' + id,
    })
  );
  assert.doesNotMatch(html, /Apple VM|Connect in VM|vm-connection|Checking VM account/);
  assert.doesNotMatch(html, /type="radio"|Save defaults|Discard|<form/);
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  assert.match(html, /Use Codex by default" aria-pressed="true"/);
  assert.match(html, /Use Antigravity by default" aria-pressed="false" disabled/);
  assert.match(html, /aria-label="Codex model"[^>]*>.*?>my-model</);
  assert.match(html, /aria-label="Codex reasoning effort"[^>]*>.*?>High</);
  for (const id of ['claude', 'codex', 'agy']) {
    const card = html.split('<article').find((s) => s.includes('quota-' + id));
    assert.ok(card?.includes('limits-' + id));
    assert.equal(card?.match(/data-slot="(?:select|combobox)-trigger"/g)?.length, 2);
  }
});

test('quota cards keep secondary windows accessible and flag low balances in the closed summary', () => {
  const html = renderToStaticMarkup(
    React.createElement(QuotaUsage, {
      quota: {
        provider: 'codex',
        checkedAt: '2026-12-02T09:00:00Z',
        groups: [
          {
            name: 'Codex',
            windows: [
              { label: '5 hours', remainingPercent: 72 },
              { label: 'Weekly', remainingPercent: 22 },
            ],
          },
          {
            name: 'Extra',
            windows: [
              { label: 'Weekly', remainingPercent: 0 },
              { label: 'Daily', disabled: true },
              { label: 'Expired', remainingPercent: 9, resetsAt: '2020-01-01T00:00:00Z' },
            ],
          },
        ],
      },
    })
  );
  const [visible, extra] = html.split('<details');
  assert.equal(visible.match(/role="meter"/g)?.length, 2);
  assert.match(visible, /72% left/);
  assert.match(extra, /<summary>3 more limits.*Low quota.*<\/summary>/);
  assert.match(extra, /aria-valuenow="0"/);
  assert.match(extra, /Disabled/);
  assert.match(extra, /Awaiting reset/);
  assert.equal(extra.match(/role="meter"/g)?.length, 1);
});
