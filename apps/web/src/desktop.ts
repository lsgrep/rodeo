import type { RodeoDesktopBridge } from '../../desktop/src/bridge';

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
