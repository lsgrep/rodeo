import React, { useEffect, useLayoutEffect, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check, Languages, Type } from 'lucide-react';
import {
  applyFont, applyTheme, fontKey, fonts, storedFont, storedTheme, themeKey, themes, type FontId, type ThemeId,
} from '../theme';
import { AppearanceMenu, AppearanceSection } from './AppearanceMenu';
import { LanguageLinks, LanguageOptions, languageName, type LanguageSelection } from './LanguagePicker';
import type { Language } from '../homeLanguages';
import { saveDisplayPreference } from '../displayPreferences';
import { useHomeText } from '../homeLocales/context';

export function AppearanceSwitcher({ language, languageSelection, loadTheme = storedTheme, loadFont = storedFont, children }: {
  language: Language;
  languageSelection?: LanguageSelection;
  loadTheme?: () => ThemeId;
  loadFont?: () => FontId;
  children?: React.ReactNode;
}) {
  const t = useHomeText();
  const theme = usePreference(themes, themeKey, loadTheme, applyTheme);
  const font = usePreference(fonts, fontKey, loadFont, applyFont);
  const currentLanguage = languageName(language, languageSelection?.choice);
  const description = [
    `${t.language}, ${t.currently} ${currentLanguage}`,
    `${t.theme}, ${t.currently} ${theme.name}`,
    `${t.font}, ${t.currently} ${font.name}`,
  ].join('. ');

  return (
    <AppearanceMenu
      language={language}
      label={t.appearance}
      title={`${t.language} · ${t.theme} · ${t.fontLabel}`}
      description={description}
    >
      <AppearanceSection label={t.language} name={currentLanguage} icon={<Languages size={16} aria-hidden="true" />}>
        {languageSelection
          ? <LanguageOptions language={language} {...languageSelection} />
          : <LanguageLinks language={language} interactive />}
      </AppearanceSection>
      <PreviewMenu kind="theme" {...theme} />
      <PreviewMenu kind="font" {...font} />
      {children}
    </AppearanceMenu>
  );
}

type Option<Id> = { id: Id; name: string; light?: boolean };

// Keep the saved preferences and remote listeners alive while the menu is closed.
function usePreference<Id extends string>(
  options: readonly Option<Id>[],
  storageKey: typeof themeKey | typeof fontKey,
  load: () => Id,
  apply: (id: Id) => void,
) {
  const [selected, setSelected] = useState(load);
  const [preview, setPreview] = useState<Id>();
  const [sessionOnly, setSessionOnly] = useState(false);

  useLayoutEffect(() => {
    apply(preview ?? selected);
  }, [apply, preview, selected]);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setSelected(load());
    }
    function receive(event: Event) {
      const { key, id } = (event as CustomEvent).detail;
      if (key === storageKey && options.some((option) => option.id === id)) save(id, false);
    }
    const media = storageKey === themeKey && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)')
      : undefined;
    const syncScheme = () => setSelected(load());
    window.addEventListener('storage', sync);
    window.addEventListener('rodeo:apply-appearance', receive);
    media?.addEventListener?.('change', syncScheme);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('rodeo:apply-appearance', receive);
      media?.removeEventListener?.('change', syncScheme);
    };
  }, [load, options, storageKey]);

  function choose(id: Id) {
    save(id);
    window.dispatchEvent(new CustomEvent('rodeo:appearance', { detail: { key: storageKey, id } }));
  }

  function save(id: Id, share = true) {
    setPreview(undefined);
    setSelected(id);
    setSessionOnly(!saveDisplayPreference(storageKey, id, share));
  }

  const name = options.find(option => option.id === selected)?.name ?? selected;
  return { options, name, selected, choose, setPreview, sessionOnly };
}

function PreviewMenu<Id extends string>({
  kind, options, name, selected, choose, setPreview, sessionOnly,
}: ReturnType<typeof usePreference<Id>> & { kind: 'theme' | 'font' }) {
  const isTheme = kind === 'theme';
  const t = useHomeText();
  const label = isTheme ? t.theme : t.fontLabel;
  const heading = isTheme ? t.workspaceTheme : t.font;
  const renderItem = (option: Option<Id>) => (
    <Menu.RadioItem
      key={option.id}
      value={option.id}
      data-palette={option.id}
      data-font={isTheme ? undefined : option.id}
      label={option.name}
      closeOnClick
      className={`appearance-option ${kind}-option`}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setPreview(option.id);
      }}
    >
      {isTheme && (
        <span data-theme={option.id} className="theme-sample" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      )}
      <span>{option.name}</span>
      {!isTheme && <span className="font-sample" aria-hidden="true">0O 1lI =&gt;</span>}
      <Menu.RadioItemIndicator>
        <Check size={16} />
      </Menu.RadioItemIndicator>
    </Menu.RadioItem>
  );
  return (
    <AppearanceSection
      label={label}
      heading={heading}
      name={name}
      icon={isTheme ? <span aria-hidden="true" className="theme-wheel" /> : <Type size={16} aria-hidden="true" />}
      onOpenChange={() => setPreview(undefined)}
      onItemHighlighted={(item, { reason }) => {
        if (!item || reason !== 'none') {
          setPreview(options.find((option) => option.id === item?.dataset.palette)?.id);
        }
      }}
    >
      <Menu.RadioGroup
        value={selected}
        onValueChange={choose}
        onPointerLeave={() => setPreview(undefined)}
      >
        {isTheme ? (
          <>
            <Menu.Group>
              <Menu.GroupLabel className="theme-group-label">{t.dark}</Menu.GroupLabel>
              {options.filter((option) => !option.light).map(renderItem)}
            </Menu.Group>
            <Menu.Group>
              <Menu.GroupLabel className="theme-group-label">{t.light}</Menu.GroupLabel>
              {options.filter((option) => option.light).map(renderItem)}
            </Menu.Group>
          </>
        ) : (
          options.map(renderItem)
        )}
      </Menu.RadioGroup>
      <footer role={sessionOnly ? 'status' : undefined}>{sessionOnly ? t.storage : t.hover}</footer>
    </AppearanceSection>
  );
}
