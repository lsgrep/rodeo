import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ProviderId, TokenUsageHistory } from '@rodeo/protocol';
import { estimateUsd, pricingModel, type MeteredTokens } from './tokenPricing.js';

type Usage = MeteredTokens & { at: number };
type Transcript = {
  thread?: string;
  parent?: string;
  events: [string, Usage][];
};

function tokens(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function counts(provider: ProviderId, raw: Record<string, unknown>): MeteredTokens {
  // Codex includes cache hits in input and reasoning in output. The other
  // CLIs split cache reads (and Claude's cache writes) out of input.
  const input = tokens(raw.input_tokens);
  const cachedInputTokens = provider === 'codex'
    ? Math.min(input, tokens(raw.cached_input_tokens))
    : tokens(provider === 'claude' ? raw.cache_read_input_tokens : raw.cache_read_tokens);
  const cacheWrites = provider === 'claude' ? tokens(raw.cache_creation_input_tokens)
    : provider === 'codex' ? tokens(raw.cache_write_input_tokens) : 0;
  const creation = raw.cache_creation;
  const oneHourWrites = provider === 'claude' && creation && typeof creation === 'object' && 'ephemeral_1h_input_tokens' in creation
    ? tokens(creation.ephemeral_1h_input_tokens) : 0;
  return {
    inputTokens: input + (provider === 'codex' ? 0 : cachedInputTokens)
      + (provider === 'claude' ? cacheWrites : 0),
    cachedInputTokens,
    outputTokens: tokens(raw.output_tokens),
    cacheWrites: cacheWrites || undefined,
    oneHourWrites: oneHourWrites || undefined,
  };
}

// Some rollouts contain gigabytes of images and tool results. Skip large
// lines without buffering them, and only decode candidate usage records.
async function* usageLines(file: string, provider: ProviderId) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stream = handle.createReadStream({ highWaterMark: 256 * 1024 });
  const parts: Buffer[] = [];
  let length = 0;
  const limit = 2 * 1024 * 1024;
  const match = provider === 'codex' ? /"token_count"|"token_usage_record"|"session_meta"|"turn_context"/
    : provider === 'claude' ? /"usage"/ : /"PLANNER_RESPONSE"/;
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      length += end - start;
      if (length <= limit) parts.push(chunk.subarray(start, end));
      if (newline < 0) break;
      if (length <= limit) {
        const line = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString();
        if (match.test(line)) yield line;
      }
      parts.length = 0;
      length = 0;
      start = end + 1;
    }
  }
  if (length && length <= limit) yield Buffer.concat(parts).toString();
}

async function readTranscript(file: string, provider: ProviderId): Promise<Transcript> {
  const events = new Map<string, Usage>();
  let thread: string | undefined;
  let parent: string | undefined;
  let previous: MeteredTokens | undefined;
  let codexModel: unknown;
  let hasResponses = false;
  let index = 0;
  for await (const line of usageLines(file, provider)) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue; // A CLI may still be writing the last line.
    }
    if (!obj || typeof obj !== 'object') continue;
    if (provider === 'codex' && obj.type === 'session_meta') {
      if (!thread && typeof obj.payload?.id === 'string') {
        thread = obj.payload.id;
        if (typeof obj.payload.forked_from_id === 'string') parent = obj.payload.forked_from_id;
      }
      codexModel = obj.payload?.model;
      continue;
    }
    if (provider === 'codex' && obj.type === 'turn_context') {
      codexModel = obj.payload?.model;
      continue;
    }
    const timestamp = obj.timestamp ?? obj.created_at;
    const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    if (!Number.isFinite(at)) continue;
    index++;
    const add = (id: unknown, usage: MeteredTokens, model: unknown = codexModel) => {
      if (!(usage.inputTokens + usage.outputTokens)) return;
      const key = typeof id === 'string' && id ? id : 'line-' + index;
      events.set(key, { at, ...usage, model: pricingModel(model) });
    };
    if (provider === 'claude') {
      // Each content block can repeat the same message's usage. The final
      // block can also correct the output count reported by earlier blocks.
      if (obj.type === 'assistant' && obj.message?.usage)
        add(obj.message.id || obj.requestId || obj.uuid, counts(provider, obj.message.usage), obj.message.model);
    } else if (provider === 'agy') {
      if (obj.type === 'PLANNER_RESPONSE')
        add(obj.step_index == null ? undefined : String(obj.step_index), counts(provider, obj), obj.model);
    } else if (obj.type === 'token_usage_record' && obj.payload?.usage) {
      const record = obj.payload;
      // Modern rollouts also emit token_count for the same responses. Keep
      // legacy history before an upgrade, then use only per-response records.
      hasResponses = true;
      if (thread && record.thread_id && record.thread_id !== thread) continue;
      add(record.response_id, counts(provider, record.usage), record.model);
    } else if (!hasResponses && obj.type === 'event_msg' && obj.payload?.type === 'token_count') {
      const info = obj.payload.info;
      if (!info) continue;
      const last = info.last_token_usage && counts(provider, info.last_token_usage);
      const total = counts(provider, info.total_token_usage ?? {});
      if (!total.inputTokens && !total.outputTokens) {
        if (last) add(undefined, last);
        continue;
      }
      // A rate-limit update can repeat the same cumulative snapshot. The
      // first snapshot of a fork may already include a large parent balance.
      const key = ['snapshot', total.inputTokens, total.cachedInputTokens, total.outputTokens].join('/');
      if (events.has(key)) continue;
      // Some forks start with zero input/output for the last request and
      // a nonzero total_tokens. This is inherited context, not a new call.
      if (last) {
        add(key, last);
      } else if (previous && total.inputTokens >= previous.inputTokens && total.outputTokens >= previous.outputTokens) {
        const inputTokens = total.inputTokens - previous.inputTokens;
        add(key, {
          inputTokens,
          cachedInputTokens: Math.min(inputTokens, Math.max(0, total.cachedInputTokens - previous.cachedInputTokens)),
          outputTokens: total.outputTokens - previous.outputTokens,
          cacheWrites: Math.max(0, (total.cacheWrites ?? 0) - (previous.cacheWrites ?? 0)) || undefined,
        });
      } else if (previous || !parent) {
        add(key, total);
      }
      previous = total;
    }
  }
  return { thread, parent, events: [...events] };
}

// Price only this transcript, independently of pagination and other sessions.
export async function sessionCost(file: string | undefined, provider: ProviderId) {
  if (!file?.endsWith('.jsonl')) return {};
  const { events } = await readTranscript(file, provider);
  let usd: number | undefined;
  let partial = false;
  for (const [, usage] of events) {
    const amount = estimateUsd(usage);
    if (amount === undefined) partial = true;
    else usd = (usd ?? 0) + amount;
  }
  return usd === undefined ? {} : { usd, partial };
}

function calendarDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

function summarize(sources: { provider: ProviderId; transcript: Transcript }[], partial: boolean): TokenUsageHistory {
  // Legacy Codex subagents can replay a prefix of the parent's snapshots
  // with new timestamps. Compare counters within the family, never by time.
  const threads = new Map<string, Set<string>>();
  for (const { transcript } of sources) {
    if (transcript.thread) threads.set(transcript.thread, new Set(transcript.events.map(([key]) => key)));
  }
  const days = new Map<string, TokenUsageHistory['days'][number]>();
  const messages = new Set<string>();
  for (const { provider, transcript } of sources) {
    const inherited = transcript.parent && threads.get(transcript.parent);
    for (const [key, usage] of transcript.events) {
      if (provider !== 'agy' && !key.startsWith('line-')) {
        if (inherited && inherited.has(key)) continue;
        if (provider === 'claude' || !key.startsWith('snapshot/')) {
          const message = provider + '/' + key;
          if (messages.has(message)) continue;
          messages.add(message);
        }
      }
      const date = new Date(usage.at);
      const day = calendarDay(date);
      const id = day + provider;
      const row: TokenUsageHistory['days'][number] = days.get(id) ?? {
        day, provider, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
        hourlyTokens: new Array<number>(24).fill(0),
      };
      row.inputTokens += usage.inputTokens;
      row.cachedInputTokens += usage.cachedInputTokens;
      row.outputTokens += usage.outputTokens;
      const hour = date.getHours();
      const count = usage.inputTokens + usage.outputTokens;
      row.hourlyTokens[hour] += count;
      const usd = estimateUsd(usage);
      if (usd !== undefined) {
        const costs = row.hourlyCosts ??= {};
        const cost = costs[hour] ??= { usd: 0, pricedTokens: 0 };
        cost.usd += usd;
        cost.pricedTokens += count;
      }
      days.set(id, row);
    }
  }
  const now = new Date();
  return {
    checkedAt: now.toISOString(),
    today: calendarDay(now),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    partial,
    days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)),
  };
}

// Keep the scan out of startup, search and the frequently requested dashboard
// snapshot. Store counts, recognized model IDs and de-duplication IDs only.
export class TokenHistory {
  private pending?: Promise<TokenUsageHistory>;

  constructor(private db: DatabaseSync, private home = homedir()) {
    db.exec(`CREATE TABLE IF NOT EXISTS token_usage_sources (
      provider TEXT NOT NULL, source TEXT NOT NULL, stamp TEXT NOT NULL, usage TEXT NOT NULL,
      PRIMARY KEY (provider, source)
    )`);
  }

  read() {
    return this.pending ??= this.scan().finally(() => { this.pending = undefined; });
  }

  private async scan() {
    let partial = false;
    const home = this.home;
    const lookup = this.db.prepare('SELECT stamp FROM token_usage_sources WHERE provider = ? AND source = ?');
    const save = this.db.prepare('INSERT OR REPLACE INTO token_usage_sources (provider, source, stamp, usage) VALUES (?, ?, ?, ?)');
    async function index(provider: ProviderId, file: string, source: string) {
      try {
        const stat = await lstat(file);
        if (!stat.isFile() || !stat.size) return false;
        const stamp = 'v2:' + basename(file) + ':' + stat.size + ':' + stat.mtimeMs;
        if (lookup.get(provider, source)?.stamp === stamp) return true;
        const transcript = await readTranscript(file, provider);
        save.run(provider, source, stamp, JSON.stringify(transcript));
        return true;
      } catch {
        partial = true;
        return false;
      }
    }
    async function walk(provider: ProviderId, dir: string, depth = 0) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
        if (error.code !== 'ENOENT') partial = true;
        return [];
      });
      if (provider === 'agy' && depth === 3) {
        // Both journals describe one conversation. A new full log can be empty.
        const conversation = basename(join(dir, '../..'));
        for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
          if (entries.some(e => e.isFile() && e.name === name) && await index(provider, join(dir, name), conversation)) break;
        }
        return;
      }
      for (const entry of entries) {
        const file = join(dir, entry.name);
        if (entry.isDirectory() && depth < 3) {
          if (provider === 'agy' && depth && entry.name !== (depth === 1 ? '.system_generated' : 'logs')) continue;
          await walk(provider, file, depth + 1);
        } else if (provider !== 'agy' && entry.isFile() && entry.name.endsWith('.jsonl')) {
          // A Codex rollout keeps its name when archived. Claude subagents
          // can reuse the same filename under different parent sessions.
          await index(provider, file, provider === 'codex' ? entry.name : relative(home, file));
        }
      }
    }
    await walk('claude', join(home, '.claude/projects'));
    await walk('codex', join(home, '.codex/sessions'));
    await walk('codex', join(home, '.codex/archived_sessions'));
    await walk('agy', join(home, '.gemini/antigravity-cli/brain'));
    const rows = this.db.prepare('SELECT provider, usage FROM token_usage_sources').all();
    return summarize(rows.map(row => ({
      provider: row.provider as ProviderId,
      transcript: JSON.parse(String(row.usage)),
    })), partial);
  }
}
