import { contextBridge, ipcRenderer } from 'electron';
import type { RodeoDesktopBridge } from './bridge.js';

declare const SOURCE_REF: string;

const bridge: RodeoDesktopBridge = {
  isDesktop: true,
  sourceRef: SOURCE_REF,
  beep: () => ipcRenderer.invoke('rodeo:beep'),
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('rodeo:get-version'),
  notify: (title, body, view) => ipcRenderer.invoke('rodeo:notify', { title, body, view }),
  pickFolder: () => ipcRenderer.invoke('rodeo:pick-folder'),
  openExternal: (url) => ipcRenderer.invoke('rodeo:open-external', url),
  setTheme: (theme) => ipcRenderer.invoke('rodeo:set-theme', theme),
  setBadgeCount: (count) => ipcRenderer.invoke('rodeo:set-badge-count', count),
  openLogs: () => ipcRenderer.invoke('rodeo:open-logs'),
  openDataFolder: () => ipcRenderer.invoke('rodeo:open-data-folder'),
  retryStartup: () => ipcRenderer.invoke('rodeo:retry-startup'),
  onNavigate: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, view: string) => {
      if (typeof view === 'string') handler(view);
    };
    ipcRenderer.on('rodeo:navigate', listener);
    return () => ipcRenderer.removeListener('rodeo:navigate', listener);
  },
};

contextBridge.exposeInMainWorld('rodeoDesktop', bridge);

// Stamp desktop/platform attributes on <html> as early as possible so CSS
// can render native macOS titlebar drag regions and traffic-light clearance
// without layout shift.
function applyDesktopAttrs(): void {
  const root = document.documentElement;
  if (!root) return;
  root.dataset.desktop = 'true';
  root.dataset.platform = process.platform;
}

if (typeof document !== 'undefined') {
  applyDesktopAttrs();
  document.addEventListener('DOMContentLoaded', applyDesktopAttrs, { once: true });
  ipcRenderer.on('rodeo:fullscreen-change', (_event, isFullScreen: boolean) => {
    if (document.documentElement) {
      document.documentElement.dataset.fullscreen = isFullScreen ? 'true' : 'false';
    }
  });
}

// Auto-unlock the local dashboard in Electron using the workspace token so
// desktop users don't have to copy/paste the token on launch.
if (typeof window !== 'undefined' && ['127.0.0.1', 'localhost'].includes(window.location.hostname)) {
  try {
    const token = ipcRenderer.sendSync('rodeo:get-local-token') as string | null;
    if (token) {
      window.sessionStorage.setItem('rodeo.local.access', token);
    }
  } catch {
    // Fall back to the standard unlock prompt if IPC or storage is unavailable.
  }
}
