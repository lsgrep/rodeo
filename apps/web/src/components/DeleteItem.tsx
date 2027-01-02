import { uiText } from '../workspaceText';
import { useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Button } from './ui/button';
import { RodeoIcon } from './Icons';

interface DeleteProps {
  kind: 'pipeline' | 'project' | 'action' | 'goal' | 'parts' | 'routine' | 'investigation' | 'work plan';
  title: string;
  description: string;
  remove: () => Promise<void>;
  disabled?: boolean;
  compact?: boolean;
  // Says what is deleted, in the reader’s language.
  text?: string;
}

export function DeleteItem(props: DeleteProps) {
  // Confirm the revision and impact that were shown when the dialog opened.
  const [pending, setPending] = useState<DeleteProps>();
  const { title, kind, description, remove } = pending ?? props;
  const label = props.text ?? 'Delete ' + kind;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <AlertDialog.Root
      open={!!pending}
      onOpenChange={(next) => {
        if (busy) return;
        setPending(next ? props : undefined);
        if (next) setError('');
      }}
    >
      <AlertDialog.Trigger
        disabled={props.disabled}
        aria-label={label + ' “' + title + '”'}
        title={label}
        render={
          <Button
            variant={props.compact ? 'ghost' : 'destructive'}
            size={props.compact ? 'icon' : 'sm'}
            className="delete-trigger"
          />
        }
      >
        <RodeoIcon name="trash" size={14} /> {!props.compact && (props.text ?? uiText('Delete'))}
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="modal-backdrop" />
        <AlertDialog.Popup className="modal delete-dialog">
          <AlertDialog.Title>{label}?</AlertDialog.Title>
          <AlertDialog.Description>
            “{title}”<br />
            {description}
          </AlertDialog.Description>
          {error && <p role="alert">{error}</p>}
          <div className="editor-actions">
            <AlertDialog.Close render={<Button variant="outline" disabled={busy} />}>
              {uiText('Cancel')}</AlertDialog.Close>
            <Button
              variant="destructive"
              busyLabel={busy && 'Deleting…'}
              onClick={async () => {
                setBusy(true);
                try {
                  await remove();
                  setPending(undefined);
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not delete this ' + kind + '.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {label}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
