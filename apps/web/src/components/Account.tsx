import { homeCopy, homePath, languages } from '../homeLanguages';
import { useHomeText } from '../homeLocales/context';
import React, { useEffect, useState } from 'react';
import { Button } from './ui/button';
import { Github, LayoutGrid } from 'lucide-react';
import type { User } from '@supabase/auth-js';
import { currentUser, identity, signIn, type Identity, type SignInProvider } from '../cloud/supabase';
import { sitePaths } from '../siteLinks';

export function Avatar({ who }: { who: Identity }) {
  const [failed, setFailed] = useState<string>();
  if (who.avatar && who.avatar !== failed) {
    return <img className="account-avatar" src={who.avatar} alt="" referrerPolicy="no-referrer" onError={() => setFailed(who.avatar)} />;
  }
  const initials = who.name.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
  return (
    <span className="account-avatar" aria-hidden="true">
      {initials}
    </span>
  );
}

export function SignInPanel({ next, title, notice, description }: { description?: string; next: string; title: React.ReactNode; notice?: string }) {
  const t = useHomeText();
  const prefix = homePath(languages.find(code => homeCopy[code] === t) ?? 'en').slice(0, -1);
  const [busy, setBusy] = useState<SignInProvider>();
  const [error, setError] = useState<string>();

  // Back from the provider can restore this page with both buttons still disabled.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(undefined);
    };
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  async function start(provider: SignInProvider) {
    if (busy) return;
    setBusy(provider);
    setError(undefined);
    try {
      await signIn(provider, next);
    } catch (e) {
      setError(e instanceof Error ? e.message : t.signError);
      setBusy(undefined);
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
      <p>{description || t.signIntro}</p>
      <div className="signin-providers">
        <Button variant="outline" type="button" className="account-button" onClick={() => start('google')} disabled={!!busy}>
          <img src="/google-g.png" alt="" width="20" height="20" />
          {busy === 'google' ? t.openingGoogle : t.signGoogle}
        </Button>
        <Button variant="outline" type="button" className="account-button" onClick={() => start('github')} disabled={!!busy}>
          <Github size={20} aria-hidden="true" />
          {busy === 'github' ? t.openingGithub : t.signGithub}
        </Button>
      </div>
      {error && (
        <p className="signin-error" role="alert">
          {error}
        </p>
      )}
      <p className="signin-fine">{t.signPrivacy}</p>
      <nav className="signin-links" aria-label={t.policies}>
        <a href={prefix + sitePaths.terms}>{t.termsTitle}</a>
        <a href={prefix + sitePaths.privacy}>{t.policyTitle}</a>
      </nav>
    </div>
  );
}

// Header control for the public homepage. The local app renders HomePage without it.
export function AccountButton() {
  const t = useHomeText();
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
          {t.dashboard}
        </a>
        <a href="/dashboard" aria-label={t.signedAs.replace('{name}', () => who.name)}>
          <Avatar who={who} />
        </a>
      </span>
    );
  }
  return (
    <a className="account-button primary" href="/login">{t.signIn}</a>
  );
}
