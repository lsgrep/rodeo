import type { ReactNode } from 'react';
import { setWorkspaceLanguage, useWorkspaceChoice, useWorkspaceLanguage } from '../workspaceText';
import { AppearanceSwitcher } from './AppearanceSwitcher';
import { LanguagePicker } from './LanguagePicker';

export function WorkspaceLanguage() {
  const language = useWorkspaceLanguage();
  const choice = useWorkspaceChoice();
  return <LanguagePicker language={language} choice={choice} onChange={setWorkspaceLanguage} />;
}

export function WorkspaceAppearance({ children }: { children?: ReactNode }) {
  const language = useWorkspaceLanguage();
  const choice = useWorkspaceChoice();
  return (
    <AppearanceSwitcher language={language} languageSelection={{ choice, onChange: setWorkspaceLanguage }}>
      {children}
    </AppearanceSwitcher>
  );
}
