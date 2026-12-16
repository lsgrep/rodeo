import { Square } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import { RunWord } from './Icons';
import { usePastedAttachments } from './LaunchImages';
import { ActionButton, Button } from './ui/button';

export function RunComposer({ targetId, swarm, onCancel, notify }: {
  targetId: string;
  swarm: boolean;
  onCancel?: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    el.style.overflowY = el.scrollHeight > el.clientHeight ? 'auto' : 'hidden';
  }, [text]);
  const images = usePastedAttachments(sending, notify);
  const canSend = !!targetId && !sending && (!!text.trim() || images.attached);

  async function send() {
    if (!canSend) return;
    setSending(true);
    try {
      const message = text.trim();
      const attachments = await images.encode();
      const texts = images.texts();
      if (swarm) await api.sendSwarmMessage(targetId, '@swarm', message, attachments, texts);
      else await api.sendSoloMessage(targetId, message, attachments, texts);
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
      <textarea
        ref={box}
        rows={1}
        className="studio-composer-input"
        value={text}
        readOnly={sending}
        onChange={event => setText(event.target.value)}
        onPaste={images.onPaste}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        aria-label="Follow up"
        placeholder={images.attached ? 'Add instructions for the attachments…' : 'Follow up, paste an image or paste text…'}
      />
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
