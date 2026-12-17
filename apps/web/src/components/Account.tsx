import React, { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Github, LayoutGrid, X } from 'lucide-react';
import type { User } from '@supabase/auth-js';
import { currentUser, identity, signInWithGitHub, type Identity } from '../cloud/supabase';

export function Avatar({ who }: { who: Identity }) {
  if (who.avatar) return <img className="account-avatar" src={who.avatar} alt="" referrerPolicy="no-referrer" />;
  return (
    <span className="account-avatar" aria-hidden="true">
      {who.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function SignInPanel({ next, title, notice }: { next: string; title: React.ReactNode; notice?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function start() {
    setBusy(true);
    setError(undefined);
    try {
      await signInWithGitHub(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach GitHub sign-in.');
      setBusy(false);
    }
  }

  return (
    <div className="signin-panel">
      <span aria-hidden="true" className="rodeo-mark" />
      {title}
      {notice && (
        <p className="signin-error" role="alert">
          {notice}
        </p>
      )}
      <p>
        Pair your Macs, reach them from anywhere and connect them to runners. Local Rodeo stays free and never needs an
        account.
      </p>
      <button type="button" className="account-button primary large" onClick={start} disabled={busy}>
        <Github size={16} aria-hidden="true" />
        {busy ? 'Opening GitHub…' : 'Continue with GitHub'}
      </button>
      {error && (
        <p className="signin-error" role="alert">
          {error}
        </p>
      )}
      <p className="signin-fine">Rodeo reads your GitHub name, avatar and email. It gets no access to your repositories.</p>
    </div>
  );
}

// Header control for the public homepage. The local app renders HomePage without it.
export function AccountButton() {
  const [user, setUser] = useState<User | null>();

  useEffect(() => {
    currentUser().then(setUser, () => setUser(null));
  }, []);

  if (user === undefined) return null;
  if (user) {
    const who = identity(user);
    return (
      <span className="account-actions">
        <a className="account-button" href="/dashboard">
          <LayoutGrid size={15} aria-hidden="true" />
          Dashboard
        </a>
        <a href="/dashboard" aria-label={'Signed in as ' + who.name}>
          <Avatar who={who} />
        </a>
      </span>
    );
  }
  return (
    <Dialog.Root>
      <Dialog.Trigger className="account-button primary">Sign in</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="signin-backdrop" />
        <Dialog.Popup className="signin-dialog">
          <Dialog.Close className="signin-close" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </Dialog.Close>
          <SignInPanel next="/dashboard" title={<Dialog.Title>Sign in to Rodeo</Dialog.Title>} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
