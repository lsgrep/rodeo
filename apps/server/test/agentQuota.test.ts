import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyQuota, claudeQuota, codexQuota, readAgyQuota } from '../src/services/agentQuota.js';

test('Codex reports only available windows, using remaining rather than consumed quota', () => {
  const group = {
    primary: null,
    secondary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1800000000 },
  };
  const usage = codexQuota({
    rateLimits: group,
    rateLimitsByLimitId: { codex: group },
    account: 'private',
  });
  assert.deepEqual(usage.groups, [
    {
      name: 'Codex',
      windows: [
        { label: 'Weekly', remainingPercent: 99, resetsAt: new Date(1800000000000).toISOString() },
      ],
    },
  ]);
  assert.throws(() => codexQuota({ rateLimits: { primary: { usedPercent: 101 } } }));
});

test('Codex reports the credit balance once and keeps reset credits and blocked usage separate', () => {
  const group = { credits: { balance: '42.75', hasCredits: true, unlimited: false } };
  const usage = codexQuota({
    rateLimits: group,
    rateLimitsByLimitId: { codex: group, other: group },
    rateLimitResetCredits: { availableCount: 0, credits: [{ id: 'private' }] },
    ordinaryUsageAllowed: false,
  });
  assert.deepEqual(usage.credits, { balance: 42.75 });
  assert.equal(usage.resetCredits, 0);
  assert.match(usage.notice!, /blocked/);
  assert.doesNotMatch(JSON.stringify(usage), /private/);
});

test('Codex handles bucket-only, zero, unlimited, undisclosed and malformed balances', () => {
  const read = (credits: unknown) => codexQuota({
    rateLimits: { credits: null, primary: { usedPercent: 3 } },
    rateLimitsByLimitId: { codex: { credits, primary: { usedPercent: 3 } } },
    rateLimitResetCredits: { availableCount: -1 },
  });
  assert.deepEqual(read({ balance: '0', hasCredits: false }).credits, { balance: 0 });
  assert.equal(read({ unlimited: true, balance: '0' }).credits, 'unlimited');
  assert.equal(read({ hasCredits: true, balance: null }).credits, 'available');
  assert.equal(read({ hasCredits: false }).credits, 'none');
  for (const balance of [null, 'private', '', -1, Infinity]) {
    const usage = read({ balance });
    assert.equal(usage.credits, 'unavailable');
    assert.equal(usage.resetCredits, undefined);
    assert.equal(usage.groups[0].windows[0].remainingPercent, 97);
  }
});

test('Antigravity keeps model groups separate and distinguishes disabled, empty and missing windows', () => {
  const { groups } = agyQuota({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini',
            buckets: [
              { window: 'weekly', remaining_fraction: 0 },
              { window: '5h', remaining_fraction: 0.447, disabled: true },
            ],
          },
          {
            name: 'Others',
            buckets: [{ window: 'weekly' }, { window: '5h', remaining_fraction: 0.805 }],
          },
        ],
      },
    },
  });
  assert.equal(groups[0].windows[0].disabled, true);
  assert.deepEqual(
    groups.map((g) => g.windows.map((w) => w.remainingPercent)),
    [
      [undefined, 0],
      [80.5, undefined],
    ]
  );
});

test('Antigravity checks credits only after usage succeeds and keeps quota if credits fail', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-credits-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'agy');
  const groups = [{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.4 }] }];
  const fixture = (first: string, second: string) => writeFile(bin, `#!/bin/sh
echo "$*" >> "$0.log"
case "$*" in
  'usage --json') ${first} ;;
  '-p /credits --output-format json') ${second} ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  await fixture('exit 1', 'exit 1');
  await assert.rejects(readAgyQuota(bin));
  assert.equal(await readFile(bin + '.log', 'utf8'), 'usage --json\n');
  const report = `echo '${JSON.stringify({ command: { data: { groups } } })}'`;
  const credits = (remaining_credits: number, status = 'SUCCESS') => {
    const command = { name: 'credits', data: { remaining_credits, upgrade_uri: 'private' } };
    return `echo '${JSON.stringify({ status, command })}'`;
  };
  await fixture(report, credits(0));
  const quota = await readAgyQuota(bin);
  assert.deepEqual(quota.credits, { balance: 0 });
  assert.doesNotMatch(JSON.stringify(quota), /private/);
  for (const invalid of ['exit 1', 'echo invalid', credits(-1), credits(0, 'ERROR')]) {
    await fixture(report, invalid);
    const partial = await readAgyQuota(bin);
    assert.equal(partial.credits, 'unavailable');
    assert.equal(partial.groups[0].windows[0].remainingPercent, 40);
  }
});

test('Claude usage may be unavailable or contain per-model limits', () => {
  assert.equal(claudeQuota({ rate_limits: null }).groups.length, 0);
  const usage = claudeQuota({
    rate_limits: {
      five_hour: { utilization: 12 },
      seven_day: { utilization: 100 },
      seven_day_sonnet: { utilization: 0 },
    },
  });
  assert.deepEqual(
    usage.groups[0].windows.map((w) => w.remainingPercent),
    [88, 0, 100]
  );
});

test('Claude keeps actual credit balances separate from spending caps and respects minor units', () => {
  const usage = claudeQuota({
    rate_limits: {
      spend: { balance: { amount_minor: 125, currency: 'USD', exponent: 2 } },
      extra_usage: { is_enabled: true, used_credits: 390, monthly_limit: 5000, currency: 'USD' },
    },
  });
  assert.deepEqual(usage.credits, { balance: 1.25, currency: 'USD' });
  assert.deepEqual(usage.extraUsage, { used: 3.9, limit: 50, currency: 'USD' });
  assert.equal(usage.notice, undefined);
  const read = (extra_usage: unknown) => claudeQuota({
    rate_limits: { spend: { balance: null }, extra_usage, five_hour: { utilization: 20 } },
  });
  const noBalance = read({ is_enabled: true, used_credits: 0, monthly_limit: 5000 });
  assert.equal(noBalance.credits, 'unavailable');
  assert.deepEqual(noBalance.extraUsage, { used: 0, limit: 50, currency: 'USD' });
  assert.equal(read({ is_enabled: false }).extraUsage, 'disabled');
  assert.deepEqual(read({ is_enabled: true, used_credits: 240, currency: 'JPY' }).extraUsage,
    { used: 240, limit: undefined, currency: 'JPY' });
  const invalid = read({ is_enabled: true, used_credits: 9, currency: 'private' });
  assert.equal(invalid.extraUsage, undefined);
  assert.equal(invalid.groups[0].windows[0].remainingPercent, 80);
});
