// This program runs exclusively inside the credential-free project container.
// The signed-in CLI's MCP client connects through a private stdio relay.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');

const tools = [
  {
    name: 'shell',
    description:
      'Run a shell command in your disposable project container. ALL project files, edits, builds, tests, and public HTTPS requests are here. Use git, rg, cat, shell redirection, node, python3 or curl. Each command starts at the repository root. Files persist for this turn.',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
      additionalProperties: false,
    },
  },
];

async function shell(command, env, signal) {
  if (typeof command !== 'string' || !command || command.length > 131072) throw Error('Invalid command.');
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let output = '',
      timeout = false,
      truncated = false;
    const collect = (b) => {
      if (output.length >= 80000) {
        truncated = true;
        return;
      }
      output += b.toString();
      if (output.length > 80000) {
        truncated = true;
        output = output.slice(0, 80000);
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const stop = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
      child.stdout.destroy();
      child.stderr.destroy();
    };
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      timeout = true;
      stop();
    }, 300000);
    child.once('error', reject);
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({
        isError: code !== 0 || timeout,
        content: [
          {
            type: 'text',
            text:
              (timeout ? 'Timed out' : 'Exit ' + code) +
              '\n' +
              output +
              (truncated ? '\n[output truncated]' : ''),
          },
        ],
      });
    });
  });
}
module.exports = async function workspace(env, guest = false) {
  const turn = guest ? new AbortController() : undefined;
  if (guest) {
    tools[0].description =
      'Run a command in the offline /workspace folder. Use this tool for ALL file reads, edits and tests. Each command starts in /workspace. Files persist across turns in this session.';
    process.stdin.once('end', () => turn.abort());
  }
  const images = '/input/images';
  if (fs.existsSync(images))
    tools.push({
      name: 'attachment',
      description: 'Read an image attached to this task by zero-based index.',
      inputSchema: {
        type: 'object',
        properties: { index: { type: 'integer', minimum: 0 } },
        required: ['index'],
      },
    });
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (turn?.signal.aborted) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      continue;
    }
    if (!request || request.id == null) continue;
    const reply = { jsonrpc: '2.0', id: request.id };
    const args = request.params?.arguments;
    try {
      switch (request.method) {
        case 'initialize':
          reply.result = {
            protocolVersion: request.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'workspace', version: '1.0' },
          };
          break;
        case 'ping':
          reply.result = {};
          break;
        case 'tools/list':
          reply.result = { tools };
          break;
        case 'tools/call':
          if (request.params.name === 'shell') reply.result = await shell(args?.command, env, turn?.signal);
          else if (request.params.name === 'attachment' && Number.isInteger(args?.index)) {
            const file = fs.readdirSync(images).find((f) => f.startsWith(args.index + '.'));
            const mimeType = {
              '.jpg': 'image/jpeg',
              '.jpeg': 'image/jpeg',
              '.png': 'image/png',
              '.webp': 'image/webp',
            }[path.extname(file).toLowerCase()];
            if (!mimeType) throw Error('Unsupported attachment.');
            reply.result = {
              content: [
                { type: 'image', mimeType, data: fs.readFileSync(path.join(images, file), 'base64') },
              ],
            };
          } else throw Error('Unknown project tool.');
          break;
        default:
          reply.error = { code: -32601, message: 'Unknown method.' };
      }
    } catch {
      reply.error = { code: -32602, message: 'Invalid project tool request.' };
    }
    process.stdout.write(JSON.stringify(reply) + '\n');
  }
};
