import { parseTicketUrl, type TicketLink, type WorkItem } from '@rodeo/protocol';

export function issueTicket(item: WorkItem): TicketLink | undefined {
  const { id, source, reference, url, title } = item;
  if (item.kind !== 'issue' || (source !== 'github' && source !== 'jira') || !parseTicketUrl(url)) return;
  return { id, source, reference, url, title };
}

// A URL can be linked before the integration is enabled. Older GitHub launches
// used a case-insensitive owner/repo#number before we had the immutable node ID.
export function ticketKeys(item: TicketLink | WorkItem) {
  const keys = [item.id, 'url:' + item.url];
  if (item.source === 'github') keys.push('github:' + item.reference.toLowerCase());
  return keys;
}

export function githubTicket(issue?: { id: string; reference: string }): TicketLink | undefined {
  if (!issue) return;
  const parts = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(issue.reference);
  if (!parts) return;
  return { ...issue, source: 'github', url: `https://github.com/${parts[1]}/issues/${parts[2]}` };
}

export function queuedTicket(id: unknown, items: WorkItem[]) {
  const item = items.find(i => i.id === id);
  const ticket = item && issueTicket(item);
  if (!ticket) throw Object.assign(Error('Refresh the issue list and select the ticket again.'), { statusCode: 409 });
  return ticket;
}

// Never fetch a pasted URL or use it as authorization for a remote change.
export function manualTicket(value: unknown, items: WorkItem[]): TicketLink {
  const url = parseTicketUrl(value);
  if (!url) throw Object.assign(Error('Enter an HTTP or HTTPS ticket URL without credentials.'), { statusCode: 400 });
  const github = url.host === 'github.com' && /^\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?$/.exec(url.pathname);
  const jira = /^\/browse\/([a-z]\w*-\d+)\/?$/i.exec(url.pathname);
  const reference = github ? github[1] + '#' + github[2] : jira ? jira[1] : undefined;
  const source = github ? 'github' : jira ? 'jira' : 'external';
  const match = items.find(i => i.kind === 'issue' && (i.url === url.href ||
    (reference && i.source === source && i.reference.toLowerCase() === reference.toLowerCase() &&
      parseTicketUrl(i.url)?.origin === url.origin)));
  const ticket = match && issueTicket(match);
  if (ticket) return ticket;
  const keyUrl = jira ? url.origin + '/browse/' + jira[1].toUpperCase() : url.href;
  return {
    id: github && reference ? 'github:' + reference.toLowerCase() : 'url:' + keyUrl,
    source,
    reference: reference ?? (url.host + url.pathname).replace(/\/$/, ''),
    url: url.href,
  };
}
