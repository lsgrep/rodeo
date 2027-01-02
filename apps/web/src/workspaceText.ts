import { useSyncExternalStore } from 'react';
import { languageKey, languageChoice, type LanguageChoice, languages, rememberLanguage, siteLanguage, type Language } from './homeLanguages';

const catalog: Partial<Record<Language, Record<string, string>>> = {};
const catalogPromises: Partial<Record<Language, Promise<void>>> = {};
let catalogVersion = 0;

const localeLoaders: Record<Exclude<Language, 'en'>, () => Promise<{ default?: Record<string, string> } | Record<string, string>>> = {
  'zh-Hans': () => import('./workspaceLocales/locales/zh-Hans.json'),
  ja: () => import('./workspaceLocales/locales/ja.json'),
  ru: () => import('./workspaceLocales/locales/ru.json'),
  ko: () => import('./workspaceLocales/locales/ko.json'),
  fr: () => import('./workspaceLocales/locales/fr.json'),
  de: () => import('./workspaceLocales/locales/de.json'),
  es: () => import('./workspaceLocales/locales/es.json'),
};

let choice = languageChoice();
let language = siteLanguage(choice);
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach(listener => listener());
}

function ensureCatalog(target: Language): Promise<void> {
  if (target === 'en' || catalog[target]) return Promise.resolve();
  let pending = catalogPromises[target];
  if (!pending) {
    pending = localeLoaders[target]()
      .then(mod => {
        const dict = ('default' in mod && mod.default ? mod.default : mod) as Record<string, string>;
        catalog[target] = dict;
        catalogVersion += 1;
        notify();
      })
      .catch(() => {
        delete catalogPromises[target];
      });
    catalogPromises[target] = pending;
  }
  return pending;
}

if (language !== 'en') {
  void ensureCatalog(language);
}

export function setWorkspaceLanguage(code: LanguageChoice, share = true): Promise<void> {
  if (code !== 'auto' && !languages.includes(code)) return Promise.resolve();
  rememberLanguage(code, share);
  if (share && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('rodeo:appearance', { detail: { key: languageKey, id: code } }));
  choice = code;
  return refresh();
}

function refresh(): Promise<void> {
  language = siteLanguage(choice);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
  }
  const ready = language !== 'en' && !catalog[language] ? ensureCatalog(language) : Promise.resolve();
  notify();
  return ready;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (typeof window !== 'undefined') {
    window.addEventListener('languagechange', refresh);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== 'undefined') {
      window.removeEventListener('languagechange', refresh);
    }
  };
}

export function useWorkspaceChoice() {
  return useSyncExternalStore(subscribe, () => choice, () => 'auto' as const);
}

export function useWorkspaceLanguage(): Language {
  useSyncExternalStore(subscribe, () => `${language}:${catalogVersion}`, () => 'en:0');
  return language;
}

// Only call with interface copy. Never send transcript, terminal or project data through this lookup.
export function uiText(source: string): string {
  const strings = catalog[language];
  return strings && Object.hasOwn(strings, source) ? strings[source] : source;
}
