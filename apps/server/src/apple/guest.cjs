// Runs inside the disposable VM. All inputs are read-only. No host shell,
// home, Git metadata, network device or writable host mount is present.
const fs = require('node:fs');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const options = JSON.parse(fs.readFileSync('/input/task.json', 'utf8'));
const loopback = '127.0.0.1';

function bridge(a, b) {
  a.on('error', () => b.destroy());
  b.on('error', () => a.destroy());
  a.pipe(b).pipe(a);
}

async function relay(socket, port) {
  const server = net.createServer((client) => bridge(client, net.connect('/run/' + socket)));
  await once(server.listen(port, loopback), 'listening');
  server.unref();
}

// One disposable client per guest prompt. The only persistent state available
// to the model is the invitation's offline folder, via the workspace tool.
async function guestClient() {
  if (
    options.action ||
    options.session ||
    options.env ||
    fs.existsSync('/account') ||
    fs.existsSync('/input/project') ||
    fs.existsSync('/run/session') ||
    !fs.statSync('/run/model').isSocket() ||
    !fs.statSync('/run/workspace').isSocket()
  )
    throw Error('Guest isolation unavailable.');
  const home = fs.mkdtempSync('/home/node/guest-');
  const cwd = home + '/client';
  fs.mkdirSync(cwd, { mode: 0o700 });
  const env = {
    HOME: home,
    USER: 'guest',
    LANG: 'C.UTF-8',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    XDG_CONFIG_HOME: home + '/.config',
    XDG_DATA_HOME: home + '/.local/share',
    XDG_CACHE_HOME: home + '/.cache',
    XDG_STATE_HOME: home + '/.local/state',
    DISABLE_AUTOUPDATER: '1',
    NO_UPDATE_NOTIFIER: '1',
  };
  const base = 'http://127.0.0.1:18082';
  switch (options.bin) {
    case 'codex':
      env.CODEX_HOME = home + '/.codex';
      fs.mkdirSync(env.CODEX_HOME);
      break;
    case 'claude':
      Object.assign(env, {
        CLAUDE_CONFIG_DIR: home + '/.claude',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_API_KEY: 'rodeo-vm',
      });
      break;
    case 'agy': {
      Object.assign(env, {
        ANTIGRAVITY_DISABLE_AUTO_UPDATE: '1',
        GOOGLE_GEMINI_BASE_URL: base,
        GEMINI_API_KEY: 'rodeo-vm',
      });
      const dir = home + '/.gemini';
      fs.mkdirSync(dir + '/antigravity-cli', { recursive: true });
      fs.mkdirSync(dir + '/config');
      fs.writeFileSync(
        dir + '/antigravity-cli/settings.json',
        JSON.stringify({ modelProvider: 'gemini', historySize: 0 })
      );
      fs.writeFileSync(
        dir + '/config/mcp_config.json',
        JSON.stringify({
          mcpServers: { workspace: { command: '/usr/local/bin/node', args: ['/input/relay.cjs'] } },
        })
      );
      break;
    }
    default:
      throw Error('Unknown guest assistant.');
  }
  await relay('model', 18082);
  const child = spawn(options.bin, options.args, { env, cwd, stdio: 'inherit' });
  const [code] = await once(child, 'close');
  process.exit(code ?? 1);
}

let checkResult;
async function send(data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  const socket = checkResult ?? net.connect('/run/result');
  // Keep the write side open until the host confirms the complete payload.
  // Waiting for EOF on both sides can hang on a multi-buffer VM transfer.
  const timer = setTimeout(() => socket.destroy(Error('VM result timed out')), 30000);
  try {
    socket.write(header);
    socket.write(payload);
    for await (const chunk of socket) {
      if (chunk[0] === 1) return;
      break;
    }
    throw Error('VM result was not acknowledged');
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

async function main() {
  const lifetime = net.connect('/run/lifetime');
  lifetime.on('close', () => process.exit(1));
  lifetime.resume();
  await once(lifetime, 'connect');
  if (options.guestSolo) return guestClient();
  if (options.browser) {
    const { chromium } = require('playwright-core');
    const server = await chromium.launchServer({
      host: loopback,
      executablePath: '/usr/bin/chromium',
      args: options.args,
      wsPath: '/rodeo',
    });
    const channel = net.connect('/run/browser');
    channel.on('close', () => process.exit(0));
    bridge(channel, net.connect(Number(new URL(server.wsEndpoint()).port), loopback));
    return;
  }
  await relay('web', 18080);
  const proxy = 'http://127.0.0.1:18080';
  const env = {
    ...process.env,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    NODE_USE_ENV_PROXY: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTIGRAVITY_DISABLE_AUTO_UPDATE: '1',
    GIT_TERMINAL_PROMPT: '0',
    NO_UPDATE_NOTIFIER: '1',
    ...options.env,
  };
  if (options.session) await relay('session', 18081);
  if (options.model) await relay('model', 18082);
  if (options.action) return require('./account.cjs')(options, env, bridge);
  // Claim the one-shot result channel before any project script can connect.
  if (options.check) {
    checkResult = net.connect('/run/result');
    await once(checkResult, 'connect');
  }
  const root = '/home/node/project';
  if (options.noWorkspace) {
    fs.mkdirSync(root, { recursive: true });
    process.chdir(root);
  } else {
    const assets = new Set((options.assets || []).map((path) => '/input/project/' + path));
    fs.cpSync('/input/project', root, { recursive: true, filter: (src) => !assets.has(src) });
    for (const file of options.assets || []) fs.symlinkSync('/input/project/' + file, root + '/' + file);
    process.chdir(root);
  }
  const git = (...args) => execFileSync('/usr/bin/git', args, { maxBuffer: 16 * 1024 * 1024 });
  let base = '';
  if (options.patch || options.check) {
    git('init', '-qb', 'main');
    // The host refuses installed packages. One left behind would lose all the work.
    fs.mkdirSync('.git/info', { recursive: true });
    fs.appendFileSync('.git/info/exclude', '\nnode_modules/\n');
    git('add', '-f', '.');
    git('-c', 'user.name=Rodeo', '-c', 'user.email=vm@localhost', 'commit', '-qm', 'Snapshot', '--allow-empty');
    base = git('rev-parse', 'HEAD').toString().trim();
  }
  if (options.bin === 'agy') {
    fs.mkdirSync('/home/node/.gemini/antigravity-cli', { recursive: true });
    fs.writeFileSync(
      '/home/node/.gemini/antigravity-cli/settings.json',
      JSON.stringify({ modelProvider: 'gemini' })
    );
  }
  async function installDeps() {
    let pm;
    if (fs.existsSync('pnpm-lock.yaml')) {
      pm = ['pnpm', ['install', '--frozen-lockfile']];
    } else if (fs.existsSync('yarn.lock')) {
      let v1 = true;
      try {
        v1 = execFileSync('yarn', ['--version'], { env, encoding: 'utf8' }).trim().startsWith('1.');
      } catch {}
      pm = ['yarn', ['install', v1 ? '--frozen-lockfile' : '--immutable']];
    } else if (fs.existsSync('bun.lock') || fs.existsSync('bun.lockb')) {
      pm = ['bun', ['install', '--frozen-lockfile']];
    } else if (fs.existsSync('package-lock.json')) {
      pm = ['npm', ['ci', '--no-audit', '--no-fund']];
    }
    if (!pm) return { ok: true, output: '' };
    return new Promise((resolve) => {
      let out = '';
      const child = spawn(pm[0], pm[1], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const collect = (b) => {
        out = (out + b.toString()).slice(-8192);
        process.stderr.write(b);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.once('error', (err) =>
        resolve({ ok: false, output: 'Could not launch ' + pm[0] + ' (' + (err.code || 'error') + ').' })
      );
      child.once('close', (code) => resolve({ ok: code === 0, code, output: out }));
    });
  }
  // Packages may come from a registry. The host then cuts the network for good,
  // so no project command starts before it answers.
  async function goOffline() {
    const answered = once(lifetime, 'data');
    lifetime.write('installed');
    await answered;
  }
  const jsManagers = new Set(['npm', 'pnpm', 'yarn', 'bun']);
  if (options.check && Array.isArray(options.batch)) {
    env.CI = 'true';
    env.NO_COLOR = '1';
    const needsJs = options.install || options.batch.some((item) => jsManagers.has(item.bin));
    const setup = needsJs ? await installDeps() : { ok: true, output: '' };
    await goOffline();
    const results = [];
    for (const item of options.batch) {
      if (!setup.ok && (options.install || jsManagers.has(item.bin))) {
        results.push({
          command: item.command,
          setup: true,
          exitCode: setup.code ?? 1,
          signal: null,
          timedOut: false,
          error: '',
          durationMs: 0,
          output: setup.output || 'Dependency installation failed.',
        });
        continue;
      }
      const started = Date.now();
      const res = await new Promise((resolve) => {
        let log = '';
        let timedOut = false;
        let error = '';
        const child = spawn(item.bin, item.args, {
          env,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const collect = (chunk) => {
          log = (log + chunk.toString()).slice(-16384);
        };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            if (child.pid) process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
          child.stdout.destroy();
          child.stderr.destroy();
        }, 120000);
        child.once('error', () => {
          error = 'Could not launch ' + item.bin + '. Check the agent image installation.';
        });
        child.once('close', (exitCode, signal) => {
          clearTimeout(timer);
          resolve({
            command: item.command,
            exitCode,
            signal,
            timedOut,
            error,
            durationMs: Date.now() - started,
            output: log,
          });
        });
      });
      results.push(res);
    }
    git('add', '-A');
    const diff = git(
      'diff',
      '--no-renames',
      '--cached',
      '--binary',
      '--no-ext-diff',
      '--no-textconv',
      base,
      '--'
    );
    await send(JSON.stringify({ changed: diff.length > 0, results }));
    process.exit(0);
  }
  if (options.check) {
    env.CI = 'true';
    env.NO_COLOR = '1';
    if (jsManagers.has(options.bin)) {
      const setup = await installDeps();
      if (!setup.ok) process.exit(setup.code ?? 1);
    }
    await goOffline();
  }
  if (options.workspace) {
    lifetime.write('ready');
    await require('./workspace.cjs')(env);
  } else {
    const child = spawn(options.bin, options.args, { env, stdio: 'inherit' });
    const [code] = await once(child, 'close');
    if (code !== 0) process.exit(code ?? 1);
  }
  if (options.patch || options.check) {
    git('add', '-A');
    const diff = git(
      'diff',
      '--no-renames',
      '--cached',
      '--binary',
      '--no-ext-diff',
      '--no-textconv',
      base,
      '--'
    );
    await send(options.patch ? diff : diff.length ? 'changed' : '');
  } else if (options.reply) {
    await send(fs.readFileSync('/tmp/reply.json'));
  }
  process.exit(0);
}
main().catch((e) => {
  console.error('Isolated task failed:', e.code || e.name);
  process.exit(1);
});
