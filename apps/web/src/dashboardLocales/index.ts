import { createContext, useContext } from 'react';
import type { Language } from '../homeLanguages';
import en from './en';
import zhHans from './zh-Hans';
import ja from './ja';
import ru from './ru';
import ko from './ko';
import fr from './fr';
import de from './de';
import es from './es';

export const dashboardCopy = { en, 'zh-Hans': zhHans, ja, ru, ko, fr, de, es };
export const DashboardLanguage = createContext<Language>('en');

export function useDashboardText() {
  const language = useContext(DashboardLanguage);
  return dashboardCopy[language];
}
