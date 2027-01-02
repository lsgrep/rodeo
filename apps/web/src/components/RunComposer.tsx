import { Dictation } from './Dictation';
import { uiText } from '../workspaceText';
import { useState } from 'react';
import { ListOrdered, Square, X } from 'lucide-react';
import { RunContext } from './RunContext';
import { initialAgents, isAcp, type AgentOptions, type LiveRunProgress, type SoloSession } from '@rodeo/protocol';
import { api } from '../api';
import { RunWord } from './Icons';
import { messageAttachments } from './LaunchImages';
import { LaunchModelMenu } from './LaunchOptions';
import { type MessageDrafts, useMessageDraft } from './messageDrafts';
import { UpgradeMentions } from './UpgradeMentions';
import { useLaunchMentions } from './useLaunchMentions';
import { shortcutKey } from './WorkspaceSearch';
import { ActionButton, Button } from './ui/button';

export function RunComposer({ drafts, targetId, solo, live, models, onSettingsSaved, projectId, changingAutonomy, onCancel, notify }: {
  drafts: MessageDrafts;
  targetId: string;
  solo?: SoloSession;
  live?: LiveRunProgress;
  models?: string[];
  onSettingsSaved?: (settings: AgentOptions) => void;
  projectId: string;
  changingAutonomy?: boolean;
  onCancel?: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const draft = useMessageDraft(drafts, `solo:${targetId}`);
  const [dictating, setDictating] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const { text, sending } = draft;
  const mentions = useLaunchMentions(text, projectId);
  const attachments = messageAttachments(draft, notify);
  const queue = solo?.queuedMessages ?? [];
  const interrupted = queue[0]?.interrupted;
  const running = solo?.status === 'running';
  const waiting = solo?.status === 'awaiting_approval';
  // Session detail from a queue-capable host always includes an array, even
  // when empty. A listener restart can leave an older host serving this tab.
  const queueUnavailable = (running || waiting) && !Array.isArray(solo?.queuedMessages);
  const queueing = !queueUnavailable && (running || waiting || queue.length > 0);
  const setup = solo?.worktreeSetup?.status;
  const blocked = setup && setup !== 'ready' && !(running && setup === 'running');
  const canSend = !dictating && !!solo && !changingAutonomy && !savingSettings && !queueUnavailable && !blocked && !sending && !mentions.unresolved &&
    (mentions.hasRequest || attachments.attached);
  const action = queueing ? uiText('Queue') : uiText('Run');

  async function changeSettings(settings: AgentOptions) {
    setSavingSettings(true);
    try {
      await api.setSoloSettings(targetId, settings);
      onSettingsSaved?.(settings);
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setSavingSettings(false);
    }
  }

  async function send() {
    if (!canSend) return;
    try {
      const refs = mentions.selected.length
        ? mentions.selected.map(({ kind, id, token }) => ({ kind, id, token }))
        : undefined;
      const result = await draft.submit(async () =>
        api.sendSoloMessage(targetId, text.trim(), await attachments.encode(), attachments.texts(), refs)
      );
      if (result?.queued) notify(uiText('Message queued'));
    } catch (error) {
      notify(error instanceof Error ? error.message : uiText('Could not send the follow-up.'));
    }
  }

  const pending = queue.length > 0 && (
    <section className="solo-queue" aria-label={uiText('Queued messages')}>
      <div role="status">
        <ListOrdered size={14} aria-hidden="true" />
        {queue.length} {uiText('queued')}{waiting ? (' ' + uiText('· Waiting for approval')) : !running && (' ' + uiText('· Paused'))}
        {!running && !waiting && !blocked && (
          <ActionButton variant="outline" size="sm" busyLabel="Resuming…" onFailure={notify}
            action={async () => { await api.updateSoloQueue(targetId, queue[0].id, interrupted ? 'retry' : 'resume'); }}>
            {interrupted ? uiText('Retry & resume') : uiText('Resume queue')}
          </ActionButton>
        )}
      </div>
      {interrupted && (
        <p role="alert">{uiText('The host stopped during the first message. The agent may still be working. Check the session and files before retrying, or remove that message to skip it.')}</p>
      )}
      <ol>
        {queue.map((message, index) => (
          <li key={message.id}>
            <span>{index + 1}</span>
            <span title={message.text}>{message.text}</span>
            <ActionButton variant="ghost" size="icon-sm" title={uiText('Remove from queue')}
              aria-label={uiText('Remove queued message %@').replace('%@', String(index + 1))} busyLabel={uiText('Removing…')} onFailure={notify}
              action={async () => { await api.updateSoloQueue(targetId, message.id, 'remove'); }}>
              <X aria-hidden="true" />
            </ActionButton>
          </li>
        ))}
      </ol>
    </section>
  );
  if (blocked) return pending && <div className="studio-composer">{pending}</div>;
  return (
    <div className="studio-composer">
      {solo?.provider === 'agy' && !running && !waiting && (solo.telemetry?.contextTokens ?? 0) >= 20_000 &&
        Date.now() - Date.parse(solo.updatedAt) >= 2 * 60 * 60_000 && (
          <p className="section-hint" role="status">
            {uiText('After two hours idle, Antigravity may need to process all')} {solo.telemetry?.contextTokens?.toLocaleString()} {uiText('tokens again. Start a new run with a short summary to save quota if you no longer need this history.')}</p>
        )}
      {pending}
      {queueUnavailable && (
        <p className="section-hint" role="status">
          {uiText('This session host needs an update to queue messages. You can send your draft when the session is idle.')}</p>
      )}
      {attachments.previews}
      <UpgradeMentions
        inputId="run-follow-up"
        choices={mentions.choices}
        selected={mentions.selected}
        value={text}
        disabled={sending}
        placeholder={attachments.attached ? uiText('Add instructions for the attachments…') :
          (queueing ? uiText('Queue a follow-up, @ to mention, paste or drop files…') : uiText('Follow up, @ to mention, paste or drop files…')) +
          ` (/ · ${shortcutKey('I')})`}
        onChange={text => draft.edit({ text })}
        onPreview={() => void send()}
        composer={{ onPaste: attachments.onPaste, message: mentions.message, label: uiText('Follow up'), chat: true }}
      />
      {mentions.unresolved && !mentions.message && (
        <p className="section-hint" role="alert">{uiText('Remove the incomplete reference and select it again with @.')}</p>
      )}
      <div className="studio-composer-actions">
        {solo && <RunContext session={solo} live={live} />}
        {onCancel && (
          <ActionButton
            variant="ghost"
            size="sm"
            className="studio-cancel"
            title={uiText('Cancel run')}
            aria-label={uiText('Cancel run')}
            busyLabel="Cancelling…"
            action={onCancel}
            onFailure={notify}
          >
            <Square fill="currentColor" aria-hidden="true" />
          </ActionButton>
        )}
        {solo?.settings && !isAcp(solo.provider) && (
          <LaunchModelMenu
            provider={solo.provider}
            defaults={initialAgents[solo.provider]}
            models={models ?? []}
            value={solo.settings}
            reported={{ model: live?.model || solo.telemetry?.model, effort: solo.telemetry?.effort }}
            disabled={savingSettings || sending}
            onChange={changeSettings}
          />
        )}
        <Dictation inputId="run-follow-up" value={text} disabled={sending}
          busy={setDictating} notify={notify} edit={text => draft.edit({ text })} />
        <Button
          size="sm"
          className="studio-send"
          title={`${action} (Enter)`}
          aria-label={action}
          disabled={!canSend}
          busyLabel={sending && (queueing ? uiText('Queuing…') : uiText('Sending…'))}
          onClick={() => void send()}
        >
          {queueing ? uiText('Queue') : <RunWord />}
          <span className="send-kbd" aria-hidden="true">↵</span>
        </Button>
      </div>
    </div>
  );
}
