import { uiText } from '../workspaceText';
import React, { useEffect } from 'react';
import { MissingApiRoute, wsHub } from '../api';
import { Button } from './ui/button';

export function FilePreviewError({ error, retry }: { error: Error; retry: () => void }) {
  const outdated = error instanceof MissingApiRoute;
  useEffect(() => {
    if (!outdated) return;
    wsHub.addEventListener('open', retry);
    return () => wsHub.removeEventListener('open', retry);
  }, [outdated, retry]);

  return (
    <div className="file-notice file-error" role="alert">
      {outdated ? (
        <>
          <strong>{uiText('File previews need a newer session host')}</strong>
          <p>{uiText('Once runs and terminals finish, restart Rodeo on the computer hosting this session. This preview will retry when it reconnects.')}</p>
        </>
      ) : <p>{error.message || uiText('Could not open this file.')}</p>}
      <Button variant="outline" size="sm" onClick={retry}>{uiText('Retry preview')}</Button>
    </div>
  );
}
