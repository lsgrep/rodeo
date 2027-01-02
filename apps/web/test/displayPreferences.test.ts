import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDisplayPreference } from '../src/displayPreferences';
import { languageChoice, languageKey, rememberLanguage, siteLanguage } from '../src/homeLanguages';
import { fontKey, siteFont, siteTheme, storedTheme, themeKey } from '../src/theme';

test('dashboard and remote hosts use shared display choices ahead of stale per-host storage', t => {
  const cookies = new Map<string, string>();
  const writes: string[] = [];
  const document = {
    get cookie() { return [...cookies].map(([key, value]) => key + '=' + value).join('; '); },
    set cookie(line: string) {
      writes.push(line);
      const [key, value] = line.split(';')[0].split('=');
      cookies.set(key, value);
    },
  };
  const local = new Map<string, string>();
  const browser = {
    location: new URL('https://cedar.remote.rdo.run/arena'),
    navigator: { languages: ['ja'] },
    localStorage: {
      getItem: (key: string) => local.get(key),
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    },
  };
  Object.assign(globalThis, { window: browser, document });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  saveDisplayPreference(themeKey, 'daylight');
  saveDisplayPreference(fontKey, 'plex');
  rememberLanguage('fr');
  for (const line of writes) assert.match(line, /Domain=rdo\.run; Path=\/; Max-Age=31536000; Secure; SameSite=Lax/);

  for (const host of ['rdo.run', 'pine.remote.rdo.run']) {
    browser.location.hostname = host;
    local.set(themeKey, 'midnight');
    local.set(fontKey, 'geist');
    local.set(languageKey, 'en');
    assert.deepEqual([siteTheme(), siteFont(), languageChoice()], ['daylight', 'plex', 'fr']);
  }
  rememberLanguage('auto');
  local.set(languageKey, 'en');
  assert.equal(languageChoice(), 'auto');
  assert.equal(siteLanguage(), 'ja');
  saveDisplayPreference(themeKey, 'forest', false);
  assert.equal(storedTheme(), 'daylight');
  cookies.set(themeKey, 'invalid');
  assert.equal(storedTheme(), 'forest');

  browser.location.hostname = 'preview.rdo.run';
  saveDisplayPreference(themeKey, 'coast');
  assert.equal(cookies.get(themeKey), 'invalid');
  assert.equal(siteFont(), 'geist');
  browser.location.hostname = 'rdo.run';
  Object.defineProperty(browser, 'localStorage', { get() { throw Error('blocked'); } });
  assert.equal(rememberLanguage('de'), true);
  assert.equal(languageChoice(), 'de');
  assert.equal(siteFont(), 'plex');
});
