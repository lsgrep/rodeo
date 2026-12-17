import React, { useEffect, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { House, Laptop, LogOut } from 'lucide-react';
import type { User } from '@supabase/auth-js';
import { disableGateway, enableGateway, endSessions, gatewayStatus, isOnline, type GatewayStatus } from '../cloud/gateway';
import { rest } from '../cloud/rest';
import { auth, currentUser, identity } from '../cloud/supabase';
import { formatCompactDate, formatRelativeOnly } from '../utils/time';
import { siteFont, siteTheme } from '../theme';
import { ThemeSwitcher } from './ThemeSwitcher';
import { Avatar, SignInPanel } from './Account';
import { BrowserAccess, ConfirmBrowserAccess, RemotePanel } from './RemoteAccess';

type Device = {
  id: string;
  owner_id: string;
  name: string;
  platform: string | null;
  app_version: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

type Account = { user: User; plan: string; devices: Device[] };

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; account: Account };

async function loadAccount(user: User): Promise<Account> {
  const db = rest();
  const [profile, devices] = await Promise.all([
    db.from('profiles').select('plan').eq('id', user.id).maybeSingle(),
    db
      .from('devices')
      .select('id, owner_id, name, platform, app_version, last_seen_at, revoked_at, created_at')
      .order('created_at', { ascending: false }),
  ]);
  if (profile.error) throw profile.error;
  if (devices.error) throw devices.error;
  return { user, plan: profile.data?.plan ?? 'free', devices: devices.data ?? [] };
}

export function Dashboard() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    async function load() {
      const user = await currentUser();
      if (!user) return setState({ kind: 'signed-out' });
      setState({ kind: 'ready', account: await loadAccount(user) });
    }
    load().catch((e) => setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }));
    const { data } = auth().onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setState({ kind: 'signed-out' });
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <div className="home-shell">
      <div className="home-backdrop" aria-hidden="true" />
      <header className="home-header">
        <a href="/" className="home-brand">
          <span aria-hidden="true" className="rodeo-mark" />
          <span className="home-brand-word">Rodeo</span>
        </a>
        <div className="home-actions">
          <ThemeSwitcher loadTheme={siteTheme} loadFont={siteFont} />
          {state.kind === 'ready' && <AccountMenu account={state.account} />}
        </div>
      </header>
      <main className="dashboard-main">
        {state.kind === 'loading' && <p className="dashboard-note">Loading your account…</p>}
        {state.kind === 'error' && (
          <p className="dashboard-note signin-error" role="alert">
            Could not load your account: {state.message}
          </p>
        )}
        {state.kind === 'signed-out' && (
          <div className="dashboard-signin">
            <SignInPanel next="/dashboard" title={<h1>Sign in to Rodeo</h1>} />
          </div>
        )}
        {state.kind === 'ready' && <Devices account={state.account} />}
      </main>
    </div>
  );
}

function AccountMenu({ account }: { account: Account }) {
  const who = identity(account.user);

  async function signOut() {
    try { await endSessions(); }
    catch { window.alert('Could not end remote sessions. Disconnect Rodeo on each Mac to stop remote access.'); }
    await auth().signOut();
    window.location.assign('/');
  }

  return (
    <Menu.Root>
      <Menu.Trigger className="account-trigger" aria-label={'Account, signed in as ' + who.name}>
        <Avatar who={who} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ui-positioner" align="end" sideOffset={8} collisionPadding={10}>
          <Menu.Popup className="account-menu">
            <div className="account-who">
              <strong>{who.name}</strong>
              <span>{who.handle ? '@' + who.handle + ' · GitHub' : who.email}</span>
              <span className="account-pill">{account.plan[0].toUpperCase() + account.plan.slice(1)} plan</span>
            </div>
            <Menu.LinkItem className="account-menu-item" href="/">
              <House size={14} aria-hidden="true" />
              Rodeo home
            </Menu.LinkItem>
            <Menu.Item className="account-menu-item" onClick={() => void signOut()}>
              <LogOut size={14} aria-hidden="true" />
              Sign out
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function deviceStatus(device: Device): { label: string; tone?: 'warn' | 'ok' } {
  if (device.revoked_at) return { label: 'Revoked', tone: 'warn' };
  if (isOnline(device.last_seen_at)) return { label: 'Online', tone: 'ok' };
  if (!device.last_seen_at) return { label: 'Never connected' };
  return { label: 'Last seen ' + formatRelativeOnly(device.last_seen_at) };
}

function Devices({ account }: { account: Account }) {
  const { user } = account;
  // The gateway is a device too, but it shows up as the browser access setting.
  const [gateway, setGateway] = useState<GatewayStatus>();
  const [rows, setRows] = useState(account.devices);
  const devices = rows.filter(d => d.id !== gateway?.device_id);
  const [open, setOpen] = useState<Device | null>(null);
  const [confirm, setConfirm] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    gatewayStatus().then(setGateway, (e) => setError(message(e)));
  }, []);

  async function revoke(device: Device) {
    if (!window.confirm('Revoke ' + device.name + '? It will need to register a new key to reconnect.')) return;
    setBusy(true);
    setError(undefined);
    try {
      const revoked_at = new Date().toISOString();
      const result = await rest().from('devices').update({ revoked_at }).eq('id', device.id).select('id').single();
      if (result.error) throw result.error;
      setRows(current => current.map(row => row.id === device.id ? { ...row, revoked_at } : row));
      if (open?.id === device.id) setOpen(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  function openDevice(device: Device) {
    setError(undefined);
    if (gateway?.enabled) setOpen(device);
    else setConfirm(device);
  }

  async function change(action: () => Promise<GatewayStatus>, then: (status: GatewayStatus) => void) {
    setBusy(true);
    setError(undefined);
    try {
      const status = await action();
      setGateway(status);
      then(status);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="devices-title">
      <div className="dashboard-title">
        <h1 id="devices-title">Devices</h1>
        <p>Macs paired with your account. Paired Macs can be reached remotely and connected to runners.</p>
      </div>
      {error && (
        <p className="signin-error dashboard-error" role="alert">
          {error}
        </p>
      )}
      {confirm && (
        <ConfirmBrowserAccess
          name={confirm.name}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() =>
            void change(enableGateway, () => {
              setOpen(confirm);
              setConfirm(null);
            })
          }
        />
      )}
      {open && <RemotePanel key={open.id} device={open} onClose={() => setOpen(null)} />}
      {devices.length === 0 ? (
        <div className="dashboard-card dashboard-empty">
          <Laptop size={22} aria-hidden="true" />
          <h2>No devices yet</h2>
          <p>
            Run <code>rodeo login</code> on a Mac to add it. It signs in with GitHub and registers the Mac with its own
            device key.
          </p>
        </div>
      ) : (
        <div className="dashboard-card">
          <table className="device-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Status</th>
                <th>Access</th>
                <th>Added</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => {
                const status = deviceStatus(device);
                return (
                  <tr key={device.id} className={device.revoked_at ? 'revoked' : undefined}>
                    <td>
                      <strong>{device.name}</strong>
                      <span>{[device.platform, device.app_version && 'Rodeo ' + device.app_version].filter(Boolean).join(' · ')}</span>
                    </td>
                    <td>
                      <span className={'account-pill' + (status.tone ? ' ' + status.tone : '')}>{status.label}</span>
                    </td>
                    <td>{device.owner_id === user.id ? 'Owner' : 'Shared with you'}</td>
                    <td>{formatCompactDate(device.created_at)}</td>
                    <td className="device-actions">
                      {device.owner_id === user.id && !device.revoked_at && (
                        <button
                          type="button"
                          className="account-button"
                          disabled={busy || !isOnline(device.last_seen_at)}
                          title={isOnline(device.last_seen_at) ? undefined : 'Run `rodeo connect` on this Mac first'}
                          onClick={() => openDevice(device)}
                        >
                          Open
                        </button>
                      )}
                      {device.owner_id === user.id && !device.revoked_at && (
                        <button type="button" className="account-button" disabled={busy || !gateway} onClick={() => void revoke(device)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <BrowserAccess
        status={gateway}
        busy={busy}
        onTurnOff={() => void change(disableGateway, () => setOpen(null))}
      />
    </section>
  );
}
