import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { formatCloudSummary, type CloudStatus, type LoginProvider } from './cloud.js';
import { formatServerStatusLabel, type AppMenuActions } from './menu.js';

export interface TrayCloudActions {
  getCloudStatus: () => CloudStatus | null;
  getCloudPendingAction: () => string | undefined;
  loginWithProvider: (provider: LoginProvider) => void;
  logout: () => void;
  connectDevices: () => void;
  disconnectDevices: () => void;
  openDevicesDashboard: () => void;
}

export interface TrayController {
  refresh: () => void;
  setBadgeCount: (count: number) => void;
  destroy: () => void;
}

export function createTrayController(
  assetsDir: string,
  actions: AppMenuActions & TrayCloudActions & { showMainWindow: () => void; quit: () => void },
): TrayController {
  const templatePath = path.join(assetsDir, 'trayTemplate.png');
  const fallbackPath = path.join(assetsDir, 'icon.png');

  let icon: Electron.NativeImage;
  if (process.platform === 'darwin' && existsSync(templatePath)) {
    icon = nativeImage.createFromPath(templatePath);
    icon.setTemplateImage(true);
  } else {
    icon = nativeImage.createFromPath(fallbackPath).resize({ width: 18, height: 18 });
  }

  const tray = new Tray(icon);
  tray.setToolTip('Rodeo');

  let badgeCount = 0;

  const refresh = () => {
    const status = actions.getServerStatus();
    const launchAtLogin = actions.getLaunchAtLogin();
    const cloud = actions.getCloudStatus();
    const pending = actions.getCloudPendingAction();
    const summary = formatCloudSummary(cloud, pending);
    const serverReady = status.state === 'running';

    if (process.platform === 'darwin') {
      tray.setTitle(badgeCount > 0 ? ` ${badgeCount}` : '');
    }

    const cloudItems: MenuItemConstructorOptions[] = [
      { label: summary.accountLabel, enabled: false },
    ];

    if (cloud?.signedIn) {
      if (summary.pairLabel) {
        cloudItems.push({ label: summary.pairLabel, enabled: false });
      }
      if (cloud.mesh?.connected) {
        cloudItems.push({
          label: 'Disconnect Devices',
          enabled: serverReady && !pending,
          click: () => actions.disconnectDevices(),
        });
      } else {
        cloudItems.push({
          label: 'Pair && Connect Devices',
          enabled: serverReady && !pending,
          click: () => actions.connectDevices(),
        });
      }
      cloudItems.push(
        {
          label: 'Manage Paired Devices…',
          click: () => actions.openDevicesDashboard(),
        },
        {
          label: 'Sign Out',
          enabled: serverReady && !pending,
          click: () => actions.logout(),
        },
      );
    } else {
      cloudItems.push(
        {
          label: 'Sign in with GitHub…',
          enabled: serverReady && !pending,
          click: () => actions.loginWithProvider('github'),
        },
        {
          label: 'Sign in with Google…',
          enabled: serverReady && !pending,
          click: () => actions.loginWithProvider('google'),
        },
      );
    }

    const menu = Menu.buildFromTemplate([
      { label: formatServerStatusLabel(status), enabled: false },
      ...(badgeCount > 0
        ? [{ label: `Inbox: ${badgeCount} waiting`, click: () => actions.navigate('inbox') }]
        : []),
      { type: 'separator' },
      ...cloudItems,
      { type: 'separator' },
      { label: 'Show Rodeo', click: () => actions.showMainWindow() },
      { type: 'separator' },
      { label: 'Inbox', click: () => actions.navigate('inbox') },
      { label: 'Runs', click: () => actions.navigate('runs') },
      { label: 'Goals', click: () => actions.navigate('goals') },
      { label: 'Projects && Rules', click: () => actions.navigate('projects') },
      { label: 'Settings…', click: () => actions.navigate('system') },
      { type: 'separator' },
      {
        label: status.owned ? 'Restart Local Server' : 'Reconnect to Server',
        click: () => actions.restartServer(),
      },
      { label: 'Open Server Logs', click: () => actions.openLogs() },
      ...(process.platform === 'darwin'
        ? [
            {
              label: 'Launch at Login',
              type: 'checkbox' as const,
              checked: launchAtLogin,
              click: (item: Electron.MenuItem) => actions.toggleLaunchAtLogin(item.checked),
            },
          ]
        : []),
      { type: 'separator' },
      { label: 'Quit Rodeo', click: () => actions.quit() },
    ]);

    tray.setContextMenu(menu);
  };

  refresh();

  return {
    refresh,
    setBadgeCount: (count: number) => {
      const normalized = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      if (normalized !== badgeCount) {
        badgeCount = normalized;
        refresh();
      }
    },
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
