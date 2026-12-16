// Runs inside a provider-only VM. The official CLI owns the entire login,
// including persistence and renewal. No credential data crosses the bridge.
const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

// The VM's loopback HTTPS proxy runs on this event loop. Even login --status
// may need the network to validate or refresh the session in a fresh guest.
async function signedIn(bin, env) {
  const child = spawn(bin, bin === 'claude' ? ['auth', 'status', '--json'] : ['login', '--status'], {
    env,
    stdio: 'ignore',
    timeout: 20000,
    killSignal: 'SIGKILL',
  });
  const [code] = await once(child, 'close');
  return code === 0;
}

async function browser(env, bridge) {
  const server = net.createServer((socket) => {
    let url = '';
    socket.on('error', () => socket.destroy());
    socket.on('data', (b) => {
      url += b.toString();
      if (url.length > 16384) process.exit(2);
    });
    socket.on('end', () => {
      server.close();
      const redirect = new URL(new URL(url).searchParams.get('redirect_uri'));
      if (redirect.hostname !== 'localhost' || !redirect.port) process.exit(2);
      const control = net.connect('/run/signin');
      control.on('close', () => process.exit(2));
      control.on('data', (b) => {
        for (const byte of b)
          if (byte === 99)
            bridge(net.connect('/run/callback'), net.connect(Number(redirect.port), '127.0.0.1'));
      });
      control.write(url + '\n');
    });
  });
  await once(server.listen('/tmp/cli-open'), 'listening');
  const open = '/tmp/xdg-open';
  fs.writeFileSync(
    open,
    `#!/usr/local/bin/node
require('node:net').connect('/tmp/cli-open').end(process.argv.at(-1));
`,
    { mode: 0o700 }
  );
  Object.assign(env, { DISPLAY: ':0', BROWSER: open, PATH: '/tmp:' + env.PATH });
}

module.exports = async function account(options, env, bridge) {
  const { bin, action } = options;
  const claude = bin === 'claude';
  if (!claude && bin !== 'agy') process.exit(2);
  env.HOME = '/account/home';
  const cwd = '/tmp/client';
  fs.mkdirSync(cwd, { mode: 0o700 });
  process.chdir(cwd);
  // No repository, instructions, untrusted plugins or user CLI config from the Mac.
  const mcp = env.HOME + '/.gemini/config';
  if (!claude) {
    fs.mkdirSync(mcp, { recursive: true });
    fs.writeFileSync(
      mcp + '/mcp_config.json',
      JSON.stringify({
        mcpServers:
          action === 'run' && fs.existsSync('/run/workspace')
            ? {
                workspace: { command: '/usr/local/bin/node', args: ['/input/relay.cjs'] },
              }
            : {},
      })
    );
  }
  if (action === 'login') {
    await browser(env, bridge);
    // A PTY keeps the CLI's interactive browser flow available. Suppress the
    // entire terminal stream including fallback URLs and account identifiers.
    const child = spawn(
      'script',
      ['-qefc', claude ? 'claude auth login --claudeai' : 'agy login', '/dev/null'],
      { env, stdio: ['pipe', 'ignore', 'ignore'] }
    );
    const [code] = await once(child, 'close');
    // Keep a successful login even if the subsequent fresh VM's status
    // or project check fails. Only that second VM can enable the profile.
    process.exit(code === 0 ? 0 : 1);
  }
  if (action === 'logout') {
    const child = spawn(bin, claude ? ['auth', 'logout'] : ['logout'], { env, stdio: 'ignore' });
    const [code] = await once(child, 'close');
    process.exit(code === 0 ? 0 : 1);
  }
  if (!(await signedIn(bin, env))) process.exit(78);
  if (action === 'status') process.exit(0);
  if (action !== 'run') process.exit(2);
  const child = spawn(bin, options.args, { env, stdio: 'inherit' });
  const [code] = await once(child, 'close');
  if (code && !(await signedIn(bin, env))) process.exit(78);
  process.exit(code ?? 1);
};

module.exports.signedIn = signedIn;
