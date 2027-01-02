import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { automatic, homeCopy, preferredLanguage, languages, rememberLanguage, siteLanguage } from '../src/homeLanguages';
import { HomeText } from '../src/homeLocales/context';
import { LanguagePicker } from '../src/components/LanguagePicker';
import { AppearanceSwitcher } from '../src/components/AppearanceSwitcher';
import { HomePage } from '../src/components/HomePage';
import { WorkspaceAppearance } from '../src/components/WorkspaceLanguage';
import { UnlockWorkspace } from '../src/components/UnlockWorkspace';
import { DashboardLanguage, dashboardCopy } from '../src/dashboardLocales';
import { ConfirmBrowserAccess } from '../src/components/RemoteAccess';
import { readCallback } from '../src/cloud/callback';

test('language controls announce automatic and explicit choices in each language', () => {
  for (const language of languages) {
    const t = homeCopy[language];
    const render = (choice: 'auto' | typeof language) => renderToStaticMarkup(
      React.createElement(LanguagePicker, { language, choice, onChange() {} })
    );
    assert.ok(render('auto').includes(`aria-label="${t.language}, ${t.currently} ${automatic[language]} (${t.name})"`));
    const explicit = render(language);
    assert.ok(explicit.includes(`aria-label="${t.language}, ${t.currently} ${t.name}"`));
    const appearance = (choice?: 'auto' | typeof language) => renderToStaticMarkup(
      React.createElement(HomeText.Provider, { value: t }, React.createElement(AppearanceSwitcher, {
        language, languageSelection: choice && { choice, onChange() {} },
      }))
    );
    const auto = appearance('auto');
    const code = language === 'zh-Hans' ? 'ZH' : language.toUpperCase();
    assert.ok(explicit.includes(`>${code}</button>`));
    assert.ok(auto.includes(`<span class="language-code">${code}</span>`));
    assert.ok(auto.includes(`${t.language}, ${t.currently} ${automatic[language]} (${t.name})`));
    assert.ok(appearance(language).includes(`${t.language}, ${t.currently} ${t.name}`));
    assert.equal(appearance(), appearance(language));
  }
});

test('the site respects explicit choices, regional language tags and fallback order', () => {
  assert.equal(preferredLanguage('fr', ['de']), 'fr');
  assert.equal(preferredLanguage('invalid', ['it-IT', 'zh-CN']), 'zh-Hans');
  assert.equal(preferredLanguage(null, ['ja-JP', 'fr']), 'ja');
  assert.equal(preferredLanguage(null, ['es']), 'es');
  assert.equal(preferredLanguage(null, ['es-ES']), 'es');
  assert.equal(preferredLanguage(null, ['it-IT']), 'en');
  assert.equal(preferredLanguage('constructor', ['de-AT']), 'de');
});

test('language preferences survive sign-in and tolerate blocked storage', t => {
  const storage = new Map<string, string>();
  const localStorage = { removeItem: (key: string) => storage.delete(key), getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) };
  const browser = { navigator: { languages: ['ko-KR'] }, localStorage };
  Object.assign(globalThis, { window: browser });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  rememberLanguage('ru');
  assert.equal(siteLanguage(), 'ru');
  rememberLanguage('auto');
  assert.equal(siteLanguage(), 'ko');
  browser.navigator.languages = ['es-MX', 'fr-CA'];
  assert.equal(siteLanguage(), 'es');
  browser.navigator.languages = ['it-IT', 'fr-CA'];
  assert.equal(siteLanguage(), 'fr');
  rememberLanguage('en');
  assert.equal(siteLanguage(), 'en');
  browser.navigator.languages = ['ko-KR'];
  Object.defineProperty(browser, 'localStorage', { get() { throw new Error('blocked'); } });
  rememberLanguage('fr');
  assert.equal(siteLanguage(), 'ko');
});

test('dashboard translations keep placeholders, gateway consent and provider error details', () => {
  const tokens = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const code of languages) {
    const copy = dashboardCopy[code];
    for (const key of Object.keys(copy) as (keyof typeof copy)[]) {
      assert.ok(copy[key].trim());
      assert.deepEqual(tokens(copy[key]), tokens(dashboardCopy.en[key]), code + ' ' + key);
    }
    const markup = renderToStaticMarkup(React.createElement(DashboardLanguage.Provider, { value: code },
      React.createElement(ConfirmBrowserAccess, { name: 'a$&b', busy: false, onConfirm() {}, onCancel() {} })));
    assert.ok(markup.includes('a$&amp;b'));
    assert.ok(markup.includes(copy.disclosure));
    assert.ok(markup.includes(copy.enableOpen));
    assert.deepEqual(readCallback('?error=access_denied', '', copy), { kind: 'error', message: copy.loginCancelled });
    assert.deepEqual(readCallback('?error=other&error_description=Details', '', copy), { kind: 'error', message: 'Details' });
  }
});

test('workspace translations update immediately and preserve placeholders', async t => {
  const { uiText, setWorkspaceLanguage } = await import('../src/workspaceText');
  const { default: messages } = await import('../src/workspaceLocales/messages.json', { with: { type: 'json' } });
  const documentElement = { lang: 'en' };
  Object.assign(globalThis, { document: { documentElement } });
  t.after(() => {
    setWorkspaceLanguage('en');
    Reflect.deleteProperty(globalThis, 'document');
  });
  for (const code of languages) {
    if (code === 'en') continue;
    await setWorkspaceLanguage(code);
    assert.equal(documentElement.lang, code);
    assert.equal(uiText('Inbox'), messages[code].Inbox);
    assert.equal(uiText('constructor'), 'constructor');
    assert.equal(uiText('My project / 42'), 'My project / 42');
    assert.deepEqual(Object.keys(messages[code]), Object.keys(messages.ja));
    for (const [key, value] of Object.entries(messages[code])) {
      assert.ok(value.trim(), key);
      assert.equal(value.match(/%@/g)?.length, key.match(/%@/g)?.length, key);
    }
  }
  setWorkspaceLanguage('en');
  assert.equal(uiText('Inbox'), 'Inbox');
});
