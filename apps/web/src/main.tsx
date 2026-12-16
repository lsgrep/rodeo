import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { HomePage } from './components/HomePage';
import { resolveSurfaceRoute, type SurfaceRoute } from './routing';
import './ui.css';
import { applyFont, applyTheme, storedFont, storedTheme } from './theme';
import './fonts.css';
import './themes.css';
import './styles.css';
import './studio.css';
import './motion.css';
import './home.css';

applyTheme(storedTheme());
applyFont(storedFont());

function readAndNormalizeSurface(): SurfaceRoute {
  const { surface, redirectUrl } = resolveSurfaceRoute(
    window.location.pathname,
    window.location.search,
    window.location.hash
  );
  if (redirectUrl) {
    window.history.replaceState(null, '', redirectUrl);
  }
  return surface;
}

function RootRouter() {
  const [surface, setSurface] = useState<SurfaceRoute>(readAndNormalizeSurface);

  useEffect(() => {
    const syncRoute = () => setSurface(readAndNormalizeSurface());
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('rodeo:navigate', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('rodeo:navigate', syncRoute);
    };
  }, []);

  return surface === 'arena' ? <App /> : <HomePage />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
