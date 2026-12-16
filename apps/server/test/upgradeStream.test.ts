import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftText, extractCompleteJson, parsePreview, proposalStream } from '../src/services/upgradeStream.js';
import type { UpgradeActivity } from '@rodeo/protocol';

test('extractCompleteJson parses fenced or prose-wrapped complete JSON while rejecting truncated JSON', () => {
  assert.deepEqual(extractCompleteJson('{"matches":[]}'), { matches: [] });
  assert.deepEqual(
    extractCompleteJson('Merge request review is already pinned:\n```json\n{"matches":[]}\n```\n'),
    { matches: [] }
  );
  assert.deepEqual(
    extractCompleteJson('Here is the scope result: {"matches":[{"key":"mr_review:defaults","reason":"MR checks"}]}'),
    { matches: [{ key: 'mr_review:defaults', reason: 'MR checks' }] }
  );
  assert.equal(extractCompleteJson('{"matches":[{"key":"mr_review:defaults"'), undefined);
  assert.throws(() => parsePreview('{"incomplete":', 'Claude'), /returned invalid JSON/);
  assert.match(
    draftText('{"projects":[],"edits":[{"kind":"mr_review","id":"defaults","patch":{"checks":[{"title":"Naming & Scope"}]'),
    /Merge request review checks · Naming & Scope/
  );
});

test('proposal stream updates the public summary in place without exposing raw agent events', () => {
  const events: Omit<UpgradeActivity, 'elapsedMs'>[] = [];
  const stream = proposalStream((event) => events.push(event));
  const line = (data: unknown) => stream.line(JSON.stringify(data));
  line({ type: 'system', subtype: 'init', model: 'test-model', settings: 'private' });
  line({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } },
  });
  line({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }] } });
  line({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      delta: { type: 'text_delta', text: '{"projects":[{"projectId":"demo","summary":"Add a' },
    },
  });
  assert.equal(events[1].detail, 'demo · Add a');
  assert.equal(stream.finish(''), undefined);
  const answer = JSON.stringify({
    projects: [{ projectId: 'demo', summary: 'Add a check' }],
    edits: [{ patch: { private: 'private' } }],
  });
  line({
    type: 'result',
    result: answer,
    usage: { input_tokens: 20, cache_read_input_tokens: 5, output_tokens: 10 },
  });
  assert.equal(stream.finish(''), answer);
  assert.equal(events[2].detail, 'demo · Add a check');
  assert.equal(events[1].key, events[2].key);
  assert.match(events[3].title, /25 input tokens/);
  assert(!JSON.stringify(events).includes('private'));
});

test('incomplete or failed CLI output cannot become a preview', () => {
  const stream = proposalStream(() => assert.fail('No activity expected'));
  stream.line('not json');
  assert.equal(stream.finish('{"type":"stream_event"}'), undefined);
  stream.line(JSON.stringify({ type: 'result', is_error: true, result: 'private error' }));
  assert.equal(stream.finish('{"edits":[]}'), undefined);
});
