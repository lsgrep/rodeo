import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Mail } from 'lucide-react';
import type { Briefing } from '@rodeo/protocol';
import { api, sessionFiles } from '../api';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { MarkdownView } from './MarkdownView';

type Props = {
  items: Briefing[];
  archived: boolean;
  openBriefings: () => void;
  refresh: () => Promise<unknown>;
  openRun: (id: string) => void;
  openRoutines: () => void;
};

export function Briefings({ items, refresh, openRun, openRoutines, archived, openBriefings }: Props) {
  const [selected, select] = useState('');
  const rows = items.filter(item => (item.status === 'archived') === archived);
  const current = rows.find(item => item.id === selected);

  return !rows.length ? <div className="brief-empty">
      <Mail size={16} />
      {archived ? uiText('No archived briefings') : uiText('Scheduled routine reports will appear here.')}
      <Button variant="outline" onClick={archived ? openBriefings : openRoutines}>
        {archived ? uiText('Back to briefings') : uiText('View routines')}
      </Button>
    </div> : <div className="brief-layout" data-reading={!!current}>
      <div className="brief-list">
        {rows.map(item => <Button key={item.id} variant="ghost" className="brief-row"
          aria-pressed={item.id === selected} onClick={() => select(item.id)}>
          <small>{item.status === 'unread' && <b>{uiText('Unread')} · </b>}
            {item.projectId} · {new Date(item.createdAt).toLocaleString()}</small>
          <strong>{item.title}</strong>
          <span>{item.preview}</span>
        </Button>)}
      </div>
      {current ? <Reader key={current.id} item={current} refresh={refresh}
        openRun={openRun} close={() => select('')} /> :
        <div className="brief-empty"><Mail size={16} />{uiText('Select a briefing to read it.')}</div>}
    </div>;
}

function Reader({ item, refresh, openRun, close }: Pick<Props, 'refresh' | 'openRun'> & {
  item: Briefing; close: () => void;
}) {
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const archived = item.status === 'archived';
  const unread = item.status === 'unread';
  useEffect(() => {
    let active = true;
    api.briefing(item.id).then(async result => {
      if (!active) return;
      setBody(result.body);
      if (unread) {
        await api.setBriefing(item.id, 'read');
        await refresh();
      }
    }).catch(err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [item.id, unread, refresh, retry]);

  async function move(status: 'archived' | 'restore' | 'unread') {
    setBusy(true);
    try {
      await api.setBriefing(item.id, status);
      await refresh();
      close();
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }

  return <article>
    <header>
      <Button className="brief-back" variant="ghost" onClick={close}>{uiText('Back')}</Button>
      <Button variant="outline" onClick={() => openRun(item.sessionId)}>{uiText('Open run')}</Button>
      {!archived && !unread && <Button variant="ghost" disabled={busy} onClick={() => move('unread')}>
        {uiText('Mark unread')}
      </Button>}
      <Button variant="ghost" disabled={busy} onClick={() => move(archived ? 'restore' : 'archived')}>
        {archived ? <ArchiveRestore /> : <Archive />}{archived ? uiText('Restore') : uiText('Archive')}
      </Button>
    </header>
    <h2>{item.title}</h2>
    <small>{item.projectId} · {new Date(item.createdAt).toLocaleString()}</small>
    {error && <p role="alert">{error} <Button variant="outline"
      onClick={() => { setError(''); setRetry(n => n + 1); }}>{uiText('Retry')}</Button></p>}
    {body ? <MarkdownView source={sessionFiles(item.sessionId)} content={body} /> :
      !error && <p role="status">{uiText('Loading…')}</p>}
  </article>;
}
