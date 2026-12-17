import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSessionTools } from '../src/services/sessionTools.js';

test('A private investigation endpoint exposes only scoped reads until the session ends', async () => {
  const controller = new AbortController();
  const requests: unknown[] = [];
  const endpoint = await withSessionTools(
    async (request, attach) => {
      if (request.action === 'browser') attach?.(Buffer.from([255, 216, 255]));
      requests.push(request);
      return 'T' + requests.length;
    },
    controller.signal,
    async ({ url }) => {
      const client = new Client({ name: 'investigator', version: '1.0' });
      const transport = new StreamableHTTPClientTransport(new URL(url));
      try {
        await client.connect(transport);
        assert.deepEqual(
          (await client.listTools()).tools.map((t) => t.name),
          ['read']
        );
        const read = (action: string, argument: string) =>
          client.callTool({ name: 'read', arguments: { action, argument, question: 'Which events?' } });
        assert.equal((await read('shell', 'pwd')).isError, true);
        for (const [index, term] of ['events', 'src/events.ts#L10'].entries()) {
          assert.deepEqual((await read('inspect', term)).content, [
            { type: 'text', text: 'T' + (index + 1) },
          ]);
        }
        assert.deepEqual((await read('browser', 'screenshot')).content, [
          { type: 'text', text: 'T3' },
          { type: 'image', data: '/9j/', mimeType: 'image/jpeg' },
        ]);
        assert.equal(requests.length, 3);
        assert.equal(
          (await fetch(url, { method: 'POST', headers: { Origin: 'https://example.com' } })).status,
          404
        );
        controller.abort();
        assert.equal((await fetch(url, { method: 'POST' })).status, 404);
      } finally {
        await client.close();
      }
      return url;
    }
  );
  await assert.rejects(fetch(endpoint));
});
