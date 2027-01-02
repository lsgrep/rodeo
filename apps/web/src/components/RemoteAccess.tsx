import { languageKey, languageChoice, type LanguageChoice } from '../homeLanguages';
import { useDashboardText } from '../dashboardLocales';
import { useHomeText } from '../homeLocales/context';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Globe, X } from 'lucide-react';
import { fontKey, linkAppearance, siteFont, siteTheme, themeKey } from '../theme';
import { linkRemoteSession, openUrl, remoteOrigin, type GatewayStatus } from '../cloud/gateway';
import { DeviceIcon } from './DeviceIcon';

// A connected Mac's Rodeo, served by the browser gateway on its own origin.
export function RemotePanel({ device, onClose, choice = languageChoice() }: { choice?: LanguageChoice; device: { remote_name: string; name: string; platform?: string | null }; onClose: () => void }) {
  const t = useDashboardText();
  const home = useHomeText();
  const title = t.onDevice.replace('{name}', () => device.name);
  const remoteName = device.remote_name;
  const origin = remoteOrigin(remoteName);
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    openUrl(remoteName).then(setSrc, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [remoteName]);

  useEffect(() => {
    const workspace = frame.current?.contentWindow;
    if (!workspace) return;
    const unlinkAppearance = linkAppearance(workspace, [origin]);
    const unlinkSession = linkRemoteSession(workspace, remoteName);
    return () => {
      unlinkAppearance();
      unlinkSession();
    };
  }, [src, origin, remoteName]);

  function syncLanguage() {
    frame.current?.contentWindow?.postMessage({ type: 'rodeo:appearance', key: languageKey, id: choice }, origin);
  }

  useEffect(syncLanguage, [choice, origin]);

  function syncAppearance() {
    syncLanguage();
    const workspace = frame.current?.contentWindow;
    workspace?.postMessage({ type: 'rodeo:appearance', key: themeKey, id: siteTheme() }, origin);
    workspace?.postMessage({ type: 'rodeo:appearance', key: fontKey, id: siteFont() }, origin);
  }

  async function popOut() {
    window.open(await openUrl(remoteName), '_blank', 'noopener');
  }

  return (
    <section className="dashboard-card remote-panel" aria-label={title}>
      <header>
        <strong className="device-identity"><DeviceIcon platform={device.platform} />{device.name}</strong>
        <span className="remote-actions">
          <button type="button" className="account-button" title={origin} onClick={() => void popOut()}>
            <ExternalLink size={14} aria-hidden="true" />
            {t.popOut}
          </button>
          <button type="button" className="account-button" onClick={onClose} aria-label={home.close}>
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      </header>
      {error ? (
        <p className="signin-error" role="alert">
          {error}
        </p>
      ) : (
        src && (
          <iframe
            ref={frame}
            title={title}
            src={src}
            onLoad={syncAppearance}
            allow="clipboard-read; clipboard-write"
          />
        )
      )}
    </section>
  );
}

export function ConfirmBrowserAccess({
  name,
  sharing,
  busy,
  onConfirm,
  onCancel,
}: {
  name: string;
  sharing?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useDashboardText();
  return (
    <div className="dashboard-card access-confirm" role="dialog" aria-label={t.enable}>
      <Globe size={18} aria-hidden="true" />
      <div>
        <h2>{(sharing ? t.confirmShare : t.confirmOpen).replace('{name}', () => name)}</h2>
        <p>
          {t.disclosure}
        </p>
      </div>
      <span className="remote-actions">
        <button type="button" className="account-button" onClick={onCancel} disabled={busy}>
          {t.cancel}
        </button>
        <button type="button" className="account-button primary" onClick={onConfirm} disabled={busy}>
          {busy ? t.enabling : sharing ? t.enableContinue : t.enableOpen}
        </button>
      </span>
    </div>
  );
}

export function BrowserAccess({
  status,
  busy,
  onRetry,
  onTurnOff,
}: {
  status: GatewayStatus | undefined;
  busy: boolean;
  onRetry: () => void;
  onTurnOff: () => void;
}) {
  const t = useDashboardText();
  return (
    <div className="dashboard-card access-card">
      <div>
        <h2>{t.browserAccess}</h2>
        <p>
          {!status ? (busy ? t.checkingDevice : null) : status.enabled
            ? t.enabled
            : t.disabled}
        </p>
      </div>
      {!status && !busy && (
        <button type="button" className="account-button" onClick={onRetry}>{t.tryAgain}</button>
      )}
      {status?.enabled && (
        <button type="button" className="account-button" onClick={onTurnOff} disabled={busy}>
          {busy ? t.disabling : t.disable}
        </button>
      )}
    </div>
  );
}
