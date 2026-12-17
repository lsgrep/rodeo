import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { localToken, unlock } from './localAccess';
import { App } from './App';
import { goalViews } from './goals';
import { HomePage } from './components/HomePage';
import { machineId, resolveSurfaceRoute, type SurfaceRoute } from './routing';
import './ui.css';
import { applyFont, applyTheme, linkAppearance, storedFont, storedTheme } from './theme';
import './fonts.css';
import './themes.css';
import './styles.css';
import './studio.css';
import './motion.css';
import './home.css';

// Listen before the dashboard sends its choices on iframe load.
if (machineId(location.hostname) && window.parent !== window) {
  linkAppearance(window.parent, ['https://rdo.run']);
}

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

  const [locked, setLocked] = useState(() => ['localhost', '127.0.0.1'].includes(location.hostname) && !localToken());
  const [error, setError] = useState('');
  useEffect(() => {
    const lock = () => setLocked(true);
    window.addEventListener('rodeo:lock', lock);
    return () => window.removeEventListener('rodeo:lock', lock);
  }, []);
  if (surface === 'arena' && locked) return (
    <main className="home-shell">
      <form className="dashboard-card" style={{ maxWidth: 480, margin: '16vh auto', padding: 28, display: 'grid', gap: 16 }}
        onSubmit={async e => {
          e.preventDefault();
          const token = String(new FormData(e.currentTarget).get('token')).trim();
          try { await unlock(token); setLocked(false); }
          catch { setError('Check the token and make sure the local server is running.'); }
        }}>
        <h1>Unlock Rodeo</h1>
        <p>Paste the token from <code>~/.rodeo-core/auth.token</code> for the packaged CLI or <code>~/.rodeo/auth.token</code> for a source build. If you set <code>RODEO_DATA_DIR</code>, look there instead.</p>
        <input name="token" aria-label="Local token" type="password" autoComplete="off" required autoFocus style={{ padding: 10, border: '1px solid currentColor', borderRadius: 6 }} />
        {error && <p role="alert">{error}</p>}
        <button className="account-button" type="submit">Unlock this tab</button>
      </form>
    </main>
  );
  return surface === 'arena' ? <App goalViews={goalViews} /> : <HomePage />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
