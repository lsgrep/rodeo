export interface RodeoDesktopTheme {
  isDark: boolean;
  backgroundColor?: string;
}

export interface RodeoDesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  readonly sourceRef?: string;
  getVersion(): Promise<string>;
  notify(title: string, body: string, view?: string): Promise<void>;
  beep?(): Promise<void>;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  setTheme?(theme: RodeoDesktopTheme): Promise<void>;
  setBadgeCount?(count: number): Promise<void>;
  openLogs?(): Promise<void>;
  openDataFolder?(): Promise<void>;
  retryStartup?(): Promise<void>;
  onNavigate?(handler: (view: string) => void): () => void;
}

declare global {
  interface Window {
    rodeoDesktop?: RodeoDesktopBridge;
  }
}

export function getDesktopBridge(): RodeoDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.rodeoDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}
