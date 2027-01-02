import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { forward } from '../src/runtime/facade.js';

test('the listener drains a large response after the host closes', { timeout: 10000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-forward-'));
  const path = join(dir, 'api');
  const body = Buffer.alloc(4 * 1024 * 1024, 'a');
  const host = createServer(socket => {
    host.close();
    socket.end(body);
  });
  // Hold the response in the listener's write queue until the upstream has closed.
  const listener = createServer({ highWaterMark: body.length * 2 }, client => forward(client, path));
  t.after(() => {
    listener.close();
    if (host.listening) host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  host.listen(path);
  await once(host, 'listening');
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const closed = once(host, 'close');
  const reader = createConnection(address.port, '127.0.0.1');
  t.after(() => { reader.destroy(); });
  await closed;
  const chunks: Buffer[] = [];
  for await (const chunk of reader) chunks.push(chunk);
  const received = Buffer.concat(chunks);
  assert.equal(received.length, body.length);
  assert.ok(received.equals(body));
});
