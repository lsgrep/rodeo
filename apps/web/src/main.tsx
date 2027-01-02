import { HomeText } from './homeLocales/context';
import { homeCopy, languageKey } from './homeLanguages';
import { WorkspaceAppearance } from './components/WorkspaceLanguage';
import { ApproveBrowserAccess } from './components/ApproveBrowserAccess';
import { UnlockWorkspace } from './components/UnlockWorkspace';
import {
  bootstrapBrowserE2e,
  isRemoteMachineOrigin,
  type MacE2eInfo,
} from './e2e/browserE2eClient';
import { setWorkspaceLanguage, useWorkspaceLanguage } from './workspaceText';
import React, { Suspense, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { localToken } from './localAccess';
import { App } from './App';
import { installChunkErrorRecovery, lazyWithRecovery } from './chunkRecovery';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MessageDrafts } from './components/messageDrafts';
import { goalViews } from './goals';
import { machineId, resolveSurfaceRoute, type SurfaceRoute } from './routing';
import './ui.css';
import { applyFont, applyTheme, linkAppearance, storedFont, storedTheme } from './theme';
import './fonts.css';
import './themes.css';
import './styles.css';
import './studio.css';
import './components/AgentLibrary.css';
import './components/adminHealth.css';
import './components/briefings.css';
import './motion.css';
import './home.css';
import './ranch.css';
import './components/routines.css';

// Listen before the dashboard sends its choices on iframe load.
if (machineId(location.hostname) && window.parent !== window) {
  linkAppearance(window.parent, ['https://rdo.run']);
  window.addEventListener('rodeo:apply-appearance', event => {
    const { key, id } = (event as CustomEvent).detail;
    if (key === languageKey) setWorkspaceLanguage(id, false);
  });
}

applyTheme(storedTheme());
applyFont(storedFont());
installChunkErrorRecovery();

const HomePage = lazyWithRecovery(async () => ({ default: (await import('./components/HomePage')).HomePage }));
const AdminHealth = lazyWithRecovery(async () => ({ default: (await import('./components/AdminHealth')).AdminHealth }));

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
  const language = useWorkspaceLanguage();
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  const [surface, setSurface] = useState<SurfaceRoute>(readAndNormalizeSurface);
  // A host restart rotates the local token and unmounts App during unlock.
  // Keep drafts and attachments in this tab's memory across that transition.
  const [drafts] = useState(() => new MessageDrafts());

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
  const [e2eGate, setE2eGate] = useState<
    | { kind: 'checking' }
    | { kind: 'ready' }
    | { kind: 'approval'; info?: MacE2eInfo; keyChanged?: boolean; revoked?: boolean }
  >(() => (isRemoteMachineOrigin() ? { kind: 'checking' } : { kind: 'ready' }));

  useEffect(() => {
    const lock = () => setLocked(true);
    window.addEventListener('rodeo:lock', lock);
    return () => window.removeEventListener('rodeo:lock', lock);
  }, []);

  useEffect(() => {
    if (!isRemoteMachineOrigin()) return;
    let active = true;
    void bootstrapBrowserE2e()
      .then((res) => {
        if (!active) return;
        if (res.kind === 'ready') setE2eGate({ kind: 'ready' });
        else if (res.kind === 'approval_required') {
          setE2eGate({ kind: 'approval', info: res.info, keyChanged: res.keyChanged });
        } else {
          setE2eGate({ kind: 'approval' });
        }
      })
      .catch(() => {
        if (active) setE2eGate({ kind: 'approval' });
      });
    const onE2eLock = () => setE2eGate({ kind: 'approval', revoked: true });
    window.addEventListener('rodeo:e2e-lock', onE2eLock);
    return () => {
      active = false;
      window.removeEventListener('rodeo:e2e-lock', onE2eLock);
    };
  }, []);

  const renderRemoteGate = () => {
    if (e2eGate.kind === 'checking') return null;
    if (e2eGate.kind === 'approval') {
      return (
        <ApproveBrowserAccess
          initialInfo={e2eGate.info}
          initialKeyChanged={e2eGate.keyChanged}
          revoked={e2eGate.revoked}
          onApproved={() => setE2eGate({ kind: 'ready' })}
        />
      );
    }
    return null;
  };

  if (surface === 'admin') {
    const remoteGate = renderRemoteGate();
    return (
      <HomeText.Provider value={homeCopy[language]}>
        {locked
          ? <UnlockWorkspace onUnlock={() => setLocked(false)} />
          : e2eGate.kind !== 'ready'
            ? remoteGate
            : (
              <Suspense fallback={null}>
                <main className="main-v2 system-main" style={{ minHeight: '100vh' }}>
                  <AdminHealth
                    projects={[]}
                    onOpenLogs={() => {
                      window.location.href = '/arena#logs';
                    }}
                  />
                </main>
              </Suspense>
            )}
      </HomeText.Provider>
    );
  }
  return surface === 'arena' ? (
    <HomeText.Provider value={homeCopy[language]}>
      {locked
        ? <UnlockWorkspace onUnlock={() => setLocked(false)} />
        : e2eGate.kind !== 'ready'
          ? renderRemoteGate()
          : <App goalViews={goalViews} drafts={drafts} />}
    </HomeText.Provider>
  ) : (
    <Suspense fallback={null}>
      <HomePage language={language} appearance={<WorkspaceAppearance />} />
    </Suspense>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <RootRouter />
    </ErrorBoundary>
  </React.StrictMode>
);
