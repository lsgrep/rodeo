import { Square } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { RunWord } from './Icons';
import { usePastedAttachments } from './LaunchImages';
import { UpgradeMentions } from './UpgradeMentions';
import { useLaunchMentions } from './useLaunchMentions';
import { ActionButton, Button } from './ui/button';

export function RunComposer({ targetId, projectId, onCancel, notify }: {
  targetId: string;
  projectId: string;
  onCancel?: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const mentions = useLaunchMentions(text, projectId);
  const images = usePastedAttachments(sending, notify);
  const canSend = !!targetId && !sending && !mentions.unresolved && (mentions.hasRequest || images.attached);

  async function send() {
    if (!canSend) return;
    setSending(true);
    try {
      const message = text.trim();
      const attachments = await images.encode();
      const texts = images.texts();
      const refs = mentions.selected.length
        ? mentions.selected.map(({ kind, id, token }) => ({ kind, id, token }))
        : undefined;
      await api.sendSoloMessage(targetId, message, attachments, texts, refs);
      setText('');
      images.clear();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not send the follow-up.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="studio-composer">
      {images.previews}
      <UpgradeMentions
        inputId="run-follow-up"
        choices={mentions.choices}
        selected={mentions.selected}
        value={text}
        disabled={sending}
        placeholder={images.attached ? 'Add instructions for the attachments…' : 'Follow up, @ to mention, paste an image or text…'}
        onChange={setText}
        onPreview={() => void send()}
        composer={{ onPaste: images.onPaste, message: mentions.message, label: 'Follow up', chat: true }}
      />
      {mentions.unresolved && !mentions.message && (
        <p className="section-hint" role="alert">Remove the incomplete reference and select it again with @.</p>
      )}
      <div className="studio-composer-actions">
        {onCancel && (
          <ActionButton
            variant="ghost"
            size="sm"
            className="studio-cancel"
            title="Cancel run"
            aria-label="Cancel run"
            busyLabel="Cancelling…"
            action={onCancel}
            onFailure={notify}
          >
            <Square fill="currentColor" aria-hidden="true" />
          </ActionButton>
        )}
        <Button
          size="sm"
          className="studio-send"
          title="Run (Enter)"
          aria-label="Run"
          disabled={!canSend}
          busyLabel={sending && 'Running…'}
          onClick={() => void send()}
        >
          <RunWord />
        </Button>
      </div>
    </div>
  );
}
