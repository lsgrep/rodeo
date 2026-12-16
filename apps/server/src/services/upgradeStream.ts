import { fail } from '../db/systemVersions.js';
import { randomUUID } from 'node:crypto';
import { parse } from 'partial-json';
import type { UpgradeActivity } from '@rodeo/protocol';

export type Publish = (event: Omit<UpgradeActivity, 'elapsedMs'>) => void;

// Extract a single complete JSON object from plain text, a fenced block, or a short wrapper sentence.
// Truncated or malformed JSON still fails because JSON.parse requires balanced, complete syntax.
export function extractCompleteJson(raw: string): unknown | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed.replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''));
  } catch {
    // Fall through to fenced block or outer object slice.
  }
  const fenced = /\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}/i.exec(trimmed);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // Fall through to outer object slice.
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// Accept a single complete JSON answer, optionally inside a Markdown fence or brief wrapper text.
export function parsePreview(text: unknown, agent: string): unknown {
  if (typeof text === 'string') {
    const parsed = extractCompleteJson(text);
    if (parsed !== undefined) return parsed;
  }
  fail(agent + ' returned invalid JSON.', 422);
}

// Extract only user-facing fields from the proposal. Partial data is for display only.
// Only the complete CLI result goes through the normal proposal parser and validation.
export function draftText(buffer: string) {
  try {
    const clean = buffer.trimStart().replace(/^`{3}(?:json)?\s*/i, '');
    const start = clean.indexOf('{');
    const draft = parse(start >= 0 ? clean.slice(start) : clean);
    const lines: string[] = [];
    if (Array.isArray(draft?.projects)) {
      for (const p of draft.projects.slice(0, 100)) {
        if (typeof p?.summary === 'string' && p.summary)
          lines.push(
            (typeof p.projectId === 'string' ? p.projectId + ' · ' : '') + p.summary.slice(0, 1200)
          );
      }
    }
    if (!lines.length && Array.isArray(draft?.edits)) {
      for (const edit of draft.edits.slice(0, 20)) {
        if (edit?.kind === 'mr_review' && Array.isArray(edit?.patch?.checks)) {
          const titles = edit.patch.checks
            .map((c: { title?: unknown }) => (typeof c?.title === 'string' ? c.title.trim() : ''))
            .filter(Boolean);
          if (titles.length) lines.push('Merge request review checks · ' + titles.join(', '));
        }
      }
    }
    if (typeof draft?.clarification === 'string') lines.push(draft.clarification.slice(0, 500));
    if (Array.isArray(draft?.issues)) {
      for (const issue of draft.issues.slice(0, 40))
        if (typeof issue === 'string') lines.push(issue.slice(0, 700));
    }
    return lines.join('\n\n').slice(0, 32000);
  } catch {
    return '';
  }
}

export function proposalStream(publish: Publish, structuredDraft?: (text: string) => string) {
  let outputBlock: number | undefined;
  let failure: string | undefined;
  const key = randomUUID();
  let buffer = '';
  let previous = '';
  let lastUpdate = 0;
  let result: string | undefined;
  let failed = false;
  function show(text: string, final = false) {
    if (!final && Date.now() - lastUpdate < 100) return;
    lastUpdate = Date.now();
    const detail = (structuredDraft ?? draftText)(text);
    if (detail && detail !== previous) {
      previous = detail;
      publish({ kind: 'agent', title: 'Claude Code', key, detail });
    }
  }
  function line(raw: string) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!data?.type) return false;
    if (data.type === 'system' && data.subtype === 'init') {
      const model =
        typeof data.model === 'string' && /^[\w.:-]{1,100}$/.test(data.model)
          ? data.model
          : 'Claude Code';
      publish({ kind: 'step', title: 'Connected to ' + model });
    } else if (data?.type === 'stream_event') {
      const event = data.event;
      if (structuredDraft && event?.type === 'message_start') {
        publish({ kind: 'step', title: 'Claude started processing the request' });
      } else if (
        structuredDraft &&
        event?.type === 'content_block_start' &&
        event.content_block?.name === 'StructuredOutput'
      ) {
        outputBlock = event.index;
        buffer = '';
        publish({ kind: 'step', title: 'Claude is writing the structured response' });
      } else if (
        outputBlock !== undefined &&
        outputBlock === event?.index &&
        event.type === 'content_block_delta' &&
        event.delta?.type === 'input_json_delta' &&
        typeof event.delta.partial_json === 'string'
      ) {
        buffer += event.delta.partial_json;
        if (buffer.length <= 256000) show(buffer);
      } else if (
        outputBlock === undefined &&
        event?.type === 'content_block_delta' &&
        event.delta?.type === 'text_delta' &&
        typeof event.delta.text === 'string'
      ) {
        buffer += event.delta.text;
        if (buffer.length <= 256000) show(buffer);
      }
    } else if (data?.type === 'result') {
      const answer =
        structuredDraft && data.structured_output != null
          ? JSON.stringify(data.structured_output)
          : data.result;
      if (
        data.is_error ||
        typeof answer !== 'string' ||
        (structuredDraft && data.subtype && data.subtype !== 'success')
      ) {
        failed = true;
        if (structuredDraft) {
          const diagnostic = [data.subtype, data.result, data.errors].join(' ');
          failure = /rate.limit|quota|usage limit|429/i.test(diagnostic)
            ? 'Claude reached a usage limit. Check System → Overview for availability.'
            : /authenticat|sign.in|log.in|401/i.test(diagnostic)
              ? 'Claude needs to sign in. Check the local Claude Code session.'
              : /max_turns|structured_output|tokens/i.test(diagnostic)
                ? 'Claude reached its response limit before completing the requested fields.'
                : 'Claude reported an error before completing the response.';
        }
        return true;
      }
      result = answer;
      show(answer, true);
      const usage = data.usage;
      if (Number.isSafeInteger(usage?.output_tokens)) {
        const input = [
          usage.input_tokens,
          usage.cache_read_input_tokens,
          usage.cache_creation_input_tokens,
        ]
          .filter(Number.isSafeInteger)
          .reduce((a, b) => a + b, 0);
        publish({
          kind: 'step',
          title:
            'Response received · ' +
            input.toLocaleString('en-US') +
            ' input tokens · ' +
            usage.output_tokens.toLocaleString('en-US') +
            ' output tokens',
        });
      }
    }
    return true;
  }
  return {
    line,
    failure: () => failure,
    finish(stdout: string) {
      if (failed) return;
      if (result !== undefined) return result;
      // Older CLI wrappers may return a single plain JSON proposal.
      try {
        const raw = JSON.parse(stdout);
        if (
          raw &&
          !raw.type &&
          (structuredDraft ||
            ['edits', 'addChecks', 'addProjects', 'projects', 'clarification', 'readFiles', 'issues'].some((k) =>
              Object.hasOwn(raw, k)
            ))
        )
          return stdout;
      } catch {
        /* Incomplete streams cannot be applied. */
      }
    },
  };
}
