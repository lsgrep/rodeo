import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Picker, projectOptions } from './Controls';
import { useEffect, useRef, useState } from 'react';
import type { Project, SystemLogEntry } from '@rodeo/protocol';
import { api } from '../api';
import { RodeoIcon } from './Icons';
import { Orbit } from './ActivityMotion';

const time = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
function duration(ms: number) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
}

export function SystemLogs({ projects, openLogs }: { projects: Project[]; openLogs?: () => void }) {
  const [entries, setEntries] = useState<SystemLogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState<'loading' | 'live' | 'offline'>('loading');
  const [source, setSource] = useState('');
  const [level, setLevel] = useState('');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const cursor = useRef(0);
  useEffect(() => {
    if (paused) return;
    let active = true;
    let timer: number;
    async function read() {
      try {
        if (document.hidden) return;
        const page = await api.getSystemLogs(cursor.current);
        if (!active) return;
        setStatus('live');
        if (page.length) {
          cursor.current = page[0].id;
          setEntries((old) => [...page, ...old].slice(0, 500));
        }
      } catch {
        if (active) setStatus('offline');
      } finally {
        if (active) timer = window.setTimeout(read, openLogs ? 6000 : 2000);
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [paused, !!openLogs]);

  const names = new Map(projects.map((p) => [p.id, p.name]));
  const name = (entry: SystemLogEntry) =>
    entry.projectId && entry.projectId !== 'all'
      ? (names.get(entry.projectId) ?? entry.projectId)
      : '';
  const text = query.trim().toLowerCase();
  const filtered = entries.filter(
    (e) =>
      (!source || e.source === source) &&
      (!level || e.level === level) &&
      (!project || e.projectId === project) &&
      [e.message, e.source, e.level, name(e)].join(' ').toLowerCase().includes(text)
  );
  const rows = openLogs ? entries.slice(0, 4) : filtered;
  const state = paused
    ? 'Paused'
    : status === 'live'
      ? 'Live'
      : status === 'offline'
        ? 'Reconnecting…'
        : 'Connecting…';
  return (
    <section className={openLogs ? 'recent-logs' : 'view-container system-overview system-logs'}>
      {openLogs ? (
        <div className="system-line system-heading">
          <h3>{uiText('Recent activity')}</h3>
          <Button variant="ghost" size="sm" onClick={openLogs}>
            {uiText('View logs')} <RodeoIcon name="arrowRight" size={13} />
          </Button>
        </div>
      ) : (
        <>
          <div className="page-head">
            <div>
              <h2 className="page-title">
                <RodeoIcon name="terminal" size={19} />
                {uiText('System logs')}</h2>
              <p className="page-sub">{uiText('Latest 500 events across all projects · Local time')}</p>
            </div>
            <div className="log-controls">
              <span
                className={'log-state ' + (!paused && status === 'live' ? 'online' : '')}
                role="status"
              >
                {state}
              </span>
              <Button variant="outline" size="sm" onClick={() => setPaused((v) => !v)}>
                {paused ? uiText('Resume') : uiText('Pause')}
              </Button>
            </div>
          </div>
          <div className="log-filters">
            <Input
              type="search"
              aria-label={uiText('Search logs')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={uiText('Search logs…')}
            />
            <Picker
              label={uiText('Log source')}
              value={source}
              onChange={(next) => setSource(next)}
              options={[
                { value: '', label: uiText('All sources') },
                ...['Server', 'Scheduler', 'Runs', 'Upgrades', 'History'].map(
                  (value) => ({ value, label: value })
                ),
              ]}
            />
            <Picker
              label={uiText('Log level')}
              value={level}
              onChange={(next) => setLevel(next)}
              options={[
                { value: '', label: uiText('All levels') },
                { value: 'info', label: uiText('Info') },
                { value: 'warning', label: uiText('Warnings') },
                { value: 'error', label: uiText('Errors') },
              ]}
            />
            <Picker
              label={uiText('Log project')}
              value={project}
              onChange={(next) => setProject(next)}
              options={[{ value: '', label: uiText('All projects') }, ...projectOptions(projects)]}
            />
          </div>
        </>
      )}
      <ol className="log-feed" aria-label={uiText('System activity')}>
        {rows.map((entry) => {
          const when = new Date(entry.createdAt);
          return (
            <li className={'log-event log-' + entry.level} key={entry.id}>
              <time dateTime={entry.createdAt} title={when.toLocaleString()}>
                {day.format(when)} <b>{time.format(when)}</b>
              </time>
              <span className="log-level">{entry.level}</span>
              <span className="log-source">{entry.source}</span>
              <span className="log-description">
                {name(entry) && <strong>{name(entry)} · </strong>}
                {entry.message}
              </span>
              {entry.durationMs !== null && (
                <span className="log-duration">{duration(entry.durationMs)}</span>
              )}
            </li>
          );
        })}
      </ol>
      {!rows.length && (
        <p className="page-sub log-empty">
          {status === 'offline'
            ? uiText('Could not reach the server. Retrying…')
            : status === 'loading'
              ? <><Orbit /> {uiText('Loading events…')}</>
              : entries.length
                ? uiText('No events match these filters.')
                : uiText('No activity recorded yet.')}
        </p>
      )}
    </section>
  );
}
