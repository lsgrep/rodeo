import { QuotaUsage } from '../src/components/SystemOverview.tsx';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialAgents, type AgentQuota, type DashboardSnapshot } from '@rodeo/protocol';
import { AgentSettings, VmConnection } from '../src/components/AgentSettings.tsx';
import { LaunchModelMenu, launchOptions } from '../src/components/LaunchOptions.tsx';

test('remote agent settings show snapshot readiness and keep container sign-in on the host', (t) => {
  const runtime = { installed: true, activeCount: 0, vmAuthConfigured: true };
  const snapshot = {
    systemVersion: 1,
    runtimes: { claude: runtime, codex: runtime, agy: { ...runtime, vmAuthConfigured: false } },
  } as DashboardSnapshot;
  const render = (origin: string) => {
    Object.assign(globalThis, { window: { location: new URL(origin), sessionStorage: { getItem: () => 'token' } } });
    return renderToStaticMarkup(React.createElement(AgentSettings, {
      snapshot, revision: 0, refreshSnapshot: async () => {}, children: () => null,
    }));
  };
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  const remote = render('https://cedar-ridge.remote.rdo.run');
  const cards = remote.split('<article');
  assert.match(cards.find(card => card.includes('quota-claude'))!, />Configured<\/span>/);
  assert.match(cards.find(card => card.includes('quota-agy'))!, />Not ready<\/span>/);
  assert.match(remote, /Manage container sign-in on the host computer/);
  assert.doesNotMatch(remote, /Checking container account|Retrying|vm-actions/);
  assert.match(remote, /Use Claude by default/);

  const local = render('http://127.0.0.1:4310');
  assert.match(local, /Checking container account/);
  assert.doesNotMatch(local, /Manage container sign-in on the host computer/);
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
        credits: { balance: 2500 },
        groups: [
          { name: 'Gemini Models', windows: [{ label: 'Weekly', remainingPercent: 60 }] },
          { name: 'Claude and GPT models', windows: [{ label: 'Weekly', remainingPercent: 0 }] },
        ],
      },
    })
  );
  const [visible, extra] = html.split('<details');
  assert.ok(visible.includes('AI credits') && visible.includes((2500).toLocaleString() + ' left'));
  assert.doesNotMatch(extra, /AI credits/);
  assert.match(visible, /Host quota.*Claude and GPT.*0% left/);
  assert.match(extra, /Gemini Models.*60% left/);
});

function renderCredits(fields: Partial<AgentQuota>) {
  return renderToStaticMarkup(React.createElement(QuotaUsage, {
    quota: { provider: 'codex', checkedAt: '2026-12-15T01:00:00Z', groups: [], ...fields },
  }));
}

test('credit balances stay visible without meters and distinguish zero, unknown and unlimited', () => {
  const html = renderCredits({ credits: { balance: 0 }, resetCredits: 2 });
  assert.match(html, />Credits<.*>0 left<.*>Reset credits<.*>2 left</);
  assert.doesNotMatch(html, /meter|No limits/);
  assert.match(renderCredits({ credits: 'unlimited', resetCredits: 0 }), /Unlimited.*Reset credits.*0 left/);
  assert.match(renderCredits({ credits: 'unavailable' }), /Credits.*Not reported/);
  assert.doesNotMatch(renderCredits({ notice: 'CLI not installed.' }), /Credits|0 left/);
});

test('Claude shows actual credit amounts or a link to check, independently of extra usage', () => {
  const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  const html = renderCredits({
    provider: 'claude',
    credits: 'unavailable',
    extraUsage: { used: 3.9, limit: 50, currency: 'USD' },
  });
  assert.ok(html.includes('href="https://claude.ai/settings/usage"'));
  assert.ok(html.includes(money(3.9) + ' of ' + money(50) + ' used'));
  assert.doesNotMatch(html, /left|No limits/);
  const balance = renderCredits({
    provider: 'claude',
    credits: { balance: 1.25, currency: 'USD' },
    extraUsage: 'disabled',
  });
  assert.ok(balance.includes(money(1.25) + ' left'));
  assert.match(balance, /Extra usage.*Disabled/);
  assert.doesNotMatch(balance, /Check in Claude/);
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
