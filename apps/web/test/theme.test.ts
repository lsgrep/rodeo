import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import {
  applyFont, applyTheme, defaultDarkTheme, defaultLightTheme, defaultTheme,
  fontKey, fonts, siteTheme, storedFont, storedTheme, systemTheme, themeKey, themes,
} from '../src/theme.ts';

const requiredThemeTokens = [
  '--bg-base',
  '--bg-panel',
  '--bg-sidebar',
  '--bg-topbar',
  '--bg-elevated',
  '--bg-input',
  '--text-primary',
  '--text-secondary',
  '--text-muted',
  '--accent',
  '--accent-bright',
  '--action',
  '--action-text',
] as const;

function luminance(hex: string) {
  assert.match(hex, /^#[0-9a-fA-F]{6}$/);
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('font previews preserve the saved choice and the active theme', (t) => {
  const root = { dataset: { theme: 'slate', font: '' } };
  const storage = new Map([[fontKey, 'geist-light']]);
  Object.assign(globalThis, {
    document: { documentElement: root },
    window: { localStorage: { getItem: (key: string) => storage.get(key) } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });

  for (const font of fonts) {
    applyFont(font.id);
    assert.equal(root.dataset.font, font.id);
    assert.equal(root.dataset.theme, 'slate');
    assert.equal(storedFont(), 'geist-light');
  }
  applyFont(storedFont());
  assert.equal(root.dataset.font, 'geist-light');
  storage.set(fontKey, 'retired');
  assert.equal(storedFont(), 'jetbrains');
  storage.clear();
  assert.equal(storedFont(), 'jetbrains');
  Object.defineProperty(window, 'localStorage', {
    get() {
      throw new Error('Storage unavailable');
    },
  });
  assert.equal(storedFont(), 'jetbrains');
});

test('theme preview updates the document and light controls without changing the saved choice', (t) => {
  const root = {
    dataset: { theme: '' },
    dark: false,
    classList: {
      toggle(name: string, enabled: boolean) {
        assert.equal(name, 'dark');
        root.dark = enabled;
      },
    },
  };
  const storage = new Map([[themeKey, 'daylight']]);
  Object.assign(globalThis, {
    document: { documentElement: root },
    window: { localStorage: { getItem: (key: string) => storage.get(key) } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });

  for (const theme of themes) {
    applyTheme(theme.id);
    assert.equal(root.dataset.theme, theme.id);
    assert.equal(root.dark, !theme.light);
    assert.equal(storedTheme(), 'daylight');
  }

  applyTheme(storedTheme());
  assert.equal(root.dataset.theme, 'daylight');
  assert.equal(root.dark, false);
  storage.set(themeKey, 'retired');
  assert.equal(storedTheme(), defaultTheme);
  storage.clear();
  assert.equal(storedTheme(), defaultTheme);
  Object.defineProperty(window, 'localStorage', {
    get() {
      throw new Error('Storage unavailable');
    },
  });
  assert.equal(storedTheme(), defaultTheme);
});

test('default theme uses Warm Graphite for dark and Soft Daylight for light', (t) => {
  assert.equal(defaultDarkTheme, 'graphite');
  assert.equal(defaultLightTheme, 'daylight');
  assert.equal(defaultTheme, 'graphite');

  const storage = new Map<string, string>();
  let prefersLight = false;
  Object.assign(globalThis, {
    window: {
      localStorage: { getItem: (key: string) => storage.get(key) },
      matchMedia: (query: string) => ({ matches: query === '(prefers-color-scheme: light)' && prefersLight }),
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  assert.equal(systemTheme(), 'graphite');
  assert.equal(storedTheme(), 'graphite');
  assert.equal(siteTheme(), 'graphite');

  prefersLight = true;
  assert.equal(systemTheme(), 'daylight');
  assert.equal(storedTheme(), 'daylight');
  assert.equal(siteTheme(), 'daylight');

  storage.set(themeKey, 'midnight');
  assert.equal(storedTheme(), 'midnight');
  assert.equal(siteTheme(), 'midnight');
});

test('every theme defines accessible CSS tokens and matching light-scheme overrides', () => {
  const css = readFileSync(new URL('../src/themes.css', import.meta.url), 'utf8');
  const lightBlockMatch = css.match(/:is\(([^)]+)\)\s*\{\s*color-scheme:\s*light;/);
  assert.ok(lightBlockMatch, 'expected light color-scheme selector in themes.css');
  const lightSelectorIds = new Set(
    Array.from(lightBlockMatch[1].matchAll(/\[data-theme="([^"]+)"\]/g), (m) => m[1])
  );

  for (const theme of themes) {
    const escaped = theme.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockMatch = css.match(
      new RegExp(`\\[data-theme="${escaped}"\\]\\s*\\{([^}]+)\\}`)
    );
    assert.ok(blockMatch, `missing CSS block for theme ${theme.id}`);
    const tokens = new Map(
      Array.from(blockMatch[1].matchAll(/(--[a-z-]+):\s*([^;]+);/g), (m) => [m[1], m[2].trim()])
    );
    for (const token of requiredThemeTokens) {
      assert.ok(tokens.has(token), `theme ${theme.id} is missing ${token}`);
    }
    assert.equal(
      lightSelectorIds.has(theme.id),
      theme.light,
      `theme ${theme.id} light flag must match light color-scheme selector`
    );

    const panel = tokens.get('--bg-panel')!;
    const elevated = tokens.get('--bg-elevated')!;
    assert.ok(
      contrastRatio(tokens.get('--text-primary')!, panel) >= 7,
      `theme ${theme.id} primary text contrast on panel must be >= 7`
    );
    assert.ok(
      contrastRatio(tokens.get('--text-muted')!, panel) >= 4.5,
      `theme ${theme.id} muted text contrast on panel must be >= 4.5`
    );
    assert.ok(
      contrastRatio(tokens.get('--text-muted')!, elevated) >= 4.5,
      `theme ${theme.id} muted text contrast on elevated must be >= 4.5`
    );
    assert.ok(
      contrastRatio(tokens.get('--action-text')!, tokens.get('--action')!) >= 4.5,
      `theme ${theme.id} action button text contrast must be >= 4.5`
    );
  }
});

test('syntax colours stay readable on the code background of every theme', () => {
  const css = readFileSync(new URL('../src/themes.css', import.meta.url), 'utf8');
  const roles = ['keyword', 'function', 'type', 'string', 'number', 'meta'];
  const palette = (block: string) => new Map(
    Array.from(block.matchAll(/--syntax-([a-z]+):\s*(#[0-9a-fA-F]{6});/g), (m) => [m[1], m[2]])
  );
  const dark = palette(css.match(/:root, \[data-theme\] \{([^}]+)\}/)![1]);
  const light = palette(css.match(/color-scheme:\s*light;([^}]+)\}/)![1]);
  assert.deepEqual([...dark.keys()], roles);
  assert.deepEqual([...light.keys()], roles);

  for (const theme of themes) {
    const block = css.match(new RegExp(`\\[data-theme="${theme.id}"\\]\\s*\\{([^}]+)\\}`))![1];
    const background = block.match(/--bg-input:\s*(#[0-9a-fA-F]{6});/)![1];
    for (const [role, colour] of theme.light ? light : dark) {
      assert.ok(
        contrastRatio(colour, background) >= 4.5,
        `theme ${theme.id} syntax ${role} contrast on the code background must be >= 4.5`
      );
    }
  }
});

test('every registered font maps to a CSS rule and bundled WOFF2 files', () => {
  const css = readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8');
  for (const font of fonts) {
    assert.match(css, new RegExp(`\\[data-font="${font.id}"\\]`));
  }
  const urls = Array.from(css.matchAll(/url\("\/fonts\/([^"]+)"\)/g), (m) => m[1]);
  assert.ok(urls.length >= fonts.length * 4);
  for (const file of new Set(urls)) {
    const info = statSync(new URL(`../public/fonts/${file}`, import.meta.url));
    assert.ok(info.size > 0, `expected non-empty font file ${file}`);
  }
});
