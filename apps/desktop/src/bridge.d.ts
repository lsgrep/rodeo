export interface RodeoDesktopTheme {
  isDark: boolean;
  backgroundColor?: string;
}

export interface RodeoDesktopBridge {
  readonly isDesktop: true;
  readonly sourceRef: string;
  readonly platform: string;
  getVersion(): Promise<string>;
  notify(title: string, body: string, view?: string): Promise<void>;
  beep(): Promise<void>;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  setTheme(theme: RodeoDesktopTheme): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
  openLogs(): Promise<void>;
  openDataFolder(): Promise<void>;
  retryStartup(): Promise<void>;
  onNavigate(handler: (view: string) => void): () => void;
}
