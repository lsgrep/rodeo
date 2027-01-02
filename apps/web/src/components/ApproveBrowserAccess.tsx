import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, RefreshCw, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import {
  checkBrowserApprovalStatus,
  clearPinnedMacKey,
  fetchMacE2eInfo,
  openBrowserE2eSession,
  requestBrowserApprovalChallenge,
  type BrowserApprovalChallenge,
  type MacE2eInfo,
} from '../e2e/browserE2eClient';
import { uiText } from '../workspaceText';
import { Orbit } from './ActivityMotion';
import { DashboardHeader } from './DashboardHeader';
import { QrSvg } from './QrSvg';
import { Button } from './ui/button';
import { WorkspaceAppearance } from './WorkspaceLanguage';

type Phase =
  | { kind: 'requesting' }
  | { kind: 'no_admin'; info: MacE2eInfo }
  | { kind: 'key_changed'; info: MacE2eInfo; confirmingReset: boolean }
  | { kind: 'waiting'; info: MacE2eInfo; challenge: BrowserApprovalChallenge }
  | { kind: 'denied'; info: MacE2eInfo }
  | { kind: 'expired'; info: MacE2eInfo }
  | { kind: 'error'; message: string };

export function ApproveBrowserAccess({
  initialInfo,
  initialKeyChanged = false,
  revoked = false,
  onApproved,
}: {
  initialInfo?: MacE2eInfo;
  initialKeyChanged?: boolean;
  revoked?: boolean;
  onApproved: () => void;
}) {
  const [phase, setPhase] = useState<Phase>(() =>
    initialInfo && initialKeyChanged
      ? { kind: 'key_changed', info: initialInfo, confirmingReset: false }
      : initialInfo && !initialInfo.hasAdminDevice
        ? { kind: 'no_admin', info: initialInfo }
        : { kind: 'requesting' },
  );

  const beginChallenge = useCallback(
    async (suppliedInfo?: MacE2eInfo) => {
      setPhase({ kind: 'requesting' });
      try {
        const info = suppliedInfo ?? (await fetchMacE2eInfo());
        if (!info || !info.enforced) {
          onApproved();
          return;
        }
        if (!info.hasAdminDevice) {
          setPhase({ kind: 'no_admin', info });
          return;
        }
        const silent = await openBrowserE2eSession(info);
        if (silent.ok) {
          onApproved();
          return;
        }
        if (silent.code === 'MAC_KEY_CHANGED') {
          setPhase({ kind: 'key_changed', info, confirmingReset: false });
          return;
        }
        // Fetch fresh info nonce for the challenge signature.
        const freshInfo = await fetchMacE2eInfo();
        if (!freshInfo || !freshInfo.enforced) {
          onApproved();
          return;
        }
        const challenge = await requestBrowserApprovalChallenge(freshInfo);
        setPhase({ kind: 'waiting', info: freshInfo, challenge });
      } catch (err) {
        setPhase({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    },
    [onApproved],
  );

  useEffect(() => {
    if (initialInfo && (initialKeyChanged || !initialInfo.hasAdminDevice)) return;
    void beginChallenge();
  }, [beginChallenge, initialInfo, initialKeyChanged]);

  useEffect(() => {
    if (phase.kind !== 'waiting') return;
    let active = true;
    const { challenge, info } = phase;
    const poll = async () => {
      try {
        const status = await checkBrowserApprovalStatus(challenge.challengeId);
        if (!active) return;
        if (status.state === 'approved') {
          const freshInfo = (await fetchMacE2eInfo()) ?? info;
          const redeemed = await openBrowserE2eSession(freshInfo, challenge.challengeId);
          if (!active) return;
          if (redeemed.ok) {
            onApproved();
            return;
          }
          setPhase({ kind: 'error', message: redeemed.error });
          return;
        }
        if (status.state === 'denied') {
          setPhase({ kind: 'denied', info });
          return;
        }
        if (status.state === 'expired' || Date.now() >= Date.parse(status.expiresAt)) {
          setPhase({ kind: 'expired', info });
        }
      } catch {
        // Keep polling across transient network hiccups until expiry.
        if (active && Date.now() >= Date.parse(challenge.expiresAt)) {
          setPhase({ kind: 'expired', info });
        }
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [phase, onApproved]);

  const macLabel =
    'info' in phase ? phase.info.macName : initialInfo?.macName ?? uiText('your Mac');
  const shortFingerprint =
    'info' in phase
      ? phase.info.macKeyFingerprint.slice(0, 12)
      : initialInfo?.macKeyFingerprint.slice(0, 12);

  return (
    <div className="home-shell dashboard-shell">
      <div className="home-backdrop" aria-hidden="true" />
      <DashboardHeader home="https://rdo.run/dashboard">
        <WorkspaceAppearance />
      </DashboardHeader>
      <main className="workspace-unlock e2e-approval-main">
        <section className="e2e-approval-card" aria-labelledby="e2e-approve-heading">
          <div className="e2e-approval-header">
            <span className="e2e-badge">
              <ShieldCheck size={13} aria-hidden="true" />
              {uiText('End-to-end encrypted')}
            </span>
            {shortFingerprint && (
              <span className="e2e-fp-pill" title={uiText('Pinned Mac Ed25519 key fingerprint')}>
                <KeyRound size={12} aria-hidden="true" />
                {shortFingerprint}
              </span>
            )}
          </div>

          <h1 id="e2e-approve-heading">
            {uiText('Approve browser access to')} {macLabel}
          </h1>

          {revoked && phase.kind === 'waiting' && (
            <p className="e2e-banner warn" role="alert">
              {uiText('Previous browser access expired or was revoked. Approve again on your paired phone to continue.')}
            </p>
          )}

          {phase.kind === 'requesting' && (
            <div className="e2e-status-row" role="status">
              <Orbit />
              <span>{uiText('Establishing end-to-end encrypted challenge with your Mac…')}</span>
            </div>
          )}

          {phase.kind === 'no_admin' && (
            <div className="e2e-state-box">
              <p>
                {uiText('Local device approval is enforced on')} <strong>{phase.info.macName}</strong>,{' '}
                {uiText('but no trusted phone has been paired yet.')}
              </p>
              <p className="e2e-muted">
                {uiText('Run')} <code>rodeo pair</code> {uiText('on your Mac and scan the QR code in the Rodeo iOS app, or run')}{' '}
                <code>rodeo devices enforce off</code> {uiText('on the Mac.')}
              </p>
              <div className="e2e-actions">
                <Button variant="default" onClick={() => void beginChallenge()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {uiText('Check again')}
                </Button>
              </div>
            </div>
          )}

          {phase.kind === 'key_changed' && (
            <div className="e2e-state-box" role="alert">
              <p className="e2e-banner danger">
                <ShieldAlert size={15} aria-hidden="true" />
                <span>
                  {uiText('The device key presented for')} <strong>{phase.info.macName}</strong>{' '}
                  {uiText('does not match the key previously pinned by this browser.')}
                </span>
              </p>
              <p className="e2e-muted">
                {uiText('Only reset the pinned key if you rotated keys or reinstalled Rodeo on that Mac. You will re-verify via your paired phone.')}
              </p>
              <div className="e2e-actions">
                {!phase.confirmingReset ? (
                  <Button
                    variant="destructive"
                    onClick={() => setPhase({ ...phase, confirmingReset: true })}
                  >
                    {uiText('Reset pinned key & re-verify')}
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="destructive"
                      onClick={async () => {
                        await clearPinnedMacKey(phase.info.macId);
                        void beginChallenge();
                      }}
                    >
                      {uiText('Confirm reset')}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setPhase({ ...phase, confirmingReset: false })}
                    >
                      {uiText('Cancel')}
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {phase.kind === 'waiting' && (
            <div className="e2e-challenge-grid">
              <div className="e2e-qr-frame">
                <QrSvg
                  value={phase.challenge.qrUri}
                  size={164}
                  label={uiText('Browser approval verification QR code')}
                />
              </div>
              <div className="e2e-challenge-details">
                <p className="e2e-instruction">
                  <Smartphone size={14} aria-hidden="true" />
                  <span>
                    {uiText('Open Rodeo on your paired iPhone (Inbox or Device Settings), match or scan this code, and unlock with Face ID / Touch ID:')}
                  </span>
                </p>
                <div className="e2e-sas-code" aria-label={uiText('6-digit verification code')}>
                  {phase.challenge.confirmCode.slice(0, 3)} {phase.challenge.confirmCode.slice(3)}
                </div>
                <div className="e2e-status-row" role="status">
                  <Orbit />
                  <span>{uiText('Waiting for biometric approval on your paired device…')}</span>
                </div>
                <p className="e2e-trust-footnote">
                  {uiText('Workspace API calls and terminal streams are encrypted end-to-end to your Mac. This browser still runs web code served by rdo.run.')}
                </p>
              </div>
            </div>
          )}

          {phase.kind === 'denied' && (
            <div className="e2e-state-box" role="alert">
              <p className="e2e-banner danger">
                {uiText('Browser access request was denied.')}
              </p>
              <div className="e2e-actions">
                <Button variant="default" onClick={() => void beginChallenge()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {uiText('Request approval again')}
                </Button>
              </div>
            </div>
          )}

          {phase.kind === 'expired' && (
            <div className="e2e-state-box">
              <p className="e2e-muted">
                {uiText('This verification challenge expired before it was approved.')}
              </p>
              <div className="e2e-actions">
                <Button variant="default" onClick={() => void beginChallenge()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {uiText('New verification code')}
                </Button>
              </div>
            </div>
          )}

          {phase.kind === 'error' && (
            <div className="e2e-state-box" role="alert">
              <p className="e2e-banner danger">{phase.message}</p>
              <div className="e2e-actions">
                <Button variant="default" onClick={() => void beginChallenge()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {uiText('Retry')}
                </Button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
