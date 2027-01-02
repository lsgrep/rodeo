import { uiText } from '../workspaceText';
import React, { useState } from 'react';
import { Camera, RefreshCw, Trash2 } from 'lucide-react';
import { api, type FileSource, type WorkspaceFile } from '../api';
import { Picker } from './Controls';
import { Button } from './ui/button';

export function SnapshotControls({ file, source, onChange, onRemoved }: {
  file: WorkspaceFile;
  source: FileSource;
  onChange: (file: WorkspaceFile) => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Could not update this snapshot.'));
    } finally {
      setBusy(false);
    }
  }

  async function load(snapshot?: string) {
    const next = await api.readPreview(source, file.id, snapshot === 'live' ? undefined : snapshot);
    if (next.snapshot !== file.snapshot) setConfirmingDelete(false);
    onChange(next);
  }

  return (
    <div className="snapshot-controls">
      <div className="snapshot-row">
        {file.snapshots.length ? (
          <Picker
            className="compact-select"
            label={uiText('File version')}
            disabled={busy}
            value={file.snapshot || 'live'}
            onChange={value => void perform(() => load(value))}
            options={[
              { value: 'live', label: uiText('Live') },
              ...file.snapshots.map(s => ({
                value: s.id,
                label: `${uiText('Snapshot ·')} ${new Date(s.savedAt).toLocaleString()}`,
              })),
            ]}
          />
        ) : <span>{uiText('Live')}</span>}
        {!file.snapshot && file.version && (
          <>
            <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={uiText('Reload live file')}
              onClick={() => void perform(() => load())}>
              <RefreshCw />
            </Button>
            <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => void perform(async () => load((await api.saveSnapshot(source, file)).id))}>
              <Camera /> {uiText('Save snapshot')}</Button>
          </>
        )}
        {file.snapshot && file.canManage && (
          <>
            {confirmingDelete ? (
              <>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmingDelete(false)}>
                  {uiText('Cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void perform(async () => {
                    await api.deleteSnapshot(source, file);
                    setConfirmingDelete(false);
                    onRemoved();
                  })}
                >
                  {uiText('Delete snapshot')}
                </Button>
              </>
            ) : (
              <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={uiText('Delete snapshot')}
                onClick={() => setConfirmingDelete(true)}>
                <Trash2 />
              </Button>
            )}
          </>
        )}
      </div>
      {confirmingDelete && (
        <p role="status">{uiText('Delete snapshot')}?</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
