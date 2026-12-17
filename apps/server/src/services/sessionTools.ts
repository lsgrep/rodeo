import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { evidenceReads } from '@rodeo/protocol';

export const sessionRequest = z
  .object({
    action: z.enum([...evidenceReads, 'refresh']),
    argument: z.string().trim().max(160),
    question: z.string().trim().min(1).max(240),
  })
  .strict();
export type SessionRead = (
  request: z.infer<typeof sessionRequest>,
  attach?: (jpeg: Buffer) => void
) => Promise<string>;
export type SessionEndpoint = { url: string; signal: AbortSignal };

// Per-process capability URL. Never register tools on the shared application
// server or let a client select a project. Concurrent calls are serialized by
// the investigation so each gets a stable evidence ID.
export async function withSessionTools<T>(
  read: SessionRead,
  signal: AbortSignal,
  use: (endpoint: SessionEndpoint) => Promise<T>
) {
  const path = '/' + randomUUID();
  const server = createServer(async (req, res) => {
    if (
      signal.aborted ||
      req.headers.origin ||
      req.headers.host !== authority ||
      req.url !== path ||
      req.method !== 'POST'
    ) {
      res.writeHead(404).end();
      return;
    }
    const mcp = new McpServer({ name: 'rodeo', version: '1.0.0' });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    mcp.registerTool(
      'read',
      {
        description:
          'Run a scoped project read. Give the concrete question this check answers and the exact action and argument from the investigation instructions.',
        inputSchema: sessionRequest.shape,
        annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      },
      async (request) => {
        try {
          let image: string | undefined;
          const text = await read(request, (jpeg) => {
            image = jpeg.toString('base64');
          });
          return {
            content: [
              { type: 'text' as const, text },
              ...(image ? [{ type: 'image' as const, mimeType: 'image/jpeg', data: image }] : []),
            ],
          };
        } catch {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Read unavailable. Check the requested action and argument.' }],
          };
        }
      }
    );
    res.on('close', () => void mcp.close().catch(() => {}));
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  let authority = '';
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Unable to start investigation tools');
    authority = '127.0.0.1:' + address.port;
    return await use({ url: 'http://' + authority + path, signal });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
