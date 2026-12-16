export const themes = [
  { id: 'midnight', name: 'Midnight Violet', light: false },
  { id: 'obsidian', name: 'Obsidian Pitch', light: false },
  { id: 'tokyo', name: 'Tokyo Dusk', light: false },
  { id: 'forest', name: 'Deep Forest', light: false },
  { id: 'rose', name: 'Rose Pine', light: false },
  { id: 'nordic', name: 'Polar Night', light: false },
  { id: 'copper', name: 'Aged Bronze', light: false },
  { id: 'ember', name: 'Crimson Ember', light: false },
  { id: 'graphite', name: 'Warm Graphite', light: false },
  { id: 'slate', name: 'Natural Slate', light: false },
  { id: 'charcoal', name: 'Neutral Charcoal', light: false },
  { id: 'daylight', name: 'Soft Daylight', light: true },
  { id: 'coast', name: 'Coastal Mist', light: true },
  { id: 'meadow', name: 'Sage Paper', light: true },
] as const;

export type ThemeId = (typeof themes)[number]['id'];
export const themeKey = 'rodeo.theme';
export const defaultTheme: ThemeId = 'daylight';

export function themeById(id?: string | null) {
  return themes.find((theme) => theme.id === id);
}

export function storedTheme(): ThemeId {
  try {
    return themeById(window.localStorage.getItem(themeKey))?.id ?? defaultTheme;
  } catch {
    return defaultTheme;
  }
}

export function applyTheme(id: ThemeId) {
  const root = document.documentElement;
  if (root.dataset.theme !== id) root.dataset.theme = id;
  root.classList.toggle('dark', !themeById(id)?.light);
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
] as const;

export type FontId = (typeof fonts)[number]['id'];
export const fontKey = 'rodeo.font';
export const defaultFont: FontId = 'geist';

export function storedFont(): FontId {
  try {
    const saved = window.localStorage.getItem(fontKey);
    return fonts.find((font) => font.id === saved)?.id ?? defaultFont;
  } catch {
    return defaultFont;
  }
}

export function applyFont(id: FontId) {
  document.documentElement.dataset.font = id;
}
