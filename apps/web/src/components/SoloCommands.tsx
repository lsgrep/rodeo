import { useEffect, useState, type ReactNode } from 'react';
import { CornerDownLeft } from 'lucide-react';
import { api } from '../api';
import { uiText } from '../workspaceText';
import { type MessageDrafts, useMessageDraft } from './messageDrafts';

export function SoloCommands({ id, drafts, onInsert }: {
  id: string;
  drafts: MessageDrafts;
  onInsert: () => void;
}) {
  const [commands, setCommands] = useState<string[]>([]);
  const draft = useMessageDraft(drafts, `solo:${id}`);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      api.sessionCommands(id, controller.signal).then(items => {
        if (!controller.signal.aborted && Array.isArray(items)) setCommands(items);
      }).catch(() => {}); // Older hosts have no suggestions.
    };
    refresh();
    const timer = window.setInterval(refresh, 3600_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [id]);

  if (!commands.length) return null;
  const row = (command: string) => (
    <button key={command} type="button" disabled={draft.sending} onClick={() => {
      if (drafts.appendCommand(id, command)) onInsert();
    }}>
      {command}<CornerDownLeft size={13} aria-hidden="true" />
    </button>
  );
  return (
    <section className="solo-commands">
      <h3>{uiText('Frequently used')}</h3>
      {commands.slice(0, 4).map(row)}
      {commands.length > 4 && (
        <details>
          <summary>{uiText('More commands')} · {commands.length - 4}</summary>
          {commands.slice(4).map(row)}
        </details>
      )}
    </section>
  );
}

export function RunActions({ solo, children }: { solo: boolean; children: ReactNode }) {
  if (!solo) return <>{children}</>;
  return (
    <details className="solo-actions">
      <summary onMouseDown={event => {
        // Preserve a transcript selection for Save to Memory.
        if (window.getSelection()?.isCollapsed === false) event.preventDefault();
      }}>{uiText('Actions')}</summary>
      <div>{children}</div>
    </details>
  );
}
