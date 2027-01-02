import React from 'react';
import type { LibraryPreview } from '@rodeo/protocol';
import { uiText } from '../workspaceText';

export function LibraryFilePreview({ current }: { current: LibraryPreview }) {
  return (
    <>
      <strong>
        {current.destination === 'CLAUDE.md' || current.destination.startsWith('.claude/')
          ? 'Claude Code'
          : 'Codex'}{' '}
        · {current.checkout} / {current.destination}
      </strong>
      {current.destination.startsWith('.agents/') && (
        <p>{uiText('Other agents that read .agents/skills can also discover this copy.')}</p>
      )}
      <p>
        {uiText(
          current.undo
            ? 'Remove the reviewed content below. Other edits stay in place.'
            : current.destination.endsWith('.md') && !current.destination.includes('/')
              ? 'Review the exact addition. After verification, Rodeo keeps the managed block for undo and discards its copy of the surrounding instructions.'
              : 'Review the content below, including scripts. Rodeo keeps a private recovery copy and runs no installation commands.'
        )}
      </p>
      <div className="library-files">
        {current.files.map((file) => (
          <details key={file.name} open={current.files.length === 1 || file.name === 'SKILL.md'}>
            <summary>
              {current.undo ? '− ' : '+ '}
              {file.name}
              {file.executable ? ' · ' + uiText('executable') : ''}
            </summary>
            <pre dir="ltr">{file.text}</pre>
          </details>
        ))}
      </div>
    </>
  );
}
