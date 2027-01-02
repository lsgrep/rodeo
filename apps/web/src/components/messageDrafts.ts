import { useSyncExternalStore } from 'react';
import type { WorkItem } from '@rodeo/protocol';

export type DraftKey = 'inbox' | `solo:${string}`;
type Draft = {
  text: string;
  pastedTexts: string[];
  files: File[];
  issue?: WorkItem;
  sending: boolean;
};
type DraftEdit = Partial<Omit<Draft, 'sending'>>;
const empty: Draft = { text: '', pastedTexts: [], files: [], sending: false };

// One per workspace. Keep edits and pending sends alive across composer unmounts
// without re-rendering the runs list on every keystroke.
export class MessageDrafts {
  private drafts = new Map<DraftKey, Draft>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(key: DraftKey) {
    return this.drafts.get(key) ?? empty;
  }

  private set(key: DraftKey, draft: Draft) {
    if (draft.text || draft.pastedTexts.length || draft.files.length || draft.sending) this.drafts.set(key, draft);
    else this.drafts.delete(key);
    for (const listener of this.listeners) listener();
  }

  edit(key: DraftKey, changes: DraftEdit) {
    this.set(key, { ...this.get(key), ...changes });
  }

  appendCommand(id: string, command: string) {
    const key = `solo:${id}` as const;
    const { text, sending } = this.get(key);
    if (sending) return false;
    this.edit(key, { text: text + (text && !text.endsWith('\n') ? '\n' : '') + command });
    return true;
  }

  async submit<T extends { ok: boolean }>(key: DraftKey, send: () => Promise<T>) {
    const draft = this.get(key);
    if (draft.sending) return;
    const pending = { ...draft, sending: true };
    this.set(key, pending);
    try {
      const result = await send();
      if (!result.ok) throw new Error('The message was not accepted.');
      // A work item can populate a new Inbox draft while the launch is pending.
      if (this.get(key) === pending) this.set(key, empty);
      return result;
    } finally {
      const current = this.get(key);
      if (current.sending) this.set(key, { ...current, sending: false });
    }
  }
}

export function useMessageDraft(drafts: MessageDrafts, key: DraftKey) {
  const read = () => drafts.get(key);
  const draft = useSyncExternalStore(drafts.subscribe, read, read);
  return {
    ...draft,
    edit: (changes: DraftEdit) => drafts.edit(key, changes),
    submit: <T extends { ok: boolean }>(send: () => Promise<T>) => drafts.submit(key, send),
  };
}
