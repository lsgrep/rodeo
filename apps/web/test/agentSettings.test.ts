import { QuotaUsage } from '../src/components/SystemOverview.tsx';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialAgents, type DashboardSnapshot } from '@rodeo/protocol';
import { AgentSettings, VmConnection } from '../src/components/AgentSettings.tsx';
import { LaunchModelMenu, launchOptions } from '../src/components/LaunchOptions.tsx';

test('Apple VM settings show read-only readiness for a remote Mac', t => {
  const runtime = { installed: true, activeCount: 0, vmAuthConfigured: true };
  const snapshot = {
    systemVersion: 1,
    runtimes: { codex: runtime, claude: { ...runtime, vmAuthConfigured: false }, agy: runtime },
  } as DashboardSnapshot;
  const render = (hostname: string) => {
    const window = { location: { hostname }, sessionStorage: { getItem: () => 'local' } };
    Object.assign(globalThis, { window });
    return renderToStaticMarkup(React.createElement(AgentSettings, {
      snapshot, revision: 1, refreshSnapshot: async () => {}, children: () => null,
    }));
  };
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const remote = render('mac.remote.rdo.run');
  assert.equal(remote.match(/>Configured</g)?.length, 2);
  assert.equal(remote.match(/>Not ready</g)?.length, 1);
  assert.match(remote, /Manage VM accounts on the Mac running Rodeo/);
  assert.doesNotMatch(remote, /Checking VM account|Retrying|vm-actions/);
  const local = render('localhost');
  assert.match(local, /Checking VM account/);
  assert.doesNotMatch(local, /Manage VM accounts/);
});

test('Antigravity shows browser handoff and quota failure separately from sign-in failure', () => {
  const connection = (phase: 'finishing' | 'idle') => renderToStaticMarkup(
    React.createElement(VmConnection, {
      provider: 'agy',
      configured: false,
      state: { mode: 'profile', phase, ready: false, busy: phase !== 'idle', issue: 'quota' },
      onAction: async () => {},
    })
  );
  const pending = connection('finishing');
  assert.match(pending, /Finishing sign-in/);
  assert.doesNotMatch(pending, /Approve sign-in|Quota exhausted/);
  const limited = connection('idle');
  assert.match(limited, /Quota exhausted/);
  assert.match(limited, /Sign-in saved/);
  assert.match(limited, /Test connection/);
  assert.doesNotMatch(limited, /Reconnect|Approve sign-in/);
});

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

test('the agent header chooses a default, with model, effort and quota on each card', () => {
  const runtime = { installed: true, activeCount: 0 };
  const snapshot = {
    agentDefaults: {
      ...initialAgents,
      provider: 'codex',
      codex: { model: 'my-model', effort: 'high' },
    },
    systemVersion: 3,
    runtimes: { claude: runtime, codex: runtime, agy: { installed: false, activeCount: 0 } },
  } as DashboardSnapshot;
  const html = renderToStaticMarkup(
    React.createElement(AgentSettings, {
      snapshot,
      revision: 0,
      refreshSnapshot: async () => {},
      children: (id) => 'limits-' + id,
    })
  );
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

test('the Inbox composer shows the current model and effort and only keeps choices the agent supports', () => {
  const saved = { model: 'opus', effort: 'high' };
  assert.deepEqual(launchOptions('claude', saved), { model: '', effort: '' });
  assert.deepEqual(launchOptions('claude', saved, { model: 'opus', effort: 'high' }), { model: '', effort: '' });
  assert.deepEqual(launchOptions('claude', saved, { model: 'haiku', effort: 'max' }), { model: 'haiku', effort: 'max' });
  assert.deepEqual(launchOptions('claude', saved, { model: '', effort: 'ultra' }), { model: '', effort: '' });
  assert.deepEqual(launchOptions('codex', initialAgents.codex, { model: '', effort: 'ultra' }), { model: '', effort: 'ultra' });
  const agy = { model: 'gemini-4-neon-medium', effort: 'medium' };
  assert.deepEqual(launchOptions('agy', agy, { model: 'gemini-4-carbon-high', effort: 'low' }), {
    model: 'gemini-4-carbon-high',
    effort: '',
  });

  const render = (provider: 'claude' | 'agy', defaults: typeof saved, value: typeof saved) => renderToStaticMarkup(
    React.createElement(LaunchModelMenu, { provider, defaults, models: [], value, onChange: () => {} })
  );
  assert.match(render('claude', saved, { model: '', effort: '' }), />opus · High</);
  assert.match(render('claude', saved, { model: 'sonnet', effort: 'xhigh' }), />sonnet · Extra high</);
  assert.match(render('claude', { model: '', effort: '' }, { model: '', effort: '' }), />Default model</);
  const antigravity = render('agy', agy, { model: 'gemini-4-carbon-high', effort: '' });
  assert.match(antigravity, />gemini-4-carbon-high</);
  assert.match(antigravity, /aria-label="Antigravity model, currently gemini-4-carbon-high"/);
});

test('the chat menu shows CLI reports until the user overrides them', () => {
  const render = (model: string, effort: string) => renderToStaticMarkup(
    React.createElement(LaunchModelMenu, {
      provider: 'codex', defaults: initialAgents.codex, models: ['first', 'second'],
      reported: { model: 'first', effort: 'high' }, value: { model, effort }, onChange() {},
    })
  );
  assert.match(render('', ''), /currently first · High/);
  assert.match(render('second', 'xhigh'), /currently second · Extra high/);
});
