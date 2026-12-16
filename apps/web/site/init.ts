import { applyFont, applyTheme, storedFont, storedTheme } from '../src/theme';

// Apply saved preferences before the first paint, even on a slow connection.
applyTheme(storedTheme());
applyFont(storedFont());
