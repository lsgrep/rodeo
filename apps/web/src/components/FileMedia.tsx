import { uiText } from '../workspaceText';
import React, { useState } from 'react';
import type { FileSource, WorkspaceFile } from '../api';
import { useMediaUrl } from '../localAccess';
import { FilePreviewError } from './FilePreviewError';

export function FileMedia({ source, file, retry }: {
  source: FileSource;
  file: WorkspaceFile;
  retry: () => void;
}) {
  const { url, failed } = useMediaUrl(`${source}/${encodeURIComponent(file.id)}/media`, file.mediaType);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const video = file.mediaType?.startsWith('video/');
  const kind = video ? 'video' : 'image';
  const name = file.path.split('/').at(-1);
  if (failed || decodeFailed) {
    const error = new Error(`Could not load this ${kind}. The file may have changed or your browser may not support its format.`);
    return <FilePreviewError error={error} retry={retry} />;
  }
  if (!url) return <p className="file-notice" role="status">{uiText('Loading')} {kind}…</p>;
  return (
    <div className="file-media">
      {video ? (
        <video src={url} aria-label={name} controls playsInline preload="metadata" onError={() => setDecodeFailed(true)} />
      ) : (
        <img src={url} alt={name} onError={() => setDecodeFailed(true)} />
      )}
    </div>
  );
}
