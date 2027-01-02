import React from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import { automatic, homeCopy, homePath, languages, type Language, type LanguageChoice } from '../homeLanguages';
import { AppearancePanel, LanguageIndicator } from './AppearanceMenu';

function choices(language: Language) {
  return (['auto', ...languages] as const).map(code => ({
    code,
    name: code === 'auto' ? automatic[language] : homeCopy[code].name,
    lang: code === 'auto' ? language : code,
  }));
}

export type LanguageSelection = {
  choice: LanguageChoice;
  onChange: (choice: LanguageChoice) => void;
};

export function languageName(language: Language, choice?: LanguageChoice) {
  const name = homeCopy[language].name;
  return choice === 'auto' ? `${automatic[language]} (${name})` : name;
}

export function LanguageOptions({ language, choice, onChange }: LanguageSelection & { language: Language }) {
  return (
    <Menu.RadioGroup value={choice} onValueChange={code => onChange(code)}>
      {choices(language).map(({ code, name, lang }) => (
        <Menu.RadioItem key={code} value={code} label={name} lang={lang} closeOnClick className="appearance-option language-option">
          {name}
          <Menu.RadioItemIndicator><Check size={16} aria-hidden="true" /></Menu.RadioItemIndicator>
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

// Guest access only offers language settings.
export function LanguagePicker(props: LanguageSelection & { language: Language }) {
  const t = homeCopy[props.language];
  const name = languageName(props.language, props.choice);
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        className="appearance-trigger language-trigger"
        aria-label={`${t.language}, ${t.currently} ${name}`}
        title={`${t.language} · ${name}`}
      >
        <LanguageIndicator language={props.language} />
      </Menu.Trigger>
      <AppearancePanel heading={t.language}>
        <LanguageOptions {...props} />
      </AppearancePanel>
    </Menu.Root>
  );
}

// Public pages keep real translation links, including on static articles and before hydration.
export function LanguageLinks({ language, page = '/', interactive = false }: {
  language: Language;
  page?: string;
  interactive?: boolean;
}) {
  const Link = interactive ? Menu.LinkItem : 'a';
  return choices(language).map(({ code, name, lang }) => (
    <Link
      key={code}
      {...(interactive && { closeOnClick: true })}
      className="appearance-option language-option"
      data-choice={code}
      lang={lang}
      hrefLang={code === 'auto' ? undefined : code}
      href={code === 'auto' ? page : homePath(code) + page.slice(1)}
      aria-current={language === code ? 'page' : undefined}
    >
      {name}
      {language === code && <Check size={16} aria-hidden="true" />}
    </Link>
  ));
}

export function LanguageMenu({ language, page = '/' }: { language: Language; page?: string }) {
  const t = homeCopy[language];
  const homepage = page === '/';
  return (
    <details className="home-language">
      <summary
        className={`appearance-trigger ${homepage ? 'look-trigger' : 'language-trigger'}`}
        aria-label={`${t.language}, ${t.currently} ${t.name}`}
        title={`${t.language} · ${t.name}`}
      >
        <LanguageIndicator language={language} appearance={homepage} />
      </summary>
      <div className="appearance-picker">
        <div className="appearance-heading">{t.language}</div>
        <LanguageLinks language={language} page={page} />
      </div>
    </details>
  );
}
