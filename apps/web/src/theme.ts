import { displayPreference } from './displayPreferences';
import { getDesktopBridge } from './desktop';

export const themes = [
  { id: 'graphite', name: 'Warm Graphite', light: false },
  { id: 'midnight', name: 'Midnight Violet', light: false },
  { id: 'obsidian', name: 'Obsidian Pitch', light: false },
  { id: 'tokyo', name: 'Tokyo Dusk', light: false },
  { id: 'forest', name: 'Deep Forest', light: false },
  { id: 'rose', name: 'Rose Pine', light: false },
  { id: 'nordic', name: 'Polar Night', light: false },
  { id: 'copper', name: 'Aged Bronze', light: false },
  { id: 'ember', name: 'Crimson Ember', light: false },
  { id: 'slate', name: 'Natural Slate', light: false },
  { id: 'charcoal', name: 'Neutral Charcoal', light: false },
  { id: 'navy', name: 'Gilded Navy', light: false },
  { id: 'orchid', name: 'Neon Orchid', light: false },
  { id: 'citrus', name: 'Night Citrus', light: false },
  { id: 'haze', name: 'Twilight Haze', light: false },
  { id: 'carbon', name: 'Carbon Mono', light: false },
  { id: 'daylight', name: 'Soft Daylight', light: true },
  { id: 'coast', name: 'Coastal Mist', light: true },
  { id: 'meadow', name: 'Sage Paper', light: true },
  { id: 'chalk', name: 'Clean Chalk', light: true },
  { id: 'lilac', name: 'Lilac Dawn', light: true },
  { id: 'blush', name: 'Peony Blush', light: true },
  { id: 'sepia', name: 'Vintage Sepia', light: true },
  { id: 'newsprint', name: 'Newsprint Mono', light: true },
] as const;

export type ThemeId = (typeof themes)[number]['id'];
export const themeKey = 'rodeo.theme';
export const defaultDarkTheme: ThemeId = 'graphite';
export const defaultLightTheme: ThemeId = 'daylight';
export const defaultTheme: ThemeId = defaultDarkTheme;

export function themeById(id?: string | null) {
  return themes.find((theme) => theme.id === id);
}

export function systemTheme(): ThemeId {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
      return defaultLightTheme;
    }
  } catch {
    // Fall back to dark when matchMedia is unavailable.
  }
  return defaultDarkTheme;
}

export function storedTheme(fallback: ThemeId = systemTheme()): ThemeId {
  return displayPreference(themeKey, themes.map(item => item.id)) ?? fallback;
}

function cssColorToHex(value: string): string | undefined {
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  const rgb = trimmed.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!rgb) return undefined;
  const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
  return `#${toHex(rgb[1]!)}${toHex(rgb[2]!)}${toHex(rgb[3]!)}`;
}

export function applyTheme(id: ThemeId) {
  const root = document.documentElement;
  if (root.dataset.theme !== id) root.dataset.theme = id;
  const isDark = !themeById(id)?.light;
  root.classList.toggle('dark', isDark);

  const desktop = getDesktopBridge();
  if (desktop?.setTheme) {
    const computed = typeof getComputedStyle === 'function'
      ? getComputedStyle(root).getPropertyValue('--bg-base')
        || getComputedStyle(root).getPropertyValue('--bg-canvas')
        || getComputedStyle(root).backgroundColor
      : '';
    void desktop.setTheme({ isDark, backgroundColor: cssColorToHex(computed) });
  }
}

export const fonts = [
  { id: 'jetbrains', name: 'JetBrains Mono' },
  { id: 'jetbrains-light', name: 'JetBrains Mono Light' },
  { id: 'geist', name: 'Geist Mono' },
  { id: 'geist-light', name: 'Geist Mono Light' },
  { id: 'plex', name: 'IBM Plex Mono' },
  { id: 'plex-light', name: 'IBM Plex Mono Light' },
  { id: 'fira', name: 'Fira Code' },
  { id: 'fira-light', name: 'Fira Code Light' },
  { id: 'commit', name: 'Commit Mono' },
  { id: 'commit-light', name: 'Commit Mono Light' },
  { id: 'cascadia', name: 'Cascadia Mono' },
  { id: 'cascadia-light', name: 'Cascadia Mono Light' },
  { id: 'source', name: 'Source Code Pro' },
  { id: 'source-light', name: 'Source Code Pro Light' },
  { id: 'redhat', name: 'Red Hat Mono' },
  { id: 'redhat-light', name: 'Red Hat Mono Light' },
  { id: 'monaspace-neon', name: 'Monaspace Neon' },
  { id: 'monaspace-neon-light', name: 'Monaspace Neon Light' },
  { id: 'monaspace-argon', name: 'Monaspace Argon' },
  { id: 'monaspace-argon-light', name: 'Monaspace Argon Light' },
  { id: 'monaspace-krypton', name: 'Monaspace Krypton' },
  { id: 'monaspace-krypton-light', name: 'Monaspace Krypton Light' },
  { id: 'maple', name: 'Maple Mono' },
  { id: 'maple-light', name: 'Maple Mono Light' },
  { id: 'intel', name: 'Intel One Mono' },
  { id: 'intel-light', name: 'Intel One Mono Light' },
  { id: 'martian', name: 'Martian Mono' },
  { id: 'martian-light', name: 'Martian Mono Light' },
  { id: 'victor', name: 'Victor Mono' },
  { id: 'victor-light', name: 'Victor Mono Light' },
  { id: 'inconsolata', name: 'Inconsolata' },
  { id: 'inconsolata-light', name: 'Inconsolata Light' },
  { id: 'roboto-mono', name: 'Roboto Mono' },
  { id: 'roboto-mono-light', name: 'Roboto Mono Light' },
] as const;

export type FontId = (typeof fonts)[number]['id'];
export const fontKey = 'rodeo.font';

export function storedFont(fallback: FontId = fonts[0].id): FontId {
  return displayPreference(fontKey, fonts.map(item => item.id)) ?? fallback;
}

export const siteTheme = () => storedTheme();
export const siteFont = () => storedFont('geist');

export function applyFont(id: FontId) {
  document.documentElement.dataset.font = id;
}

// The dashboard and its embedded workspace have separate storage origins.
// Only exchange committed appearance choices with the expected frame.
export function linkAppearance(peer: Window, origins: string[]) {
  // The first message from the dashboard identifies production or preview.
  let target = origins.length === 1 ? origins[0] : undefined;
  function send(event: Event) {
    const { key, id } = (event as CustomEvent).detail;
    if (target) peer.postMessage({ type: 'rodeo:appearance', key, id }, target);
  }
  function receive(event: MessageEvent) {
    if (event.source !== peer || !origins.includes(event.origin) || event.data?.type !== 'rodeo:appearance') return;
    const { key, id } = event.data;
    target = event.origin;
    window.dispatchEvent(new CustomEvent('rodeo:apply-appearance', { detail: { key, id } }));
  }
  window.addEventListener('rodeo:appearance', send);
  window.addEventListener('message', receive);
  return () => {
    window.removeEventListener('rodeo:appearance', send);
    window.removeEventListener('message', receive);
  };
}
