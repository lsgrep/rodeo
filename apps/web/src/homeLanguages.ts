import { displayPreference, saveDisplayPreference } from './displayPreferences';
import english from './homeLocales/en';
import zhHans from './homeLocales/zh-Hans';
import ja from './homeLocales/ja';
import ru from './homeLocales/ru';
import ko from './homeLocales/ko';
import fr from './homeLocales/fr';
import de from './homeLocales/de';
import es from './homeLocales/es';
export const languages = ['en', 'zh-Hans', 'ja', 'ru', 'ko', 'fr', 'de', 'es'] as const;
export type Language = (typeof languages)[number];

export function homePath(language: Language) {
  return language === 'en' ? '/' : '/' + language.toLowerCase() + '/';
}

export const homeCopy = { en: english, 'zh-Hans': zhHans, ja, ru, ko, fr, de, es };

// The callback and dashboard have fixed URLs. Keep the language out of OAuth parameters.
export const languageKey = 'rodeo.siteLanguage';

export function preferredLanguage(saved: string | null, preferences: readonly string[]): Language {
  const selected = languages.find(code => code === saved);
  if (selected) return selected;
  for (const tag of preferences) {
    const base = tag.toLowerCase().split('-')[0];
    const match = languages.find(code => code.split('-')[0] === base);
    if (match) return match;
  }
  return 'en';
}

export type LanguageChoice = Language | 'auto';
export const automatic = {
  en: 'Automatic', 'zh-Hans': '自动', ja: '自動', ru: 'Авто', ko: '자동', fr: 'Automatique', de: 'Automatisch', es: 'Automático',
};

export function languageChoice(): LanguageChoice {
  return displayPreference(languageKey, [...languages, 'auto'] as const) ?? 'auto';
}

export function siteLanguage(choice = languageChoice()): Language {
  if (choice !== 'auto') return choice;
  if (typeof window === 'undefined') return 'en';
  const browser = window.navigator;
  return preferredLanguage(null, browser?.languages?.length ? browser.languages : [browser?.language ?? '']);
}

export function rememberLanguage(language: LanguageChoice, share = true) {
  return saveDisplayPreference(languageKey, language, share);
}
