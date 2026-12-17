import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { readCallback } from '../src/cloud/callback';
import { auth, takeNext } from '../src/cloud/supabase';
import { SignInPanel } from '../src/components/Account';

function AuthCallback() {
  const [error, setError] = useState<string>();

  useEffect(() => {
    const result = readCallback(window.location.search, window.location.hash);
    // The code is single-use, but keep it out of history and screenshots.
    window.history.replaceState(null, '', window.location.pathname);
    if (result.kind === 'error') return setError(result.message);
    if (result.kind === 'none') return window.location.replace('/dashboard');
    auth()
      .exchangeCodeForSession(result.code)
      .then(({ error }) => (error ? setError(error.message) : window.location.replace(takeNext())));
  }, []);

  return (
    <main className="callback-main">
      {error ? (
        <div className="dashboard-card callback-card">
          <SignInPanel next="/dashboard" title={<h1>GitHub sign-in didn’t finish</h1>} notice={error} />
        </div>
      ) : (
        <div className="callback-progress" role="status">
          <span className="callback-spinner" aria-hidden="true" />
          <strong>Signing you in…</strong>
          <span>You’ll land on your dashboard in a moment.</span>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<AuthCallback />);
