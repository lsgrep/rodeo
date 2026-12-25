import {
  app,
  BrowserWindow,
  Menu,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from 'electron';
import { isWebLink } from './links.js';
import type { ServerStatusSnapshot } from './server.js';

export interface AppMenuActions {
  getServerStatus: () => ServerStatusSnapshot;
  navigate: (view: string) => void;
  openLogs: () => void;
  restartServer: () => void;
  toggleLaunchAtLogin: (enabled: boolean) => void;
  getLaunchAtLogin: () => boolean;
}

export function formatServerStatusLabel(status: ServerStatusSnapshot): string {
  switch (status.state) {
    case 'running':
      return `Server: Running (port ${status.port} · ${status.owned ? 'bundled' : 'attached'})`;
    case 'starting':
      return `Server: Starting (port ${status.port})…`;
    case 'error':
      return `Server: Error (port ${status.port})`;
    default:
      return 'Server: Stopped';
  }
}

export function buildApplicationMenu(actions: AppMenuActions): Menu {
  const isMac = process.platform === 'darwin';
  const status = actions.getServerStatus();
  const launchAtLogin = actions.getLaunchAtLogin();

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                label: 'Settings…',
                accelerator: 'CmdOrCtrl+,',
                click: () => actions.navigate('system'),
              },
              {
                label: 'Launch at Login',
                type: 'checkbox' as const,
                checked: launchAtLogin,
                click: (item: Electron.MenuItem) => actions.toggleLaunchAtLogin(item.checked),
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Server Logs',
          click: () => actions.openLogs(),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Back',
          accelerator: isMac ? 'Cmd+[' : 'Alt+Left',
          click: (_item, win) => {
            if (win instanceof BrowserWindow && win.webContents.navigationHistory.canGoBack()) {
              win.webContents.navigationHistory.goBack();
            }
          },
        },
        {
          label: 'Forward',
          accelerator: isMac ? 'Cmd+]' : 'Alt+Right',
          click: (_item, win) => {
            if (win instanceof BrowserWindow && win.webContents.navigationHistory.canGoForward()) {
              win.webContents.navigationHistory.goForward();
            }
          },
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'Inbox', accelerator: 'CmdOrCtrl+1', click: () => actions.navigate('inbox') },
        { label: 'Goals', accelerator: 'CmdOrCtrl+2', click: () => actions.navigate('goals') },
        { label: 'Pipelines', accelerator: 'CmdOrCtrl+3', click: () => actions.navigate('pipelines') },
        { label: 'Routines', accelerator: 'CmdOrCtrl+4', click: () => actions.navigate('routines') },
        { label: 'Runs', accelerator: 'CmdOrCtrl+5', click: () => actions.navigate('runs') },
        { label: 'Projects && Rules', accelerator: 'CmdOrCtrl+6', click: () => actions.navigate('projects') },
      ],
    },
    {
      label: 'Server',
      submenu: [
        { label: formatServerStatusLabel(status), enabled: false },
        { type: 'separator' },
        {
          label: status.owned ? 'Restart Local Server' : 'Reconnect to Server',
          click: () => actions.restartServer(),
        },
        {
          label: 'Open Server Logs',
          click: () => actions.openLogs(),
        },
      ],
    },
    { role: 'windowMenu' },
  ];

  return Menu.buildFromTemplate(template);
}

export function buildDockMenu(actions: AppMenuActions): Menu {
  return Menu.buildFromTemplate([
    { label: 'Inbox', click: () => actions.navigate('inbox') },
    { label: 'Runs', click: () => actions.navigate('runs') },
    { label: 'Goals', click: () => actions.navigate('goals') },
    { label: 'Projects && Rules', click: () => actions.navigate('projects') },
  ]);
}

export function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params: ContextMenuParams) => {
    const items: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({
          label: suggestion,
          click: () => win.webContents.replaceMisspelling(suggestion),
        });
      }
      items.push({ type: 'separator' });
    }

    if (isWebLink(params.linkURL)) {
      items.push({
        label: 'Open Link in Browser',
        click: () => void shell.openExternal(params.linkURL),
      });
      items.push({
        label: 'Copy Link Address',
        click: () => {
          win.webContents.copy();
          void import('electron').then(({ clipboard }) => clipboard.writeText(params.linkURL));
        },
      });
      items.push({ type: 'separator' });
    }

    if (params.isEditable) {
      items.push(
        { role: 'undo', enabled: params.editFlags.canUndo },
        { role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText.trim()) {
      items.push({ role: 'copy' });
      if (process.platform === 'darwin') {
        items.push({
          label: `Look Up "${params.selectionText.trim().slice(0, 24)}"`,
          click: () => win.webContents.showDefinitionForSelection(),
        });
      }
      items.push({ role: 'selectAll' });
    } else {
      items.push(
        {
          label: 'Back',
          enabled: win.webContents.navigationHistory.canGoBack(),
          click: () => win.webContents.navigationHistory.goBack(),
        },
        {
          label: 'Forward',
          enabled: win.webContents.navigationHistory.canGoForward(),
          click: () => win.webContents.navigationHistory.goForward(),
        },
        { role: 'reload' },
      );
    }

    items.push(
      { type: 'separator' },
      {
        label: 'Inspect Element',
        click: () => win.webContents.inspectElement(params.x, params.y),
      },
    );

    Menu.buildFromTemplate(items).popup({ window: win });
  });
}
