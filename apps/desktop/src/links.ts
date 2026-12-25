// Only the current listener may host the authenticated workspace. Other local
// web servers (even on loopback) must open outside the Electron window.
export function isWorkspaceUrl(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url);
    return !!origin && parsed.protocol === 'http:' && parsed.origin === origin
      && parsed.pathname === '/arena' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}
