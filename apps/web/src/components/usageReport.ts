import { agentNames, type ProviderId, type TokenCost, type TokenCounts, type TokenUsageHistory } from '@rodeo/protocol';

export const ranges = [
  { value: '1', label: 'Today' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'all', label: 'All time' },
] as const;

type DateRange = typeof ranges[number]['value'] | { month: string };
export type UsageRange = DateRange | { day: string; previous: DateRange };
export type Agent = 'all' | ProviderId;
export const agents = Object.keys(agentNames) as ProviderId[];
export const total = (counts: TokenCounts) => counts.inputTokens + counts.outputTokens;

export type Totals = Record<Agent, number> & { cost?: TokenCost };
const agentTotals = (): Totals => ({ all: 0, claude: 0, codex: 0, agy: 0 });
const emptyRow = () => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, ...agentTotals() });

function add(row: Totals, provider: ProviderId, tokens: number, cost?: TokenCost) {
  row[provider] += tokens;
  row.all += tokens;
  if (cost?.pricedTokens) {
    const sum = row.cost ??= { usd: 0, pricedTokens: 0 };
    sum.usd += cost.usd;
    sum.pricedTokens += cost.pricedTokens;
  }
}

// Host calendar dates are already localized. UTC arithmetic keeps the same
// boundaries when the viewer is remote or a clock changes during the range.
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function bounds(history: TokenUsageHistory, range: UsageRange) {
  const to = history.today;
  if (typeof range === 'object') {
    if ('day' in range) return { from: range.day, to: range.day };
    const from = range.month + '-01';
    const end = new Date(from);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    return { from, to: isoDay(end) < to ? isoDay(end) : to };
  }
  if (range === 'all') {
    const from = history.days.reduce((first, { day }) => day < first ? day : first, to);
    return { from, to };
  }
  const start = new Date(to);
  start.setUTCDate(start.getUTCDate() - Number(range) + 1);
  return { from: isoDay(start), to };
}

export function usageReport(history: TokenUsageHistory, range: UsageRange, agent: Agent) {
  const { from, to } = bounds(history, range);
  const interval = from === to ? 'hour' : Date.parse(to) - Date.parse(from) >= 60 * 86400000 ? 'month' : 'day';
  const byAgent = agentTotals();
  const days = new Map<string, ReturnType<typeof emptyRow>>();
  const sum = emptyRow();

  // Keep gaps on the time axis. The table only lists days with a report.
  const periods = new Map<string, Totals>();
  if (interval === 'hour') {
    for (let h = 0; h < 24; h++) periods.set(String(h).padStart(2, '0') + ':00', agentTotals());
  } else {
    const date = new Date(from);
    if (interval === 'month') date.setUTCDate(1);
    while (isoDay(date) <= to) {
      periods.set(isoDay(date), agentTotals());
      if (interval === 'month') date.setUTCMonth(date.getUTCMonth() + 1);
      else date.setUTCDate(date.getUTCDate() + 1);
    }
  }
  for (const counts of history.days) {
    const { day, provider, hourlyCosts } = counts;
    if (day < from || day > to) continue;
    add(byAgent, provider, total(counts));
    if (agent !== 'all' && agent !== provider) continue;
    const dailyCost = { usd: 0, pricedTokens: 0 };
    for (const cost of Object.values(hourlyCosts ?? {})) {
      if (!cost) continue;
      dailyCost.usd += cost.usd;
      dailyCost.pricedTokens += cost.pricedTokens;
    }
    const row = days.get(day) ?? emptyRow();
    for (const target of [sum, row]) {
      target.inputTokens += counts.inputTokens;
      target.cachedInputTokens += counts.cachedInputTokens;
      target.outputTokens += counts.outputTokens;
      add(target, provider, total(counts), dailyCost);
    }
    days.set(day, row);
    if (interval === 'hour') {
      let hour = 0;
      for (const point of periods.values()) {
        add(point, provider, counts.hourlyTokens[hour], hourlyCosts?.[hour]);
        hour++;
      }
    } else {
      const key = interval === 'month' ? day.slice(0, 7) + '-01' : day;
      add(periods.get(key)!, provider, total(counts), dailyCost);
    }
  }
  return { from, to, interval, periods: [...periods], byAgent, sum, days: [...days] };
}

export type UsageReportData = ReturnType<typeof usageReport>;
