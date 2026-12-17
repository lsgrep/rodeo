import React from 'react';
import { hydrateRoot } from 'react-dom/client';
import { AccountButton } from '../src/components/Account';
import { HomePage } from '../src/components/HomePage';
import { ThemeSwitcher } from '../src/components/ThemeSwitcher';
import { siteFont, siteTheme } from '../src/theme';

hydrateRoot(
  document.getElementById('homepage')!,
  <HomePage
    appearance={<ThemeSwitcher loadTheme={siteTheme} loadFont={siteFont} />}
    account={location.hostname === 'preview.rdo.run' ? undefined : <AccountButton />}
  />
);
