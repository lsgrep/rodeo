// Small independent ACP peer. Test the wire format, including UTF-8 text.
import { createInterface } from 'node:readline';
import { realpathSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const [variant, log, literal] = process.argv.slice(2);
assert.equal(literal, 'space " $HOME ; exit 42');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const update = (update, sessionId = 'a') => send({ method: 'session/update', params: { sessionId, update } });
const text = (value, id) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } }, id);
let promptId;
let loaded = false;
function end(stopReason = 'end_turn') {
  send({ id: promptId, result: { stopReason } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') {
    assert.deepEqual(params.clientCapabilities, { session: { compaction: {} } });
    send({
      id,
      result: {
        protocolVersion: variant === 'old' ? 0 : 1,
        agentInfo: { name: variant, version: '1' },
        agentCapabilities: {
          loadSession: variant === 'full',
          promptCapabilities: { image: variant === 'full' },
        },
      },
    });
  } else if (method === 'session/new' || method === 'session/load') {
    assert.equal(realpathSync(params.cwd), process.cwd());
    assert.deepEqual(params.mcpServers, []);
    loaded = method === 'session/load';
    if (loaded) {
      assert.equal(params.sessionId, 'a');
      text('replayed history');
    }
    send({ id, result: loaded ? {} : { sessionId: 'a' } });
  } else if (method === 'session/cancel') {
    assert.equal(params.sessionId, 'a');
    writeFileSync(join(log, 'cancelled'), 'yes');
    end('cancelled');
  } else if (id === 'permission') {
    text('decision=' + (result.outcome.optionId || result.outcome.outcome));
    end();
  } else if (method === 'session/prompt') {
    promptId = id;
    assert.equal(params.sessionId, 'a');
    const input = params.prompt.filter((c) => c.type === 'text').at(-1).text;
    text('wrong session', 'b');
    if (input.includes('wait-for-stop')) {
      text('waiting');
      continue;
    }
    if (input.includes('fail-once') && !existsSync(join(log, 'failed'))) {
      writeFileSync(join(log, 'failed'), 'yes');
      text('partial');
      process.exit(0);
    }
    if (input.includes('rpc-failure')) {
      send({ id, error: { code: -32000, message: 'Sign in first' } });
      continue;
    }
    if (input.includes('max-tokens')) {
      end('max_tokens');
      continue;
    }
    if (input.includes('permission-test')) {
      const toolCall = {
        toolCallId: 't',
        title: 'touch should-never-exist',
        kind: 'edit',
        locations: [{ path: input.includes('outside') ? '../outside' : 'local.txt' }],
      };
      send({
        method: 'session/request_permission',
        id: 'permission',
        params: {
          sessionId: 'a',
          toolCall,
          options: ['allow_always', 'allow_once', 'reject_once'].map((kind) => ({
            kind,
            name: kind,
            optionId: kind,
          })),
        },
      });
      continue;
    }
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 't',
      title: 'Read file',
      kind: 'read',
      status: 'in_progress',
    });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: 'ok' });
    update({ sessionUpdate: 'usage_update', used: 800, size: 1024 });
    update({ sessionUpdate: 'compaction_update', compactionId: 'first', status: 'completed' });
    update({ sessionUpdate: 'config_option_update', configOptions: [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'test-model', options: [] },
    ] });
    update({ sessionUpdate: 'usage_update', used: 321, size: 1024 });
    text(variant + ' ' + process.cwd());
    if (loaded) text(' loaded');
    if (params.prompt[0].text.startsWith('Prior conversation')) text(' history');
    if (params.prompt.at(-1).type === 'image') text(' ' + params.prompt.at(-1).mimeType);
    text(' done ✓');
    end();
  }
}
