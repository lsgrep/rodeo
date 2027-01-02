import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  screen,
  shell,
} from 'electron';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isWebLink, isWorkspaceUrl } from './links.js';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  connectCloud,
  disconnectCloud,
  getCloudStatus,
  logoutCloud,
  startCloudLogin,
  type CloudStatus,
  type LoginProvider,
} from './cloud.js';
import { parseDeepLink } from './deep-link.js';
import { hydrateShellEnv } from './env.js';
import { attachContextMenu, buildApplicationMenu, buildDockMenu, type AppMenuActions } from './menu.js';
import {
  readAuthToken,
  readRecentDesktopLog,
  resolveBackendPaths,
  ServerManager,
  type ServerStatusSnapshot,
} from './server.js';
import { renderSplashHtml } from './splash.js';
import { createTrayController, type TrayController } from './tray.js';
import { loadWindowState, saveWindowState, type WindowBounds } from './window-state.js';

const PORT = process.env.PORT || '4310';
let serverUrl = '';
const MAX_AUTO_RESTARTS = 3;

const windows = new Set<BrowserWindow>();
let primaryWindow: BrowserWindow | null = null;
let trayController: TrayController | null = null;
let serverManager: ServerManager | null = null;
const resolvedDataDir = path.resolve(process.env.RODEO_DATA_DIR || path.join(homedir(), '.rodeo-core'));
let lastBackgroundColor = '#141413';
let isQuitting = false;
let pendingDeepLink: string | null = null;
let autoRestartAttempts = 0;
let cloudStatus: CloudStatus | null = null;
let cloudPendingAction: string | undefined;
let cloudPollTimer: NodeJS.Timeout | null = null;

async function projectDirectory(win: BrowserWindow): Promise<string | undefined> {
  if (!app.isPackaged) return path.resolve(import.meta.dirname, '../../..');
  // Finder starts in /, which must never become an agent's default project.
  const file = path.join(resolvedDataDir, 'desktop-project.json');
  try {
    const { directory } = JSON.parse(readFileSync(file, 'utf8'));
    if (path.isAbsolute(directory) && statSync(directory).isDirectory()) return directory;
  } catch {
    // First launch, or the saved project moved.
  }
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose your Rodeo project',
    message: 'Choose a trusted project folder for local agents to work in.',
    properties: ['openDirectory', 'createDirectory'],
  });
  const directory = result.filePaths[0];
  if (!directory) return;
  mkdirSync(resolvedDataDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ directory }), { mode: 0o600 });
  return directory;
}

function isLocalUrl(rawUrl: string): boolean {
  return serverManager?.getStatus().state === 'running' && isWorkspaceUrl(rawUrl, serverUrl);
}

function getActiveWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  if (primaryWindow && !primaryWindow.isDestroyed()) return primaryWindow;
  for (const win of windows) {
    if (!win.isDestroyed()) return win;
  }
  return null;
}

function focusOrCreateWindow(targetUrl = `${serverUrl}/arena`): BrowserWindow {
  const existing = getActiveWindow();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing;
  }
  const win = createWindow();
  if (isLocalUrl(targetUrl)) void win.loadURL(targetUrl);
  return win;
}

function navigateToView(view: string): void {
  if (serverManager?.getStatus().state !== 'running') return;
  const win = focusOrCreateWindow();
  const currentUrl = win.webContents.getURL();
  if (isLocalUrl(currentUrl)) {
    win.webContents.send('rodeo:navigate', view);
  } else {
    void win.loadURL(`${serverUrl}/arena#${encodeURIComponent(view)}`);
  }
}

function handleDeepLink(rawUrl: string): void {
  const parsed = parseDeepLink(rawUrl);
  if (!parsed) return;
  if (!serverManager || serverManager.getStatus().state !== 'running') {
    pendingDeepLink = rawUrl;
    return;
  }
  const win = focusOrCreateWindow(`${serverUrl}${parsed.urlPath}`);
  if (parsed.view && parsed.urlPath === `/arena#${parsed.view}` && isLocalUrl(win.webContents.getURL())) {
    win.webContents.send('rodeo:navigate', parsed.view);
  } else {
    void win.loadURL(`${serverUrl}${parsed.urlPath}`);
  }
}

function getDisplayWorkAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

function persistWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const isFullScreen = win.isFullScreen();
  const isMaximized = win.isMaximized();
  const bounds = isFullScreen || isMaximized ? win.getNormalBounds() : win.getBounds();
  const state: WindowBounds = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized,
    isFullScreen,
    backgroundColor: lastBackgroundColor,
  };
  saveWindowState(resolvedDataDir, state);
}

function createWindow(offset = 0): BrowserWindow {
  const saved = loadWindowState(resolvedDataDir, getDisplayWorkAreas());
  if (saved.backgroundColor) {
    lastBackgroundColor = saved.backgroundColor;
  }

  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: typeof saved.x === 'number' ? saved.x + offset : undefined,
    y: typeof saved.y === 'number' ? saved.y + offset : undefined,
    minWidth: 900,
    minHeight: 600,
    title: 'Rodeo',
    backgroundColor: lastBackgroundColor,
    show: false,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 15 },
        }
      : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  windows.add(win);
  if (!primaryWindow || primaryWindow.isDestroyed()) {
    primaryWindow = win;
  }

  if (saved.isMaximized && offset === 0) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    win.show();
    if (saved.isFullScreen && offset === 0) {
      win.setFullScreen(true);
    }
  });

  attachContextMenu(win);

  const sendFullscreen = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('rodeo:fullscreen-change', win.isFullScreen());
    }
  };
  win.on('enter-full-screen', sendFullscreen);
  win.on('leave-full-screen', sendFullscreen);
  win.webContents.on('did-finish-load', sendFullscreen);

  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => persistWindowBounds(win), 250);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const guard = (event: Electron.Event, url: string) => {
    if (isLocalUrl(url)) return;
    event.preventDefault();
    if (isWebLink(url)) void shell.openExternal(url);
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);

  win.on('close', (event) => {
    persistWindowBounds(win);
    if (!isQuitting && process.platform === 'darwin' && windows.size === 1) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (saveTimer) clearTimeout(saveTimer);
    windows.delete(win);
    if (primaryWindow === win) {
      primaryWindow = windows.values().next().value ?? null;
    }
  });

  return win;
}

function getMenuActions(): AppMenuActions {
  return {
    getServerStatus: (): ServerStatusSnapshot =>
      serverManager?.getStatus() ?? { state: 'stopped', url: serverUrl, port: PORT, owned: false },
    navigate: (view) => navigateToView(view),
    openLogs: () => void shell.openPath(path.join(resolvedDataDir, 'desktop.log')),
    restartServer: () => void startOrRecoverBackend(true),
    toggleLaunchAtLogin: (enabled) => {
      app.setLoginItemSettings({ openAtLogin: enabled });
      refreshChromeMenus();
    },
    getLaunchAtLogin: () => app.getLoginItemSettings().openAtLogin,
  };
}

function sendDesktopNotification(title: string, body: string, view?: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', () => {
    if (view) navigateToView(view);
    else focusOrCreateWindow();
  });
  n.show();
}

async function refreshCloudStatus(): Promise<CloudStatus | null> {
  if (!serverManager || serverManager.getStatus().state !== 'running') {
    cloudStatus = null;
    trayController?.refresh();
    return null;
  }
  cloudStatus = await getCloudStatus(serverUrl, resolvedDataDir);
  trayController?.refresh();
  return cloudStatus;
}

async function handleCloudLogin(provider: LoginProvider): Promise<void> {
  if (cloudPendingAction) return;
  cloudPendingAction = 'login';
  trayController?.refresh();
  try {
    const url = await startCloudLogin(serverUrl, provider, resolvedDataDir);
    if (!isWebLink(url)) throw Error('Invalid sign-in URL.');
    await shell.openExternal(url);
    const deadline = Date.now() + 3 * 60_000;
    while (Date.now() < deadline && !isQuitting && serverManager?.getStatus().state === 'running') {
      await delay(1_500);
      const status = await getCloudStatus(serverUrl, resolvedDataDir);
      if (status?.signedIn) {
        cloudStatus = status;
        const deviceInfo = status.device ? ` (${status.device.name})` : '';
        sendDesktopNotification('Signed in to Rodeo', `Signed in as ${status.account.name}${deviceInfo}.`);
        return;
      }
      if (status && !status.signedIn && status.loginError) {
        sendDesktopNotification('Rodeo Sign-in Failed', status.loginError);
        return;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendDesktopNotification('Rodeo Sign-in Failed', message);
  } finally {
    cloudPendingAction = undefined;
    await refreshCloudStatus();
  }
}

async function handleCloudConnect(): Promise<void> {
  if (cloudPendingAction) return;
  cloudPendingAction = 'connect';
  trayController?.refresh();
  try {
    await connectCloud(serverUrl, resolvedDataDir);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !isQuitting && serverManager?.getStatus().state === 'running') {
      const status = await getCloudStatus(serverUrl, resolvedDataDir);
      if (status?.signedIn && status.mesh?.connected) {
        cloudStatus = status;
        sendDesktopNotification('Rodeo Devices Connected', 'This Mac is paired and reachable from your devices.');
        return;
      }
      await delay(1_000);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendDesktopNotification('Could not connect devices', message);
  } finally {
    cloudPendingAction = undefined;
    await refreshCloudStatus();
  }
}

async function handleCloudDisconnect(): Promise<void> {
  if (cloudPendingAction) return;
  cloudPendingAction = 'disconnect';
  trayController?.refresh();
  try {
    await disconnectCloud(serverUrl, resolvedDataDir);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendDesktopNotification('Could not disconnect devices', message);
  } finally {
    cloudPendingAction = undefined;
    await refreshCloudStatus();
  }
}

async function handleCloudLogout(): Promise<void> {
  if (cloudPendingAction) return;
  cloudPendingAction = 'logout';
  trayController?.refresh();
  try {
    await logoutCloud(serverUrl, resolvedDataDir);
    cloudStatus = { signedIn: false };
    sendDesktopNotification('Signed out of Rodeo', 'Disconnected from paired devices.');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendDesktopNotification('Sign out failed', message);
  } finally {
    cloudPendingAction = undefined;
    await refreshCloudStatus();
  }
}

function refreshChromeMenus(): void {
  const actions = getMenuActions();
  Menu.setApplicationMenu(buildApplicationMenu(actions));
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setMenu(buildDockMenu(actions));
  }
  trayController?.refresh();
}

async function startOrRecoverBackend(forceRestart = false): Promise<void> {
  const win = focusOrCreateWindow();
  await win.loadURL(
    renderSplashHtml({
      message: forceRestart ? 'Restarting local Rodeo server…' : 'Starting local Rodeo server…',
      backgroundColor: lastBackgroundColor,
    }),
  );

  try {
    if (!serverManager) {
      const repoRoot = await projectDirectory(win);
      if (!repoRoot) {
        app.quit();
        return;
      }
      const env = { ...await hydrateShellEnv(), PORT, RODEO_DATA_DIR: resolvedDataDir };
      const paths = resolveBackendPaths({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        distDir: import.meta.dirname,
        repoRoot,
      });

      serverManager = new ServerManager(paths, env, {
        onStatusChange: () => refreshChromeMenus(),
        onUnexpectedExit: () => void handleBackendCrash(),
      });
    }

    serverUrl = await (forceRestart ? serverManager.restart() : serverManager.ensureRunning());
    autoRestartAttempts = 0;
    refreshChromeMenus();
    void refreshCloudStatus();

    const target = pendingDeepLink ? parseDeepLink(pendingDeepLink) : null;
    pendingDeepLink = null;
    const loadTarget = target ? `${serverUrl}${target.urlPath}` : `${serverUrl}/arena`;

    for (const w of windows) {
      if (!w.isDestroyed()) {
        await w.loadURL(loadTarget);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[Rodeo Desktop] Startup failed:', err);
    refreshChromeMenus();
    const logTail = readRecentDesktopLog(resolvedDataDir, 25);
    if (!win.isDestroyed()) {
      await win.loadURL(
        renderSplashHtml({
          title: 'Could not start Rodeo',
          message,
          isError: true,
          logTail,
          backgroundColor: lastBackgroundColor,
        }),
      );
    }
  }
}

async function handleBackendCrash(): Promise<void> {
  if (isQuitting) return;
  autoRestartAttempts += 1;
  refreshChromeMenus();

  if (autoRestartAttempts <= MAX_AUTO_RESTARTS && serverManager) {
    console.warn(`[Rodeo Desktop] Backend exited unexpectedly; auto-restart ${autoRestartAttempts}/${MAX_AUTO_RESTARTS}`);
    try {
      serverUrl = await serverManager.ensureRunning();
      autoRestartAttempts = 0;
      refreshChromeMenus();
      for (const w of windows) {
        if (!w.isDestroyed()) await w.loadURL(`${serverUrl}/arena${new URL(w.webContents.getURL()).hash}`);
      }
      return;
    } catch (err) {
      console.error('[Rodeo Desktop] Auto-restart failed:', err);
    }
  }

  const win = getActiveWindow();
  if (win && !win.isDestroyed()) {
    const logTail = readRecentDesktopLog(resolvedDataDir, 25);
    await win.loadURL(
      renderSplashHtml({
        title: 'Local Rodeo server stopped',
        message: 'The local backend exited unexpectedly. Inspect the logs or retry.',
        isError: true,
        logTail,
        backgroundColor: lastBackgroundColor,
      }),
    );
  }
}

function registerIpc(): void {
  ipcMain.on('rodeo:get-local-token', (event) => {
    const senderUrl = event.senderFrame?.url ?? '';
    event.returnValue = event.senderFrame === event.sender.mainFrame && isLocalUrl(senderUrl)
      ? readAuthToken(resolvedDataDir) : null;
  });

  ipcMain.handle('rodeo:get-version', () => app.getVersion());

  ipcMain.handle('rodeo:beep', () => shell.beep());

  ipcMain.handle('rodeo:notify', (_event, payload: { title?: string; body?: string; view?: string }) => {
    sendDesktopNotification(String(payload?.title || 'Rodeo'), String(payload?.body || ''), payload?.view);
  });

  ipcMain.handle('rodeo:pick-folder', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? getActiveWindow();
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('rodeo:open-external', async (_event, url: string) => {
    if (isWebLink(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('rodeo:set-theme', (_event, payload: { isDark?: boolean; backgroundColor?: string }) => {
    if (typeof payload?.isDark === 'boolean') {
      nativeTheme.themeSource = payload.isDark ? 'dark' : 'light';
    }
    if (typeof payload?.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.backgroundColor)) {
      lastBackgroundColor = payload.backgroundColor;
      for (const win of windows) {
        if (!win.isDestroyed()) {
          win.setBackgroundColor(lastBackgroundColor);
          persistWindowBounds(win);
        }
      }
    }
  });

  ipcMain.handle('rodeo:set-badge-count', (_event, count: number) => {
    const normalized = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setBadge(normalized > 0 ? String(normalized) : '');
    } else {
      app.setBadgeCount(normalized);
    }
    trayController?.setBadgeCount(normalized);
  });

  ipcMain.handle('rodeo:open-logs', async () => {
    await shell.openPath(path.join(resolvedDataDir, 'desktop.log'));
  });

  ipcMain.handle('rodeo:open-data-folder', async () => {
    await shell.openPath(resolvedDataDir);
  });

  ipcMain.handle('rodeo:retry-startup', async () => {
    autoRestartAttempts = 0;
    await startOrRecoverBackend(false);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const deep = argv.find((arg) => arg.startsWith('rodeo://'));
    if (deep) {
      handleDeepLink(deep);
    } else {
      focusOrCreateWindow();
    }
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  app.on('before-quit', (event) => {
    if (isQuitting) return;
    isQuitting = true;
    if (cloudPollTimer) {
      clearInterval(cloudPollTimer);
      cloudPollTimer = null;
    }
    for (const win of windows) {
      persistWindowBounds(win);
    }
    if (serverManager?.getStatus().owned) {
      event.preventDefault();
      void serverManager.stopAsync().finally(() => {
        app.exit(0);
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    focusOrCreateWindow();
  });

  void app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      app.setAboutPanelOptions({
        applicationName: 'Rodeo',
        applicationVersion: app.getVersion(),
        copyright: '© Rodeo',
      });
    }

    registerIpc();
    trayController = createTrayController(path.resolve(import.meta.dirname, '../assets'), {
      ...getMenuActions(),
      getCloudStatus: () => cloudStatus,
      getCloudPendingAction: () => cloudPendingAction,
      loginWithProvider: (provider) => void handleCloudLogin(provider),
      logout: () => void handleCloudLogout(),
      connectDevices: () => void handleCloudConnect(),
      disconnectDevices: () => void handleCloudDisconnect(),
      openDevicesDashboard: () => void shell.openExternal('https://rdo.run/dashboard'),
      showMainWindow: () => focusOrCreateWindow(),
      quit: () => {
        isQuitting = false;
        app.quit();
      },
    });
    cloudPollTimer = setInterval(() => {
      if (!cloudPendingAction) void refreshCloudStatus();
    }, 30_000);
    refreshChromeMenus();

    createWindow();
    await startOrRecoverBackend(false);
  });
}
