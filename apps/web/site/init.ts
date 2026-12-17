import { applyFont, applyTheme, siteFont, siteTheme } from '../src/theme';

// Apply saved preferences before the first paint, even on a slow connection.
applyTheme(siteTheme());
applyFont(siteFont());
