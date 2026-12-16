import { applyFont, applyTheme, storedFont, storedTheme } from '../src/theme';

// Apply saved preferences before the first paint, even on a slow connection.
applyTheme(storedTheme());
applyFont(storedFont());

// Preserve any events from the async container and queue the startup event.
declare global {
  interface Window {
    dataLayer: unknown[];
    gtag: (...args: unknown[]) => void;
  }
}

window.dataLayer = window.dataLayer || [];
window.gtag = function gtag() {
  window.dataLayer.push(arguments);
};
window.gtag('js', new Date());
