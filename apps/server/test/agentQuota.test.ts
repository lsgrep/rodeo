import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agyQuota, claudeQuota, codexQuota } from '../src/services/agentQuota.js';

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
