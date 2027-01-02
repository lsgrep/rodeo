import { uiText } from '../workspaceText';
import { Orbit } from './ActivityMotion';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useEffect, useState } from 'react';
import type { SystemInventory } from '@rodeo/protocol';
import { api } from '../api';
import { RodeoIcon, type IconName } from './Icons';

type Entry = { name: string; source: string; status: string };

function InventoryCard({
  title,
  icon,
  entries,
  query,
  summary,
}: {
  title: string;
  icon: IconName;
  entries: Entry[];
  query: string;
  summary: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const matches = entries.filter((item) =>
    [item.name, item.source, item.status].some((value) => value.toLowerCase().includes(query))
  );
  const showAll = expanded || !!query;
  return (
    <section className="card inventory-card" aria-label={title}>
      <div className="system-line">
        <h4>
          <RodeoIcon name={icon} />
          {title}
        </h4>
        <span>{query ? matches.length + ' matched' : summary}</span>
      </div>
      <ul>
        {(showAll ? matches : matches.slice(0, 4)).map((item) => (
          <li key={item.name + '/' + item.source}>
            <div>
              <strong>{item.name}</strong>
              <small title={item.source}>{item.source}</small>
            </div>
            <span data-state={item.status}>{item.status}</span>
          </li>
        ))}
        {matches.length === 0 && <li>{query ? uiText('No matches') : uiText('None detected')}</li>}
      </ul>
      {!query && entries.length > 4 && (
        <Button
          type="button"
          variant="ghost" size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? uiText('Show fewer') : 'Show all ' + entries.length}
        </Button>
      )}
    </section>
  );
}

export function ToolInventory({ revision }: { revision: number }) {
  const [inventory, setInventory] = useState<SystemInventory>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    api
      .getSystemInventory()
      .then((value) => {
        if (active) setInventory(value);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  const query = filter.trim().toLowerCase();
  const tools =
    inventory?.tools.map(({ name, path }) => ({
      name,
      source: path ?? 'No executable on search path',
      status: path ? 'Found' : 'Missing',
    })) ?? [];
  return (
    <section className="inventory" aria-busy={loading} aria-label={uiText('Local environment')}>
      <div className="system-line system-heading">
        <h3>{uiText('Local environment')}</h3>
        <label>
          <RodeoIcon name="search" size={14} />
          <Input
            type="search"
            aria-label={uiText('Filter skills, MCP servers and tools')}
            value={filter}
            placeholder={uiText('Filter by name, source or status')}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </div>
      {loading && <p role="status"><Orbit /> {uiText('Scanning local files…')}</p>}
      {error && <p role="alert">{uiText('Couldn’t refresh the inventory. Use Refresh to retry.')}</p>}
      {inventory && (
        <>
          <div className="quota-grid">
            <InventoryCard
              title={uiText('Skills')}
              icon="spark"
              entries={inventory.skills}
              query={query}
              summary={
                inventory.skills.filter((s) => s.status === 'Installed').length + ' installed'
              }
            />
            <InventoryCard
              title={uiText('MCP servers')}
              icon="branch"
              query={query}
              summary={
                inventory.servers.filter((s) => s.status === 'Configured').length + ' configured'
              }
              entries={inventory.servers.map((s) => ({
                ...s,
                source: s.source + ' · ' + s.transport,
              }))}
            />
            <InventoryCard
              title={uiText('Command-line tools')}
              icon="terminal"
              query={query}
              summary={tools.filter((t) => t.status === 'Found').length + ' found'}
              entries={tools.sort((a, b) => a.status.localeCompare(b.status))}
            />
          </div>
          <p>
            {uiText('Rodeo reads local configuration and executable paths. MCP connections are untested. Cached plugins may be inactive.')}</p>
          {inventory.warnings.map((warning) => (
            <p role="alert" key={warning}>
              {warning}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
