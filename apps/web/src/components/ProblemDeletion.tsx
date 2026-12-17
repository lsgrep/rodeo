import { useState } from 'react';
import type { WorkSummary, TrashedProblem } from '@rodeo/protocol';
import { api } from '../api';
import { DeleteItem } from './DeleteItem';
import { ActionButton } from './ui/button';
import { RotateCcw } from 'lucide-react';

type Refresh = () => Promise<void>;
export function DeleteProblem({
  item,
  refresh,
  back,
  disabled,
}: {
  item: WorkSummary;
  refresh: Refresh;
  back?: () => void;
  disabled?: boolean;
}) {
  return (
    <DeleteItem
      compact
      kind={item.actionOrigin ? 'action' : item.investigation ? 'investigation' : 'work plan'}
      title={item.title}
      disabled={disabled || item.investigation === 'Investigating'}
      description={
        item.actionOrigin
          ? 'Move this action and its decisions to Trash? The source finding and any work plans will stay available.'
          : item.investigation
            ? 'Move this investigation and its history to Trash? Linked plans stay visible. Restore the investigation to start new work from those plans.'
            : 'Move this plan and its reviews to Trash? Runs, repository files and the original investigation stay intact.'
      }
      remove={async () => {
        await api.deleteProblem(item);
        back?.();
        await refresh();
      }}
    />
  );
}

export function RestoreProblem({
  item,
  projectName,
  refresh,
}: {
  item: TrashedProblem;
  projectName: string;
  refresh: Refresh;
}) {
  const [error, setError] = useState('');
  return (
    <div className="problem-line problem-trash-item">
      <div>
        <strong>{item.title}</strong>
        <p>
          {projectName} · {item.collection === 'investigations' ? 'Investigation' : 'Work plan'} · Deleted{' '}
          {new Date(item.deletedAt).toLocaleString()}
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <ActionButton
        variant="outline"
        size="sm"
        busyLabel="Restoring…"
        onFailure={setError}
        action={async () => {
          setError('');
          await api.restoreProblem(item);
          await refresh();
        }}
      >
        <RotateCcw /> Restore
      </ActionButton>
    </div>
  );
}
