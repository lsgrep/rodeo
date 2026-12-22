import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { agentNames, type TokenUsageHistory } from '@rodeo/protocol';
import { TokenUsage, UsageReport } from '../src/components/TokenUsage.tsx';
import { total, usageReport } from '../src/components/usageReport.ts';

const hourly = (n: number) => Array.from({ length: 24 }, (_, hour) => hour === 9 ? n : 0);
const history: TokenUsageHistory = {
  today: '2026-03-10', checkedAt: '2026-03-11T04:04:00Z', timeZone: 'America/Los_Angeles', partial: false,
  days: [
    { day: '2026-03-10', provider: 'codex', inputTokens: 90, cachedInputTokens: 60, outputTokens: 10, hourlyTokens: hourly(100) },
    { day: '2026-03-10', provider: 'claude', inputTokens: 12, cachedInputTokens: 2, outputTokens: 8, hourlyTokens: hourly(20) },
    { day: '2026-03-04', provider: 'agy', inputTokens: 10, cachedInputTokens: 6, outputTokens: 7, hourlyTokens: hourly(17) },
    { day: '2026-03-03', provider: 'codex', inputTokens: 50, cachedInputTokens: 20, outputTokens: 2, hourlyTokens: hourly(52) },
    { day: '2026-02-08', provider: 'agy', inputTokens: 30, cachedInputTokens: 0, outputTokens: 1, hourlyTokens: hourly(31) },
  ],
};

test('agent and date filters use inclusive host days and never add cache reads twice', () => {
  const today = usageReport(history, '1', 'all');
  assert.equal(today.days.length, 1);
  assert.equal(today.sum.inputTokens, 102);
  assert.equal(today.sum.cachedInputTokens, 62);
  assert.equal(today.sum.outputTokens, 18);
  assert.equal(today.byAgent.all, 120);
  const week = usageReport(history, '7', 'agy');
  assert.deepEqual(week.byAgent, { all: 137, agy: 17, codex: 100, claude: 20 });
  assert.deepEqual(week.days.map(([day]) => day), ['2026-03-04']);
  assert.equal(week.sum.inputTokens, 10);
  assert.equal(usageReport(history, '30', 'all').byAgent.all, 189);
  assert.equal(usageReport(history, 'all', 'all').byAgent.all, 220);
});

test('the daily graph preserves gaps and its agent stacks match the table', () => {
  const report = usageReport(history, '7', 'all');
  assert.deepEqual(report.periods.map(([, row]) => row.all), [17, 0, 0, 0, 0, 0, 120]);
  assert.equal(report.periods[0][0], '2026-03-04');
  assert.equal(report.periods.at(-1)?.[0], '2026-03-10');
  for (const [, row] of report.periods) assert.equal(row.claude + row.codex + row.agy, row.all);
  assert.equal(report.periods.reduce((sum, [, row]) => sum + row.all, 0), total(report.sum));
  const filtered = usageReport(history, '7', 'claude');
  assert.deepEqual(filtered.periods.map(([, row]) => row.all), [0, 0, 0, 0, 0, 0, 20]);
  assert.deepEqual(filtered.byAgent, report.byAgent);
});

test('Today and individual days show 24 host clock hours, including separate agent contributions', () => {
  const today = usageReport(history, '1', 'all');
  assert.equal(today.interval, 'hour');
  assert.equal(today.periods.length, 24);
  assert.deepEqual(today.periods[9], ['09:00', { all: 120, claude: 20, codex: 100, agy: 0 }]);
  assert.equal(today.periods.reduce((sum, [, row]) => sum + row.all, 0), total(today.sum));
  const selected = usageReport(history, { day: '2026-03-03', previous: '30' }, 'codex');
  assert.equal(selected.periods[9][1].all, 52);
  assert.equal(selected.days.length, 1);
});

test('long histories group by calendar month and drill down to the correct days', () => {
  const data: TokenUsageHistory = {
    ...history,
    days: [...history.days, { ...history.days[0], day: '2025-12-31' }],
  };
  const all = usageReport(data, 'all', 'all');
  assert.equal(all.interval, 'month');
  assert.deepEqual(all.periods.map(([day, row]) => [day, row.all]), [
    ['2025-12-01', 100], ['2026-01-01', 0], ['2026-02-01', 31], ['2026-03-01', 189],
  ]);
  const feb = usageReport(data, { month: '2026-02' }, 'all');
  assert.equal(feb.interval, 'day');
  assert.equal(feb.periods.length, 28);
  assert.equal(feb.byAgent.all, 31);
  assert.equal(feb.days.length, 1);
  const current = usageReport(data, { month: '2026-03' }, 'codex');
  assert.equal(current.periods.length, 10);
  assert.equal(current.byAgent.all, 189);
  assert.equal(total(current.sum), 152);
});

test('cost estimates follow agent and date filters and add up across months, days and hours', () => {
  const data: TokenUsageHistory = {
    ...history,
    days: [
      { ...history.days[0], hourlyTokens: hourly(75).map((n, i) => i === 12 ? 25 : n),
        hourlyCosts: { 9: { usd: 1, pricedTokens: 75 }, 12: { usd: 0.25, pricedTokens: 25 } } },
      { ...history.days[1], hourlyCosts: { 9: { usd: 0.5, pricedTokens: 20 } } },
      { ...history.days[2], day: '2025-12-31', hourlyCosts: { 9: { usd: 2, pricedTokens: 17 } } },
    ],
  };
  const all = usageReport(data, 'all', 'all');
  assert.deepEqual(all.sum.cost, { usd: 3.75, pricedTokens: 137 });
  assert.deepEqual(all.periods.map(([, row]) => row.cost?.usd), [2, undefined, undefined, 1.75]);
  const week = usageReport(data, '7', 'codex');
  assert.deepEqual(week.sum.cost, { usd: 1.25, pricedTokens: 100 });
  assert.deepEqual(week.days[0][1].cost, week.sum.cost);
  assert.deepEqual(week.periods.at(-1)?.[1].cost, week.sum.cost);
  const today = usageReport(data, '1', 'all');
  assert.deepEqual(today.periods[9][1].cost, { usd: 1.5, pricedTokens: 95 });
  assert.deepEqual(today.periods[12][1].cost, { usd: 0.25, pricedTokens: 25 });
  assert.deepEqual(today.sum.cost, all.days[0][1].cost);
});

test('Usage distinguishes partial, unavailable and sub-cent estimates without rounding each day', () => {
  const render = (days: TokenUsageHistory['days']) =>
    renderToStaticMarkup(React.createElement(UsageReport, { history: { ...history, days } }));
  const priced = { ...history.days[0], hourlyCosts: { 9: { usd: 0.006, pricedTokens: 100 } } };
  const html = render([priced, { ...priced, day: '2026-03-09' }, history.days[2]]);
  assert.match(html, /<strong>\$0\.01\*<\/strong> estimated cost/);
  assert.match(html, /Rates available for 92.2% of tokens/);
  assert.match(html, /<th scope="col">Estimated cost<\/th>/);
  assert.match(html, /<td>\$0\.01\*<\/td>/);
  assert.match(html, /<td>&lt;\$0\.01<\/td>/);
  assert.match(html, /aria-label="[^"]*Estimated cost &lt;\$0\.01"/);
  assert.match(html, /<td>—<\/td>/);
  assert.doesNotMatch(render([priced]), /Rates available/);
  const legacy = render(history.days);
  assert.match(legacy, /Pricing is unavailable/);
  assert.doesNotMatch(legacy, /\$0\.00|NaN/);
});

test('Usage shows exact totals, accessible charts, daily breakdown and a distinct empty state', () => {
  assert.match(renderToStaticMarkup(React.createElement(TokenUsage)), /Usage<\/h2>/);
  const render = (data: TokenUsageHistory) => renderToStaticMarkup(React.createElement(UsageReport, { history: data }));
  const html = render(history);
  assert.match(html, /All agents.*<strong>220<\/strong>/);
  assert.match(html, /aria-label="Daily token usage chart"/);
  assert.match(html, /aria-label="[^"]*120 tokens · Claude 20 · Codex 100/);
  assert.match(html, /Agent share/);
  assert.match(html, /stroke-dasharray/);
  assert.match(html, /America\/Los_Angeles/);
  assert.match(html, /<td>192<\/td><td>88<\/td><td>104<\/td><td>45.8%<\/td><td>28<\/td><td>220<\/td>/);
  assert.equal(html.match(/<time /g)?.length, 4);
  const empty = render({ ...history, days: [] });
  assert.match(empty, /No token usage reported/);
  assert.doesNotMatch(empty, /NaN|Infinity|stroke-dasharray/);
});

test('Usage pairs agent names with their icons, including agents without reports', () => {
  const render = (days: TokenUsageHistory['days']) =>
    renderToStaticMarkup(React.createElement(UsageReport, { history: { ...history, days } }));
  const html = render(history.days);
  for (const markup of [html, render([])]) {
    const legend = markup.match(/class="usage-legend".*?<\/div>/s)![0];
    for (const [id, name] of Object.entries(agentNames)) {
      const button = legend.split('</button>').find(part => part.includes(name))!;
      assert.match(button, /<svg [^>]*aria-hidden="true"/);
      assert.ok(button.includes(`var(--${id})`));
    }
  }
  const ring = html.match(/class="usage-ring".*?<\/div>/s)![0];
  assert.match(ring, /<svg [^>]*color:var\(--codex\).*Codex/);
  for (const section of ['ui-glyph', 'usage-history-title']) {
    const icons = html.split('class="' + section + '"')[1].split('All agents')[0];
    assert.equal(icons.match(/<svg /g)?.length, Object.keys(agentNames).length);
  }
});
