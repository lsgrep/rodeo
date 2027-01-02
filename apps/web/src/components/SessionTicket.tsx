import { uiText } from '../workspaceText';
import React, { useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { ArrowUpRight, Link2, Pencil, Ticket } from 'lucide-react';
import { isClosedGithubIssue, parseTicketUrl, type TicketLink, type WorkItem } from '@rodeo/protocol';
import { Picker } from './Controls';
import { Button } from './ui/button';
import { Input } from './ui/input';

export function TicketAnchor({ ticket }: { ticket: Pick<TicketLink, 'url' | 'reference' | 'title'> }) {
  if (!parseTicketUrl(ticket.url)) return null;
  return (
    <a className="ticket-link" href={ticket.url} target="_blank" rel="noreferrer"
      title={[ticket.title, ticket.url].filter(Boolean).join('\n')} onClick={event => event.stopPropagation()}>
      <span><bdi dir="ltr">{ticket.reference}</bdi></span><ArrowUpRight size={12} aria-hidden />
    </a>
  );
}

// A compact ticket leads with one icon that links or edits, for crowded headers.
export function SessionTicket({ ticket, items, save, disabled, pendingAssignment, compact }: {
  ticket?: TicketLink;
  items?: WorkItem[];
  save: (url: string | null) => Promise<void>;
  disabled?: boolean;
  pendingAssignment?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const issues = open ? items?.filter(item => item.kind === 'issue' && !item.dismissed && !isClosedGithubIssue(item)) : undefined;
  const label = ticket ? 'Edit ticket link' : 'Link ticket';

  async function submit(value: string | null) {
    if (busy) return;
    if (value !== null && !parseTicketUrl(value)) {
      setError(uiText('Enter an HTTP or HTTPS ticket URL without credentials.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(value);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Could not save the ticket link.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="session-ticket">
      {ticket && !compact && <TicketAnchor ticket={ticket} />}
      <Dialog.Root open={open} onOpenChange={next => {
        if (busy) return;
        setOpen(next);
        setUrl(ticket?.url ?? '');
        setError('');
      }}>
        <Dialog.Trigger title={label} aria-label={label} disabled={disabled} className="ticket-trigger">
          {compact ? <Ticket size={13} /> : ticket ? <Pencil size={11} /> : <><Link2 size={13} /> {uiText('Link ticket')}</>}
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="modal-backdrop" />
          <Dialog.Popup className="modal ticket-dialog">
            <Dialog.Title>{label}</Dialog.Title>
            <Dialog.Description>
              {uiText('This links the session in Rodeo without changing the ticket.')}{pendingAssignment && ` Changing or removing this link cancels the pending assignment of ${pendingAssignment}.`}
            </Dialog.Description>
            <form onSubmit={event => { event.preventDefault(); void submit(url.trim()); }}>
              {!!issues?.length && (
                <Picker label={uiText('Choose a GitHub or Jira issue')} value={url} disabled={busy}
                  options={issues.map(item => ({ value: item.url, label: item.reference + ' · ' + item.title }))}
                  onChange={setUrl} />
              )}
              <label className="form-group">
                {uiText('Ticket URL')}<Input type="url" required maxLength={2048} placeholder="https://…"
                  value={url} disabled={busy} onChange={event => setUrl(event.target.value)} />
              </label>
              {error && <p role="alert">{error}</p>}
              <div className="editor-actions">
                {ticket && <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit(null)}>{uiText('Unlink')}</Button>}
                <Dialog.Close render={<Button type="button" variant="outline" disabled={busy} />}>{uiText('Cancel')}</Dialog.Close>
                <Button type="submit" disabled={!url.trim() || url.trim() === ticket?.url} busyLabel={busy && 'Saving…'}>
                  {ticket ? uiText('Save link') : uiText('Link ticket')}
                </Button>
              </div>
            </form>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {ticket && compact && <TicketAnchor ticket={ticket} />}
    </span>
  );
}
