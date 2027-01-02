import { withModelLimit, type ContextCategory, type ContextWindow } from '@rodeo/protocol';
import { claudeModelLimit } from './claudeModelLimit.js';

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

// Only the split-input providers report cache reads outside input_tokens.
function promptTokens(input: unknown, ...cache: unknown[]) {
  let total = count(input);
  for (const field of cache) {
    if (field === undefined) continue;
    const n = count(field);
    if (total === undefined || n === undefined) return;
    total += n;
  }
  return count(total);
}

export function contextWindow(report: ContextWindow): ContextWindow {
  const used = count(report.usedTokens);
  const max = count(report.maxTokens) || undefined;
  return {
    model: report.model,
    basis: report.basis,
    usedTokens: used,
    maxTokens: max,
    remainingTokens: used !== undefined && max !== undefined ? Math.max(0, max - used) : undefined,
    estimates: report.estimates,
    unknownTokens: used === undefined ? undefined :
      used - Object.values(report.estimates ?? {}).reduce((sum, n) => sum + n, 0),
  };
}

type Row = Record<string, any>;

// No transcript content leaves the reader. Only attribute text that has a known
// role, or a result linked to a tool call. Hidden prompts, images, tool schemas
// and anything outside the bounded transcript read stay in Unknown.
export class ContextText {
  private chars = new Map<ContextCategory, number>();
  private calls = new Map<string, ContextCategory>();

  add(category: ContextCategory, text: unknown) {
    if (typeof text === 'string' && text.length) {
      this.chars.set(category, (this.chars.get(category) ?? 0) + text.length);
    }
  }

  call(id: unknown, name: unknown, path?: unknown) {
    if (typeof id !== 'string') return;
    if (name === 'Skill') this.calls.set(id, 'skills');
    if (name === 'Read' || name === 'read_file' || name === 'view_file') {
      this.calls.set(id, typeof path === 'string' && /(^|\/)SKILL\.md$/.test(path) ? 'skills' : 'files');
    }
  }

  result(id: string, content: unknown) {
    const category = this.calls.get(id) ?? 'toolOutput';
    this.calls.delete(id);
    if (Array.isArray(content)) {
      for (const part of content) this.add(category, part?.text);
    } else this.add(category, content);
  }

  message(role: string, content: unknown) {
    const parts = Array.isArray(content) ? content : [{ type: 'text', text: content }];
    for (const part of parts) {
      if (part?.type === 'tool_use') this.call(part.id, part.name, part.input?.file_path);
      else if (part?.type === 'tool_result') this.result(part.tool_use_id, part.content);
      else if (typeof part?.text === 'string') {
        const text = part.text;
        if (role !== 'assistant' && /^\s*<(skills_instructions|skill)>/.test(text)) this.add('skills', text);
        else if (role === 'developer' || role === 'system' ||
          (role === 'user' && /^\s*(# AGENTS\.md instructions|<environment_context>)/.test(text)))
          this.add('instructions', text);
        else if (role === 'user' || role === 'assistant') this.add('conversation', text);
      }
    }
  }

  codex(item: Row) {
    if (item.type === 'message') this.message(item.role, item.content);
    if (item.type === 'function_call' || item.type === 'custom_tool_call') this.call(item.call_id, item.name);
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output')
      this.result(item.call_id, item.output);
  }

  estimates(used: number) {
    const parts: ContextWindow['estimates'] = {};
    let total = 0;
    for (const [key, chars] of this.chars) {
      const n = Math.ceil(chars / 4);
      parts[key] = n;
      total += n;
    }
    // A trimmed/replaced history can contradict the measurement. Never
    // normalize unrelated text into a plausible-looking full window.
    return total > 0 && total <= used ? parts : undefined;
  }
}

/** Follows both native JSONL and stream-json in record order, never summing requests. */
export class ContextTracker {
  private text = new ContextText();
  private lastMessage?: string;
  private lastCodexUsage?: string;
  private pendingLimit?: number;
  private thread?: string;
  private report?: ContextWindow;
  private inputProvider?: 'claude' | 'agy';
  private requestedModel?: string;
  model?: string;

  constructor(prompt?: string) {
    this.text.add('conversation', prompt);
  }

  get snapshot() {
    if (!this.report) return;
    const report = contextWindow(this.report);
    if (!this.inputProvider || !this.model || report.maxTokens || report.usedTokens === undefined) return report;
    if (this.inputProvider === 'agy') return withModelLimit(report, 'agy');
    const limit = this.requestedModel ? 1_000_000 : claudeModelLimit(this.model);
    return withModelLimit(report, 'claude', limit);
  }

  private reset(maxTokens?: number) {
    this.report = { model: this.model, maxTokens };
    this.text = new ContextText();
    this.lastMessage = undefined;
    this.requestedModel = undefined;
  }

  private selectModel(model: unknown) {
    if (typeof model !== 'string' || !model || model === '<synthetic>') return;
    const changed = this.model && this.model !== model;
    this.model = model;
    if (changed) this.reset();
    this.report = { ...this.report, model };
  }

  private limit(value: unknown) {
    const max = count(value);
    if (max) this.report = { model: this.model, ...this.report, maxTokens: max };
  }

  private measure(used: number | undefined, basis: ContextWindow['basis']) {
    this.report = {
      model: this.model, maxTokens: this.report?.maxTokens, usedTokens: used, basis,
      estimates: used === undefined ? undefined : this.text.estimates(used),
    };
  }

  read(row: Row) {
    if (!row || row.isSidechain) return;
    const p = row.payload;
    if (row.type === 'compacted' || row.subtype === 'compact_boundary' ||
        (row.type === 'event_msg' && p?.type === 'context_compacted')) {
      this.reset(this.report?.maxTokens);
      if (Array.isArray(p?.replacement_history)) {
        for (const item of p.replacement_history) if (item) this.text.codex(item);
      }
    } else if (row.type === 'session_meta') {
      this.thread = p?.id;
      this.text.add('instructions', p?.base_instructions?.text);
    } else if (row.type === 'response_item' && p) {
      this.text.codex(p);
    } else if (row.type === 'event_msg' && p?.type === 'task_started') {
      this.pendingLimit = count(p.model_context_window);
      if (this.pendingLimit && this.report?.maxTokens && this.pendingLimit !== this.report.maxTokens)
        this.reset();
      this.limit(this.pendingLimit);
    } else if (row.type === 'turn_context') {
      this.selectModel(p?.model);
      this.limit(p?.model_context_window ?? this.pendingLimit);
      this.pendingLimit = undefined;
    } else if (row.type === 'token_usage_record' && p?.usage) {
      if (this.thread && p.thread_id && this.thread !== p.thread_id) return;
      this.selectModel(p.model);
      this.codexUsage(p.usage);
    } else if (row.type === 'event_msg' && p?.type === 'token_count' && p.info) {
      this.codexUsage(p.info.last_token_usage, p.info);
    } else if (row.type === 'system' && row.subtype === 'init') {
      this.selectModel(row.model);
    } else if (row.type === 'attachment') {
      const a = row.attachment;
      if (a?.type === 'instructions' && Array.isArray(a.files))
        for (const file of a.files) this.text.add('instructions', file?.content);
      if (a?.type === 'skill_listing') this.text.add('skills', a.content);
      if (a?.type === 'file') this.text.add('files', a.content?.content ?? a.content);
      if (a?.type === 'edited_text_file') this.text.add('files', a.snippet);
    } else if (row.type === 'user') {
      this.text.message('user', row.message?.content);
    } else if (row.type === 'assistant' && row.message) {
      const { model, id, usage, content } = row.message;
      if (model === '<synthetic>') return;
      this.selectModel(model);
      this.inputProvider = 'claude';
      this.requestedModel = model && row.requestedModel === model + '[1m]' ? row.requestedModel : undefined;
      this.limit(usage?.context_window ?? row.model_context_window);
      // Claude emits multiple blocks for one request. The reply belongs to
      // the next prompt, not to the input count that accompanies these blocks.
      if (!id || id !== this.lastMessage) {
        this.measure(promptTokens(usage?.input_tokens, usage?.cache_creation_input_tokens,
          usage?.cache_read_input_tokens), 'input');
        this.lastMessage = id;
      }
      this.text.message('assistant', content);
    } else if (row.type === 'cost-state' || row.type === 'result') {
      // modelUsage contains cumulative billing totals. Only read the model's limit.
      if (this.model) {
        const requested = this.requestedModel && row.modelUsage?.[this.requestedModel];
        this.limit(requested?.contextWindow ?? row.modelUsage?.[this.model]?.contextWindow);
      }
    } else if (row.type === 'USER_INPUT') {
      this.text.add('conversation', row.content);
    } else if (row.type === 'SYSTEM_MESSAGE') {
      this.text.add('instructions', row.content);
    } else if (row.type === 'TOOL_RESULT' || row.type === 'GENERIC') {
      this.text.result(String(row.step_index), row.content);
    } else if (row.type === 'CHECKPOINT' && row.status === 'DONE') {
      // Antigravity's summary replaces earlier turns. Its own token counts
      // measure the summarization request, not the next planner prompt.
      this.reset(this.report?.maxTokens);
      this.text.add('conversation', row.content);
    } else if (row.type === 'PLANNER_RESPONSE') {
      this.selectModel(row.model);
      this.inputProvider = 'agy';
      this.limit(row.model_context_window);
      this.measure(promptTokens(row.input_tokens, row.cache_read_tokens), 'input');
      this.text.add('conversation', row.content);
      // In the full Antigravity journal the following steps are the
      // ordered results of this planner response's tool calls.
      if (Number.isSafeInteger(row.step_index) && Array.isArray(row.tool_calls)) {
        row.tool_calls.forEach((call: Row, i: number) =>
          this.text.call(String(row.step_index + i + 1), call?.name, call?.args?.Path));
      }
    }
  }

  private codexUsage(usage?: Row, snapshot?: Row) {
    const input = count(usage?.input_tokens);
    const output = count(usage?.output_tokens);
    const total = count(usage?.total_tokens) ??
      (input !== undefined && output !== undefined ? count(input + output) : undefined);
    const key = [total, input, output, count(usage?.cached_input_tokens)].join('/');
    // token_count repeats the preceding response after tool output or a
    // rate-limit change. Replays cannot repopulate a reset window.
    if (snapshot && usage && key === this.lastCodexUsage) {
      if (this.report?.usedTokens !== undefined) this.limit(snapshot.model_context_window);
      return;
    }
    if (usage) this.lastCodexUsage = key;
    this.limit(snapshot?.model_context_window);
    this.measure(total ?? input, total === undefined ? 'input' : 'response');
  }
}
