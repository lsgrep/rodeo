import type { TokenCounts } from '@rodeo/protocol';

// Standard USD per million text tokens, checked 2026-12-22. Use exact model
// IDs so a new model or a custom alias never silently inherits another rate.
type Rates = [input: number, cached: number, output: number, longAbove?: number];
const rates: Record<string, Rates> = {
  // https://developers.openai.com/api/docs/pricing
  'gpt-6.3-astra': [8, 0.4, 40, 272000],
  'gpt-6.2-astra': [8, 0.4, 40, 272000],
  'gpt-6-astra': [10, 1, 50, 272000],
  'gpt-6.2-sol': [2, 0.1, 10, 272000],
  'gpt-6.1-sol': [2, 0.1, 10, 272000],
  'gpt-6-sol': [2, 0.2, 10, 272000],
  'gpt-6.1-terra': [1, 0.05, 5, 272000],
  'gpt-6-luna': [0.1, 0.01, 0.5, 272000],
  'gpt-5.6-sol': [5, 0.5, 30, 272000],
  'gpt-5.6-terra': [2, 0.2, 12, 272000],
  'gpt-5.6-luna': [0.2, 0.02, 1.2, 272000],
  'gpt-5.5': [5, 0.5, 30, 272000],
  'gpt-5.4': [2.5, 0.25, 15, 272000],
  'gpt-5.4-mini': [0.75, 0.075, 4.5],
  'gpt-5.4-nano': [0.2, 0.02, 1.25],
  'gpt-5.3-codex': [1.75, 0.175, 14],
  'gpt-5.2-codex': [1.75, 0.175, 14],
  'gpt-5.2': [1.75, 0.175, 14],
  'gpt-5.1-codex-max': [1.25, 0.125, 10],
  'gpt-5.1-codex-mini': [0.25, 0.025, 2],
  'gpt-5.1-codex': [1.25, 0.125, 10],
  'gpt-5.1': [1.25, 0.125, 10],
  'gpt-5-codex': [1.25, 0.125, 10],

  // https://platform.claude.com/docs/en/about-claude/pricing
  'claude-fable-5-2': [8, 0.2, 40],
  'claude-fable-5-1': [10, 0.25, 50],
  'claude-fable-5': [10, 1, 50],
  'claude-opus-5-6': [4, 0.2, 20],
  'claude-opus-5-5': [4, 0.2, 20],
  'claude-opus-5': [5, 0.5, 25],
  'claude-opus-4-8': [5, 0.5, 25],
  'claude-opus-4-7': [5, 0.5, 25],
  'claude-opus-4-6': [5, 0.5, 25],
  'claude-opus-4-5': [5, 0.5, 25],
  'claude-opus-4-1': [15, 1.5, 75],
  'claude-opus-4': [15, 1.5, 75],
  'claude-sonnet-5-6': [2, 0.1, 10],
  'claude-sonnet-5-5': [2, 0.1, 10],
  'claude-sonnet-5': [2, 0.2, 10],
  'claude-sonnet-4-6': [3, 0.3, 15],
  'claude-sonnet-4-5': [3, 0.3, 15],
  'claude-sonnet-4': [3, 0.3, 15],
  'claude-haiku-5-5': [0.1, 0.01, 0.5, 100000],
  'claude-haiku-4-5': [1, 0.1, 5],

  // https://ai.google.dev/gemini-api/docs/pricing
  'gemini-4-carbon': [4, 0.2, 20],
  'gemini-4-neon': [3, 0.15, 15],
  'gemini-helium': [1.5, 0.075, 7.5],
  'gemini-3.1-pro-preview': [2, 0.2, 12, 200000],
};

export function pricingModel(value: unknown) {
  if (typeof value !== 'string') return;
  // Antigravity appends effort. OpenAI and Claude snapshots append dates.
  const id = value.toLowerCase().replace(/-(?:low|medium|high|xhigh)$/, '').replace(/-\d{4}-?\d{2}-?\d{2}$/, '');
  return Object.hasOwn(rates, id) ? id : undefined;
}

export type MeteredTokens = TokenCounts & {
  model?: string;
  cacheWrites?: number;
  oneHourWrites?: number;
};

export function estimateUsd(usage: MeteredTokens) {
  const { model, inputTokens, cachedInputTokens, outputTokens, cacheWrites = 0, oneHourWrites = 0 } = usage;
  if (!model || !Object.hasOwn(rates, model)) return;
  const [input, cached, output, longAbove] = rates[model];
  // Writes are already included in input. Default writes (Claude 5m, Codex
  // 30m) cost 1.25x. Claude's one-hour writes cost 2x.
  const uncached = inputTokens - cachedInputTokens;
  const writes = Math.min(cacheWrites, uncached);
  const weighted = uncached + 0.25 * writes + 0.75 * Math.min(oneHourWrites, writes);
  const inputCost = weighted * input + cachedInputTokens * cached;
  const outputCost = outputTokens * output;
  if (longAbove && inputTokens > longAbove) {
    if (model === 'claude-haiku-5-5') return (inputCost + outputCost) * 5 / 1e6;
    return (inputCost * 2 + outputCost * 1.5) / 1e6;
  }
  return (inputCost + outputCost) / 1e6;
}
