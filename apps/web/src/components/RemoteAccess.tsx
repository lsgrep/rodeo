import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Globe, X } from 'lucide-react';
import { fontKey, linkAppearance, siteFont, siteTheme, themeKey } from '../theme';
import { openUrl, remoteOrigin, type GatewayStatus } from '../cloud/gateway';

// A connected Mac's Rodeo, served by the browser gateway on its own origin.
export function RemotePanel({ device, onClose }: { device: { id: string; name: string }; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    openUrl(device.id).then(setSrc, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [device.id]);

  useEffect(() => {
    const workspace = frame.current?.contentWindow;
    if (workspace) return linkAppearance(workspace, [remoteOrigin(device.id)]);
  }, [src, device.id]);

  function syncAppearance() {
    const workspace = frame.current?.contentWindow;
    workspace?.postMessage({ type: 'rodeo:appearance', key: themeKey, id: siteTheme() }, remoteOrigin(device.id));
    workspace?.postMessage({ type: 'rodeo:appearance', key: fontKey, id: siteFont() }, remoteOrigin(device.id));
  }

  async function popOut() {
    window.open(await openUrl(device.id), '_blank', 'noopener');
  }

  return (
    <section className="dashboard-card remote-panel" aria-label={'Rodeo on ' + device.name}>
      <header>
        <strong>{device.name}</strong>
        <span className="remote-actions">
          <button type="button" className="account-button" onClick={() => void popOut()}>
            <ExternalLink size={14} aria-hidden="true" />
            Pop out
          </button>
          <button type="button" className="account-button" onClick={onClose} aria-label="Close">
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
            title={'Rodeo on ' + device.name}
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
  busy,
  onConfirm,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="dashboard-card access-confirm" role="dialog" aria-label="Turn on browser access">
      <Globe size={18} aria-hidden="true" />
      <div>
        <h2>Open {name} in this browser?</h2>
        <p>
          This turns on browser access. rdo.run then carries your Rodeo sessions to your connected Macs, and can read
          them while they pass through. You can turn it off below at any time.
        </p>
      </div>
      <span className="remote-actions">
        <button type="button" className="account-button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="account-button primary" onClick={onConfirm} disabled={busy}>
          {busy ? 'Turning on…' : 'Turn on and open'}
        </button>
      </span>
    </div>
  );
}

export function BrowserAccess({
  status,
  busy,
  onTurnOff,
}: {
  status: GatewayStatus | undefined;
  busy: boolean;
  onTurnOff: () => void;
}) {
  return (
    <div className="dashboard-card access-card">
      <div>
        <h2>Browser access</h2>
        <p>
          {status?.enabled
            ? 'On. Use Open to control a connected Mac from this browser.'
            : 'Off. Turn it on with Open next to a connected Mac.'}
        </p>
      </div>
      {status?.enabled && (
        <button type="button" className="account-button" onClick={onTurnOff} disabled={busy}>
          {busy ? 'Turning off…' : 'Turn off'}
        </button>
      )}
    </div>
  );
}
