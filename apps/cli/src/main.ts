import { execFileSync, spawn } from 'node:child_process';
import { request } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { sessionPaths } from '../../server/src/runtime/paths.js';
import { mkdirSync, openSync, readFileSync, fchmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { runCli, type Deps } from './cli.js';
import { createUI, terminalLevel } from './ui.js';

// Run `rodeo start` detached, with its output in the Rodeo data directory.
function startBackground() {
  const home = process.env.RODEO_DATA_DIR || join(homedir(), '.rodeo');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const log = openSync(join(home, 'start.log'), 'a', 0o600);
  fchmodSync(log, 0o600);
  spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'start'], {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', log, log],
  }).unref();
}

function open(url: string) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : undefined;
  if (!command) return;
  spawn(command, [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

export async function main(startForeground: Deps['startForeground'], appleSetup: string) {
  const err = (text: string) => console.error(process.stderr.isTTY ? text : stripVTControlCharacters(text));
  process.exitCode = await runCli(process.argv.slice(2), {
    baseUrl: 'http://127.0.0.1:' + (process.env.PORT || '4310'),
    // Never transmit the local secret to a process impersonating the TCP listener.
    localFetch: async (input, init) => new Promise<Response>((resolve, reject) => {
      const url = new URL(String(input));
      const home = process.env.RODEO_DATA_DIR || join(homedir(), '.rodeo');
      const token = readFileSync(join(home, 'auth.token'), 'utf8').trim();
      const body = typeof init?.body === 'string' ? init.body : undefined;
      const headers: Record<string, string> = { host: url.host, authorization: 'Bearer ' + token };
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(body));
      }
      const req = request({
        socketPath: sessionPaths().api, path: url.pathname + url.search, method: init?.method,
        headers,
      }, res => {
        let data = '';
        res.setEncoding('utf8').on('data', chunk => { data += chunk; });
        res.on('error', reject).on('end', () => resolve(new Response(data, { status: res.statusCode })));
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    }),
    confirm: async (question: string) => {
      if (!process.stdin.isTTY) return false;
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await rl.question(question)).trim().toLowerCase();
        return answer === '' || answer === 'y' || answer === 'yes';
      } finally {
        rl.close();
      }
    },
    startForeground,
    setupApple() {
      if (process.platform !== 'darwin' || process.arch !== 'arm64') {
        throw Error('Goal execution requires an Apple Silicon Mac with Apple Container.');
      }
      execFileSync('sh', [appleSetup], { stdio: 'inherit' });
    },
    startBackground,
    open,
    sleep,
    ui: createUI({ out: console.log, err }, terminalLevel(), process.stdout.columns),
  });
}
