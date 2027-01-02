import { stripVTControlCharacters } from 'node:util';
import chalk, { Chalk, type ColorSupportLevel } from 'chalk';
import ora from 'ora';
import stringWidth from 'string-width';
import { version } from '../package.json';
import type { CloudStatus, MeshStatus, PairingSession, TrustedDevicesList } from './local.js';
import { renderTerminalQR } from './qr.js';

type Output = { out: (line: string) => void; err: (line: string) => void };
type Account = Extract<CloudStatus, { signedIn: true }>;

const commands = [
  ['Local', [
    ['start', 'Start Rodeo for this directory'],
    ['status', 'Show workspace, account, devices'],
    ['setup:apple', 'Build the VM image for Goals'],
    ['--version', 'Print the installed version'],
  ]],
  ['Account', [
    ['login', 'Use GitHub or --provider google'],
    ['logout', 'Sign out on this Mac'],
  ]],
  ['Remote access', [
    ['connect', 'Share Rodeo with your devices'],
    ['disconnect', 'Leave the device mesh'],
    ['pair', 'Pair a trusted phone via QR code'],
    ['devices', 'Manage locally approved devices'],
  ]],
] as const;

// Keep scripts, background logs and non-interactive terminals free of cursor controls.
export function terminalLevel(): ColorSupportLevel {
  const { CI, NO_COLOR, TERM } = process.env;
  return process.stdout.isTTY && CI === undefined && !NO_COLOR && TERM !== 'dumb' ? chalk.level : 0;
}

function clean(text: string) {
  return stripVTControlCharacters(text).replace(/\p{Cc}/gu, ' ');
}

export function createUI({ out, err }: Output, level: ColorSupportLevel = 0, columns = 80) {
  const c = new Chalk({ level });
  const pretty = level > 0;
  const accent = level > 1 ? c.hex('#b3a8ff') : c.magenta;
  const warm = level > 1 ? c.hex('#ffb783') : c.yellow;
  const ridge = '▂▅▇▃▆▂';
  const paint = (frame: string) => accent(frame.slice(0, 3)) + warm(frame.slice(3));
  const brand = paint(ridge) + '  ' + c.bold('Rodeo') + c.dim('  v' + version);
  const header = (state: string) => '\n  ' + brand + (columns < 40 ? '\n  ' : '    ') + state;
  const link = c.cyan.underline;
  const hint = (command: string) => c.dim('  →  ') + accent('rodeo ' + command);
  const row = (label: string, value: string) => {
    const labelWidth = 13;
    const stacked = columns < 44 || stringWidth(value) + labelWidth + 2 > columns;
    out('  ' + c.dim(stacked ? label : label.padEnd(labelWidth)) + (stacked ? '\n    ' : '') + value);
  };

  function help(error?: string) {
    const lines = [];
    if (error) lines.push(pretty ? '  ' + c.red.bold('× ') + error : error);
    if (pretty && !error) {
      const palette = level > 1
        ? ['#b3a8ff', '#d5a4ec', '#eea3cb', '#ffa9a8', '#ffb783'].map(hex => c.hex(hex))
        : [accent, accent, c.red, warm, warm];
      const logo = (line: string) => '  ' + line.split(' ').map((letter, i) => palette[i](letter)).join(' ');
      lines.push('', logo('█▀█ █▀█ █▀▄ █▀▀ █▀█'), logo('█▀▄ █▄█ █▄▀ ██▄ █▄█') + c.dim('  v' + version), '');
    }
    lines.push((pretty ? '  ' : '') + c.dim('Usage: ') + c.bold('rodeo') + accent(' <command>'));
    for (const [group, entries] of commands) {
      lines.push('', '  ' + c.bold(group));
      for (const [name, description] of entries) {
        const command = 'rodeo ' + name;
        const stacked = pretty && columns < 58;
        lines.push('    ' + accent(stacked ? command : command.padEnd(19)) + (stacked ? '\n      ' : '') + description);
      }
    }
    lines.push('', '  ' + c.dim('Default port 4310 · Override with PORT'));
    (error ? err : out)(lines.join('\n'));
  }

  function running(url: string, repoRoot: string, started = false) {
    if (!pretty) {
      if (!started) out(`Rodeo is running at ${url} for ${clean(repoRoot)}.`);
      return;
    }
    out(header(c.green('● Running')) + '\n');
    row('Dashboard', link(url));
    row('Workspace', clean(repoRoot));
    if (started) out('\n  ' + c.dim('Ctrl+C stops the listener. Active sessions continue.'));
  }

  function account(cloud: Account, action: 'status' | 'login' | 'already') {
    const { name, handle } = cloud.account;
    const user = clean(name) + (handle ? ' (' + accent('@' + clean(handle)) + ')' : '');
    const device = cloud.device && clean(cloud.device.name);
    const message = action === 'already' ? 'Already signed in' : 'Signed in';
    if (!pretty) {
      const registration = device ? 'This Mac is registered as ' + device + '.' : 'This Mac is not registered yet.';
      out(`${message} as ${user}. ${registration}`);
      return;
    }
    if (action !== 'status') success(message);
    row('Account', user);
    row('This Mac', device || c.yellow('Not registered'));
  }

  function mesh(status?: MeshStatus) {
    if (!status?.enabled) {
      if (pretty) row('Mesh', 'Disconnected' + hint('connect'));
      else out('Not connected to your other devices. Run `rodeo connect`.');
      return;
    }
    if (!status.connected) {
      const detail = status.error ? ' Last error: ' + clean(status.error) : '';
      if (pretty) row('Mesh', c.yellow('◌ Connecting') + detail);
      else out('Connecting to Rodeo cloud…' + detail);
      return;
    }
    const peers = status.peers.filter(p => p.ready);
    const others = peers.length === 1 ? '1 other device' : `${peers.length} other devices`;
    const addr = clean(status.addr ?? 'unavailable');
    if (!pretty) {
      out(`Connected to Rodeo cloud as ${addr} with ${others}.`);
      for (const p of peers) out(`  ${clean(p.name).padEnd(28)} ${clean(p.addr)}`);
      return;
    }
    row('Mesh', c.green('● Connected') + c.dim(' · ' + others));
    row('Address', addr);
    row('Remote', link('https://rdo.run/dashboard'));
    if (peers.length) out('\n  ' + c.bold('Connected devices'));
    for (const p of peers) {
      out('    ' + c.green('● ') + clean(p.name));
      out('      ' + c.dim(clean(p.addr)));
    }
  }

  function success(text: string) {
    out(pretty ? '  ' + c.green('✓ ') + text : text);
  }

  function error(text: string) {
    err(pretty ? '  ' + c.red.bold('× ') + clean(text).replace(/`([^`]+)`/g, (_, command) => accent(command)) : clean(text));
  }

  async function wait<T>(text: string, work: () => Promise<T>): Promise<T> {
    if (!pretty || !process.stderr.isTTY) return work();
    const spinner = ora({
      text, indent: 2, color: false, discardStdin: false,
      spinner: {
        interval: 100,
        frames: Array.from(ridge, (_, i) => paint(ridge.slice(i) + ridge.slice(0, i))),
      },
    });
    // Fast local requests should never flash a loader or delay completion.
    const timer = setTimeout(() => spinner.start(), 120);
    try {
      return await work();
    } finally {
      clearTimeout(timer);
      spinner.stop();
    }
  }

  function devices(list: TrustedDevicesList) {
    const mode = list.enforced ? 'Enforced (Mac allowlist)' : 'Off (account-wide)';
    const onceSessions = (list.activeSessions ?? []).filter(s => s.mode === 'allow_once');
    if (!pretty) {
      out(`Local device approval: ${mode}`);
      if (!list.devices.length && !onceSessions.length) {
        out('No locally approved devices.');
        return;
      }
      for (const d of list.devices) {
        const label = d.name ? `${clean(d.name)} (${clean(d.deviceId)})` : clean(d.deviceId);
        const exp = d.expired ? ' [expired]' : d.expiresAt ? ` [expires ${clean(d.expiresAt)}]` : '';
        out(`  ${label}  role=${clean(d.role)}${exp}`);
      }
      for (const s of onceSessions) {
        out(`  ${clean(s.browserName)} (${clean(s.browserDeviceId)})  role=browser [allow-once, expires ${clean(s.expiresAt)}]`);
      }
      return;
    }
    row('Trust root', list.enforced ? c.green('● Enforced') + c.dim(' · Mac allowlist') : c.yellow('○ Off') + c.dim(' · account-wide'));
    if (!list.devices.length && !onceSessions.length) {
      row('Devices', c.dim('None approved locally'));
      return;
    }
    out('\n  ' + c.bold('Locally approved devices'));
    for (const d of list.devices) {
      const label = d.name ? `${clean(d.name)} ${c.dim('(' + clean(d.deviceId) + ')')}` : clean(d.deviceId);
      const badge = d.expired ? c.red('expired') : c.green(clean(d.role));
      out('    ' + badge + '  ' + label);
    }
    for (const s of onceSessions) {
      const label = `${clean(s.browserName)} ${c.dim('(' + clean(s.browserDeviceId) + ' · allow once)')}`;
      out('    ' + c.cyan('browser') + '  ' + label);
    }
  }

  function pairQR(session: PairingSession) {
    if (pretty) {
      out(header(c.dim('Pair device · PQ hybrid')) + '\n');
    }
    if (session.uri) {
      out(renderTerminalQR(session.uri));
      out('');
    }
    if (!pretty) {
      out(`Scan this QR code in the Rodeo app to pair with ${clean(session.macName)}.`);
      if (session.uri) out(`Pairing URI: ${clean(session.uri)}`);
      return;
    }
    row('Mac', clean(session.macName));
    row('Expires', clean(session.expiresAt));
    if (session.uri) row('URI', c.dim(clean(session.uri)));
    out('\n  ' + c.dim('Scan this QR code in the Rodeo iOS/Android app.'));
  }

  function pairClaim(session: PairingSession) {
    const claim = session.claim;
    if (!claim) return;
    if (!pretty) {
      out(`Device "${clean(claim.deviceName)}" (${clean(claim.deviceId)}) requested admin pairing.`);
      out(`Confirmation code: ${clean(claim.confirmCode)}`);
      return;
    }
    out('');
    row('Device', c.bold(clean(claim.deviceName)) + c.dim(' (' + clean(claim.deviceId) + ')'));
    row('Verify code', c.green.bold(clean(claim.confirmCode)));
  }

  return {
    pretty, help, running, account, mesh, devices, pairQR, pairClaim, success, error, wait,
    version: () => out(version),
    stopped() {
      if (pretty) out(header(c.yellow('○ Stopped')) + '\n' + hint('start'));
      else out('Rodeo isn’t running. Start it with `rodeo start`.');
    },
    signedOut() {
      if (pretty) {
        row('Account', 'Not signed in');
        row('Google', accent('rodeo login --provider google'));
        row('GitHub', accent('rodeo login'));
      } else out('Not signed in. Run `rodeo login` for GitHub or `rodeo login --provider google` for Google.');
    },
    switchAccount(command: string) {
      const logout = pretty ? accent('rodeo logout') : '`rodeo logout`';
      const login = pretty ? accent(command) : '`' + command + '`';
      out('Linked Google and GitHub sign-ins share this pairing.');
      out('To transfer ownership, revoke this Mac at https://rdo.run/dashboard first.');
      out(`Then run ${logout} and ${login} locally. Revoking disconnects remote access.`);
    },
    background() {
      out((pretty ? '  ' : '') + c.dim('Starting Rodeo in the background…'));
    },
    browser(url: string, provider: string) {
      out(pretty ? '  ' + accent('↗ ') + `Sign in with ${provider} in your browser. Use this link if needed.` :
        `Opening your browser to sign in with ${provider}. If it doesn’t open, visit:`);
      out(link(clean(url)));
    },
  };
}
