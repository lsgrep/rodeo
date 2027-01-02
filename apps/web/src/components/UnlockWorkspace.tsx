import { useState } from 'react';
import { unlock } from '../localAccess';
import { uiText } from '../workspaceText';
import { DashboardHeader } from './DashboardHeader';
import { WorkspaceAppearance } from './WorkspaceLanguage';
import { Button } from './ui/button';
import { Input } from './ui/input';

export function UnlockWorkspace({ onUnlock }: { onUnlock: () => void }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="home-shell dashboard-shell">
      <div className="home-backdrop" aria-hidden="true" />
      <DashboardHeader home="/">
        <WorkspaceAppearance />
      </DashboardHeader>
      <main className="workspace-unlock">
        <form onSubmit={async e => {
          e.preventDefault();
          const token = String(new FormData(e.currentTarget).get('token')).trim();
          try { await unlock(token); onUnlock(); }
          catch { setFailed(true); }
        }}>
          <h1>{uiText('Unlock Rodeo')}</h1>
          <p>{uiText('Paste the token from')} <code>~/.rodeo-core/auth.token</code> {uiText('on this Mac. If you use RODEO_DATA_DIR, look there instead.')}</p>
          <Input name="token" aria-label={uiText('Local token')} type="password" autoComplete="off" required autoFocus />
          {failed && <p role="alert">{uiText('Check the token and make sure the local server is running.')}</p>}
          <Button type="submit">{uiText('Unlock this tab')}</Button>
        </form>
      </main>
    </div>
  );
}
