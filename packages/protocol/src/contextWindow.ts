import type { ContextWindow, RunProvider } from './index.js';

// Transcript formats often omit the session limit. Keep the offline fallback
// narrow so custom models and provider aliases never inherit a guessed size.
function knownLimit(provider: RunProvider, model: string): number | undefined {
  if (provider === 'claude') {
    // Claude Code model catalog, runtime.max_input_tokens.
    if (/^claude-[\w.-]+\[1m\]$/.test(model)) return 1_000_000;
    if (/^claude-(?:(?:opus|sonnet)-5-[56]|haiku-5-5|fable-5-2)$/.test(model)) return 1_000_000;
  }
  if (provider === 'agy') {
    // Sizes from agy acp session/update (usage_update.size) after selecting
    // each model. These are the CLI's IDs, including the effort suffix.
    if (/^gemini-(?:4-neon|4-hydrogen|helium)-(?:low|medium|high|xhigh)$/.test(model) ||
        /^gemini-4-carbon-(?:low|medium|high)$/.test(model) ||
        /^gemini-pro-orchestrator(?:-neon)?$/.test(model)) return 1_048_576;
    if (/^claude-(?:opus|sonnet)-5-5-(?:low|medium|high)$/.test(model)) return 1_000_000;
  }
}

/** Also used when a newer dashboard is connected to an older session host. */
export function withModelLimit(report: ContextWindow, provider: RunProvider, catalogLimit?: number): ContextWindow {
  if (report.maxTokens !== undefined || report.basis !== 'input' || !report.model ||
      report.usedTokens === undefined) return report;
  const max = catalogLimit ?? knownLimit(provider, report.model);
  if (!max || !Number.isSafeInteger(max) || max < report.usedTokens) return report;
  return { ...report, maxTokens: max, maxSource: 'model', remainingTokens: max - report.usedTokens };
}

/** Prefer the transcript's richer history for the same prompt, and an actual
 * session limit over a model capacity. Never revive usage after a reset. */
export function liveContext(disk: ContextWindow | undefined, stream: ContextWindow): ContextWindow {
  if (!disk || !stream.model || disk.model !== stream.model || stream.usedTokens === undefined) return stream;
  const same = disk.usedTokens === stream.usedTokens;
  const report = same && disk.estimates ? disk : stream;
  let limit = stream;
  if (disk.maxTokens && (!stream.maxTokens || stream.maxSource === 'model') &&
      (!disk.maxSource || same)) limit = disk;
  if (!limit.maxTokens || limit === report) return report;
  return { ...report, maxTokens: limit.maxTokens, maxSource: limit.maxSource,
    remainingTokens: Math.max(0, limit.maxTokens - stream.usedTokens) };
}
