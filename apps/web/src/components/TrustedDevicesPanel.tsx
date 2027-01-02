import React, { useCallback, useEffect, useState } from 'react';
import { Globe, Laptop, QrCode, ShieldCheck, Smartphone } from 'lucide-react';
import {
  api,
  type CloudActiveBrowserSession,
  type CloudPairingSession,
  type CloudPendingBrowserApproval,
  type CloudTrustedDevice,
} from '../api';
import { localToken } from '../localAccess';
import { uiText } from '../workspaceText';
import { Toggle } from './Controls';
import { QrSvg } from './QrSvg';
import { ActionButton, Button } from './ui/button';

export function TrustedDevicesPanel({ revision }: { revision: number }) {
  const local = !!localToken();
  const [enforced, setEnforced] = useState(false);
  const [devices, setDevices] = useState<CloudTrustedDevice[]>([]);
  const [activeSessions, setActiveSessions] = useState<CloudActiveBrowserSession[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<CloudPendingBrowserApproval[]>([]);
  const [pairing, setPairing] = useState<CloudPairingSession | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busyToggle, setBusyToggle] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!local) return;
    try {
      const [list, approvals] = await Promise.all([
        api.cloudDevices(),
        api.cloudPendingApprovals().catch(() => ({ approvals: [], activeSessions: [] })),
      ]);
      setEnforced(list.enforced);
      setDevices(list.devices);
      setActiveSessions(list.activeSessions ?? approvals.activeSessions ?? []);
      setPendingApprovals(approvals.approvals ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [local]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  useEffect(() => {
    if (!pairing || (pairing.state !== 'waiting' && pairing.state !== 'pending_confirm')) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.cloudPairingStatus(pairing.sessionId);
        if (!active) return;
        setPairing((prev) => ({ ...next, uri: prev?.uri }));
        if (next.state === 'completed' || next.state === 'cancelled' || next.state === 'expired') {
          void load();
        }
      } catch {
        // ignore transient error
      }
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pairing, load]);

  if (!local) return null;

  const onceSessions = activeSessions.filter((s) => s.mode === 'allow_once');

  return (
    <section className="acp-settings trusted-devices-panel" aria-labelledby="trusted-devices-heading">
      <div className="system-line system-heading">
        <div>
          <h3 id="trusted-devices-heading">{uiText('Device approval & End-to-End Encryption')}</h3>
          <p className="agent-subtitle">
            {uiText('Make this Mac the sole trust root for phones and encrypt browser sessions end-to-end.')}
          </p>
        </div>
        <div className="trusted-devices-header-controls">
          <label className="trusted-enforce-toggle">
            <span>{uiText('Enforce Mac allowlist & Browser E2E')}</span>
            <Toggle
              label={uiText('Enforce Mac allowlist and Browser E2E')}
              checked={enforced}
              disabled={busyToggle}
              onChange={async (next) => {
                setError('');
                setBusyToggle(true);
                try {
                  const updated = await api.setCloudDevicesEnforced(next);
                  setEnforced(updated.enforced);
                  setDevices(updated.devices);
                  setActiveSessions(updated.activeSessions ?? []);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusyToggle(false);
                }
              }}
            />
          </label>
          {(!pairing || pairing.state === 'completed' || pairing.state === 'cancelled' || pairing.state === 'expired') && (
            <ActionButton
              size="sm"
              variant="outline"
              busyLabel={uiText('Creating QR…')}
              onFailure={setError}
              action={async () => {
                setError('');
                setPairing(await api.startCloudPairing());
              }}
            >
              <QrCode size={13} aria-hidden="true" />
              {uiText('Pair phone')}
            </ActionButton>
          )}
        </div>
      </div>

      {error && (
        <p className="e2e-banner danger" role="alert">
          {error}
        </p>
      )}

      {pairing && (pairing.state === 'waiting' || pairing.state === 'pending_confirm') && (
        <div className="card trusted-pair-card">
          {pairing.state === 'waiting' && pairing.uri && (
            <div className="trusted-pair-grid">
              <QrSvg value={pairing.uri} size={136} label={uiText('Pair phone QR code')} />
              <div className="trusted-pair-copy">
                <strong>{uiText('Scan with Rodeo on your iPhone')}</strong>
                <p className="agent-subtitle">
                  {uiText('Open Settings → End-to-end encryption → Pair directly via QR code in the Rodeo iOS app.')}
                </p>
                <div className="trusted-row-actions">
                  <ActionButton
                    size="sm"
                    variant="outline"
                    busyLabel={uiText('Cancelling…')}
                    onFailure={setError}
                    action={async () => {
                      await api.cancelCloudPairing(pairing.sessionId);
                      setPairing(null);
                    }}
                  >
                    {uiText('Cancel')}
                  </ActionButton>
                </div>
              </div>
            </div>
          )}
          {pairing.state === 'pending_confirm' && pairing.claim && (
            <div className="trusted-pair-copy">
              <strong>
                {uiText('Confirm')} {pairing.claim.deviceName}
              </strong>
              <p className="agent-subtitle">
                {uiText('Verify this 6-digit code matches your phone before approving:')}
              </p>
              <div className="e2e-sas-code compact">{pairing.claim.confirmCode}</div>
              <div className="trusted-row-actions">
                <ActionButton
                  size="sm"
                  variant="default"
                  busyLabel={uiText('Approving…')}
                  onFailure={setError}
                  action={async () => {
                    await api.confirmCloudPairing(pairing.sessionId);
                    setPairing(null);
                    await load();
                  }}
                >
                  {uiText('Approve admin phone')}
                </ActionButton>
                <ActionButton
                  size="sm"
                  variant="outline"
                  busyLabel={uiText('Rejecting…')}
                  onFailure={setError}
                  action={async () => {
                    await api.cancelCloudPairing(pairing.sessionId);
                    setPairing(null);
                  }}
                >
                  {uiText('Reject')}
                </ActionButton>
              </div>
            </div>
          )}
        </div>
      )}

      {pendingApprovals.map((req) => (
        <div className="system-line acp-row" key={req.challengeId}>
          <div>
            <span className="trusted-device-title">
              <Globe size={14} aria-hidden="true" />
              <strong>{req.browserName}</strong>
              <span className="trusted-role-pill warn">{uiText('Pending phone approval')}</span>
            </span>
            <p className="agent-subtitle">
              {uiText('Approve with Face ID / Touch ID on a paired phone, or deny here.')}
            </p>
          </div>
          <div className="trusted-row-actions">
            <ActionButton
              size="sm"
              variant="destructive"
              busyLabel={uiText('Denying…')}
              onFailure={setError}
              action={async () => {
                await api.denyCloudApproval(req.challengeId);
                await load();
              }}
            >
              {uiText('Deny')}
            </ActionButton>
          </div>
        </div>
      ))}

      {devices.length === 0 && onceSessions.length === 0 ? (
        <div className="system-line acp-row">
          <div>
            <span className="trusted-device-title">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>{uiText('No locally paired phones or approved browsers yet.')}</span>
            </span>
            <p className="agent-subtitle">
              {uiText('Pair an iPhone above or run')} <code>rodeo pair</code> {uiText('in your terminal.')}
            </p>
          </div>
        </div>
      ) : (
        <>
          {devices.map((device) => (
            <div className="system-line acp-row" key={device.deviceId}>
              <div>
                <span className="trusted-device-title">
                  {device.role === 'admin' ? (
                    <Smartphone size={14} aria-hidden="true" />
                  ) : device.role === 'browser' ? (
                    <Globe size={14} aria-hidden="true" />
                  ) : (
                    <Laptop size={14} aria-hidden="true" />
                  )}
                  <strong>{device.name || device.deviceId}</strong>
                  <span className={'trusted-role-pill ' + (device.expired ? 'danger' : device.role === 'admin' ? 'accent' : 'ok')}>
                    {device.expired
                      ? uiText('Expired')
                      : device.role === 'admin'
                        ? uiText('Admin phone')
                        : device.role === 'browser'
                          ? uiText('Browser · 30d')
                          : uiText('Peer')}
                  </span>
                </span>
                <p className="agent-subtitle">
                  {device.deviceId}
                  {device.expiresAt ? ` · ${uiText('Expires')} ${new Date(device.expiresAt).toLocaleDateString()}` : ''}
                </p>
              </div>
              <div className="trusted-row-actions">
                {confirmRevokeId === device.deviceId ? (
                  <>
                    <ActionButton
                      size="sm"
                      variant="destructive"
                      busyLabel={uiText('Revoking…')}
                      onFailure={setError}
                      action={async () => {
                        await api.revokeCloudDevice(device.deviceId);
                        setConfirmRevokeId(null);
                        await load();
                      }}
                    >
                      {uiText('Confirm revoke')}
                    </ActionButton>
                    <Button size="sm" variant="outline" onClick={() => setConfirmRevokeId(null)}>
                      {uiText('Cancel')}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirmRevokeId(device.deviceId)}>
                    {uiText('Revoke')}
                  </Button>
                )}
              </div>
            </div>
          ))}

          {onceSessions.map((sess) => (
            <div className="system-line acp-row" key={sess.sessionId}>
              <div>
                <span className="trusted-device-title">
                  <Globe size={14} aria-hidden="true" />
                  <strong>{sess.browserName}</strong>
                  <span className="trusted-role-pill ok">{uiText('Browser · Allow once')}</span>
                </span>
                <p className="agent-subtitle">{sess.browserDeviceId}</p>
              </div>
              <div className="trusted-row-actions">
                {confirmRevokeId === sess.sessionId ? (
                  <>
                    <ActionButton
                      size="sm"
                      variant="destructive"
                      busyLabel={uiText('Revoking…')}
                      onFailure={setError}
                      action={async () => {
                        await api.revokeCloudDevice(sess.sessionId);
                        setConfirmRevokeId(null);
                        await load();
                      }}
                    >
                      {uiText('Confirm revoke')}
                    </ActionButton>
                    <Button size="sm" variant="outline" onClick={() => setConfirmRevokeId(null)}>
                      {uiText('Cancel')}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setConfirmRevokeId(sess.sessionId)}>
                    {uiText('End session')}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </>
      )}

      {(devices.length > 0 || enforced) && (
        <div className="trusted-reset-footer">
          {!confirmReset ? (
            <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}>
              {uiText('Reset local device trust…')}
            </Button>
          ) : (
            <div className="trusted-row-actions">
              <span className="agent-subtitle">{uiText('Clear all paired phones, approved browsers, and turn off enforcement?')}</span>
              <ActionButton
                size="sm"
                variant="destructive"
                busyLabel={uiText('Resetting…')}
                onFailure={setError}
                action={async () => {
                  await api.resetCloudDevices();
                  setConfirmReset(false);
                  await load();
                }}
              >
                {uiText('Confirm reset')}
              </ActionButton>
              <Button size="sm" variant="outline" onClick={() => setConfirmReset(false)}>
                {uiText('Cancel')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
