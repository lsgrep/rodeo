import { siteFont, siteTheme } from '../theme';
import { auth } from './supabase';

// The dashboard embeds a connected Mac's workspace on a separate origin.
const GATEWAY_API = 'https://api.rdo.run/v1/gateway';
export function remoteOrigin(device: string) {
  if (!/^[a-z0-9-]+$/.test(device)) throw Error('Invalid device ID');
  return `https://${device}.remote.rdo.run`;
}

// The relay records last seen every minute while a device is connected.
const ONLINE_WITHIN_MS = 150_000;

export type GatewayStatus = { enabled: boolean; device_id?: string };

export function isOnline(lastSeen: string | null, now = Date.now()): boolean {
  return !!lastSeen && now - Date.parse(lastSeen) < ONLINE_WITHIN_MS;
}

// The login travels in the fragment, so it never reaches a server log.
export function remoteConnectUrl(token: string, deviceId: string): string {
  const params = new URLSearchParams({ token, theme: siteTheme(), font: siteFont() });
  return `${remoteOrigin(deviceId)}/_rodeo/connect#${params}`;
}

async function accessToken(): Promise<string> {
  const { data } = await auth().getSession();
  if (!data.session) throw Error('Sign in again.');
  return data.session.access_token;
}

async function call(method: 'GET' | 'POST' | 'DELETE', query = ''): Promise<GatewayStatus> {
  const res = await fetch(GATEWAY_API + query, { method, headers: { Authorization: 'Bearer ' + (await accessToken()) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Error((body as { error?: string }).error ?? `Browser access answered ${res.status}`);
  return body as GatewayStatus;
}

export const endSessions = () => call('DELETE', '?sessions=end');
export const gatewayStatus = () => call('GET');
export const enableGateway = () => call('POST');
export const disableGateway = () => call('DELETE');

export async function openUrl(deviceId: string): Promise<string> {
  return remoteConnectUrl(await accessToken(), deviceId);
}
