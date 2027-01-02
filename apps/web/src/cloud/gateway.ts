import { languageChoice } from '../homeLanguages';
import type { ProviderId } from '@rodeo/protocol';
import { siteFont, siteTheme } from '../theme';
import { auth } from './supabase';

// The dashboard embeds a connected Mac's workspace on a separate origin.
const GATEWAY_API = 'https://api.rdo.run/v1/gateway';
export function remoteOrigin(label: string) {
  if (!label || label.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label)) throw Error('Invalid machine hostname');
  return `https://${label}.remote.rdo.run`;
}

// The relay records last seen every minute while a device is connected.
const ONLINE_WITHIN_MS = 150_000;

export type GatewayStatus = { enabled: boolean; device_id?: string };

export function isOnline(lastSeen: string | null, now = Date.now()): boolean {
  return !!lastSeen && now - Date.parse(lastSeen) < ONLINE_WITHIN_MS;
}

// The login travels in the fragment, so it never reaches a server log.
export function remoteConnectUrl(token: string, remoteName: string): string {
  const params = new URLSearchParams({ token, theme: siteTheme(), font: siteFont(), siteLanguage: languageChoice() });
  return `${remoteOrigin(remoteName)}/_rodeo/connect#${params}`;
}

export class SignInRequired extends Error {
  constructor() {
    super('Sign in again to check browser access. Your Mac stays paired.');
  }
}

async function browserSession(refresh = false) {
  const { data, error } = refresh ? await auth().refreshSession() : await auth().getSession();
  if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
    throw Error('Could not check your sign-in. Try again.');
  }
  if (!data.session) throw new SignInRequired();
  return data.session;
}

async function call(method: 'GET' | 'POST' | 'DELETE', query = ''): Promise<GatewayStatus> {
  const send = (token: string) => fetch(GATEWAY_API + query, {
    method, headers: { Authorization: 'Bearer ' + token }, cache: 'no-store',
  });
  const session = await browserSession();
  let res = await send(session.access_token);
  // The gateway rejects an invalid session before running the action. Retry
  // only that response, once, and never replay an action on another account.
  if (res.status === 401) {
    const fresh = await browserSession(true);
    if (fresh.user.id !== session.user.id) throw Error('Your account changed. Reload the dashboard.');
    res = await send(fresh.access_token);
    if (res.status === 401) throw new SignInRequired();
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Error((body as { error?: string }).error ?? `Browser access answered ${res.status}`);
  if (!query && (typeof body?.enabled !== 'boolean' || (body.enabled && !body.device_id))) {
    throw Error('Could not check browser access.');
  }
  return body as GatewayStatus;
}

export const endSessions = () => call('DELETE', '?sessions=end');
export const gatewayStatus = () => call('GET');
export const enableGateway = () => call('POST');
export const disableGateway = () => call('DELETE');

export async function openUrl(remoteName: string): Promise<string> {
  return remoteConnectUrl((await browserSession()).access_token, remoteName);
}

// Only the signed-in dashboard can start another login. Use a short-lived
// gateway frame to replace the HttpOnly cookie without reloading the workspace
// or handing its JavaScript an account token.
export function linkRemoteSession(workspace: Window, remoteName: string) {
  const origin = remoteOrigin(remoteName);
  let pending: HTMLIFrameElement | undefined;
  let timer: number;
  let nextAttempt = 0;

  function clear() {
    window.clearTimeout(timer);
    pending?.remove();
    pending = undefined;
  }

  async function receive(event: MessageEvent) {
    if (event.origin !== origin) return;
    if (pending && event.source === pending.contentWindow && event.data?.type === 'rodeo:session-result') {
      clear();
      const status = event.data.status;
      if (status === 200 || status === 401 || status === 403) {
        workspace.postMessage({ type: 'rodeo:session-result', status }, origin);
      }
      return;
    }
    if (event.source !== workspace || event.data?.type !== 'rodeo:renew-session') return;
    if (pending || document.hidden || Date.now() < nextAttempt) return;
    nextAttempt = Date.now() + 30_000;
    const frame = pending = document.createElement('iframe');
    timer = window.setTimeout(clear, 15_000);
    try {
      const url = await openUrl(remoteName);
      if (pending !== frame) return;
      frame.hidden = true;
      frame.src = url + '&renew=1';
      document.body.append(frame);
    } catch {
      if (pending === frame) clear();
    }
  }

  window.addEventListener('message', receive);
  return () => {
    window.removeEventListener('message', receive);
    clear();
  };
}

export type SharedFile = { name: string; content: string; savedAt: number; expires: number };

/** The gateway refused the link: it expired, was revoked or belongs to another account. */
export class AccessDenied extends Error {}

export async function readSharedFile(invitation: string, signal: AbortSignal): Promise<SharedFile> {
  const response = await fetch('https://api.rdo.run/v1/snapshots', {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + (await browserSession()).access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ invitation }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    const message = result.error || 'Could not open this snapshot.';
    throw response.status === 403 ? new AccessDenied(message) : Error(message);
  }
  return response.json();
}

export type WorkspaceAction =
  | { op: 'status' | 'revoke' }
  | { op: 'invite'; minutes: number }
  | { op: 'approveSolo'; requestId: string; providers: ProviderId[] };

export type WorkspaceState =
  | { phase: 'idle' }
  | { phase: 'invited'; isolated: boolean; providers: ProviderId[]; expires: number; link: string }
  | { phase: 'waiting'; isolated: boolean; providers: ProviderId[]; expires: number; name: string; requestId: string }
  | { phase: 'active'; isolated: boolean; providers: ProviderId[]; expires: number; name: string };

export async function workspaceAction(device: string, action: WorkspaceAction, signal: AbortSignal): Promise<WorkspaceState> {
  const response = await fetch('https://api.rdo.run/v1/workspaces', {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + (await browserSession()).access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ device, ...action }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.phase) throw Error(result?.error || 'Cannot reach the workspace service.');
  if (result.phase === 'invited' && !/^https:\/\/guest\.remote\.rdo\.run\/#invite=[\w-]{43}$/.test(result.link)) {
    throw Error('Invalid workspace link. Revoke access and try again.');
  }
  return result;
}
