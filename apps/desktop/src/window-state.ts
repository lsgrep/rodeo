import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
  isFullScreen?: boolean;
  backgroundColor?: string;
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_WINDOW_BOUNDS: WindowBounds = {
  width: 1380,
  height: 900,
  backgroundColor: '#141413',
};

const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;
const STATE_FILENAME = 'desktop-window-state.json';

function stateFilePath(dataDir: string): string {
  return path.join(dataDir, STATE_FILENAME);
}

/**
 * Clamp persisted window bounds so the window is guaranteed to be visible
 * on at least one currently attached display.
 */
export function clampWindowBounds(
  raw: Partial<WindowBounds> | null | undefined,
  displays: DisplayWorkArea[],
): WindowBounds {
  const width =
    typeof raw?.width === 'number' && Number.isFinite(raw.width)
      ? Math.max(MIN_WIDTH, Math.round(raw.width))
      : DEFAULT_WINDOW_BOUNDS.width;
  const height =
    typeof raw?.height === 'number' && Number.isFinite(raw.height)
      ? Math.max(MIN_HEIGHT, Math.round(raw.height))
      : DEFAULT_WINDOW_BOUNDS.height;

  const backgroundColor =
    typeof raw?.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.backgroundColor)
      ? raw.backgroundColor
      : DEFAULT_WINDOW_BOUNDS.backgroundColor;

  const base: WindowBounds = {
    width,
    height,
    isMaximized: Boolean(raw?.isMaximized),
    isFullScreen: Boolean(raw?.isFullScreen),
    backgroundColor,
  };

  if (typeof raw?.x !== 'number' || typeof raw?.y !== 'number' || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
    return base;
  }

  if (displays.length === 0) {
    return { ...base, x: Math.round(raw.x), y: Math.round(raw.y) };
  }

  const x = Math.round(raw.x);
  const y = Math.round(raw.y);
  const visibleOnAny = displays.some((d) => {
    const overlapX = Math.min(x + width, d.x + d.width) - Math.max(x, d.x);
    const overlapY = Math.min(y + height, d.y + d.height) - Math.max(y, d.y);
    return overlapX >= 120 && overlapY >= 80;
  });

  if (!visibleOnAny) {
    const primary = displays[0]!;
    const clampedW = Math.min(width, primary.width);
    const clampedH = Math.min(height, primary.height);
    return {
      ...base,
      width: Math.max(MIN_WIDTH, clampedW),
      height: Math.max(MIN_HEIGHT, clampedH),
      x: Math.round(primary.x + (primary.width - clampedW) / 2),
      y: Math.round(primary.y + (primary.height - clampedH) / 2),
    };
  }

  return { ...base, x, y };
}

export function loadWindowState(dataDir: string, displays: DisplayWorkArea[]): WindowBounds {
  try {
    const text = readFileSync(stateFilePath(dataDir), 'utf8');
    const parsed = JSON.parse(text) as Partial<WindowBounds>;
    return clampWindowBounds(parsed, displays);
  } catch {
    return clampWindowBounds(null, displays);
  }
}

export function saveWindowState(dataDir: string, state: WindowBounds): void {
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(stateFilePath(dataDir), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  } catch {
    // Non-fatal: window state persistence is best-effort.
  }
}
