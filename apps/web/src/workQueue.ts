import type { IntegrationId, TicketLink, WorkItem, WorkQueue } from '@rodeo/protocol';
import { isActiveWorkItem } from './githubIssues';

export function ticketSearchText(ticket?: TicketLink) {
  return ticket ? [ticket.source, ticket.reference, ticket.title, ticket.url].filter(Boolean).join(' ') : '';
}

export const workApps = {
  github: { title: 'GitHub', icon: 'github' },
  gitlab: { title: 'GitLab', icon: 'gitlab' },
  jira: { title: 'Jira', icon: 'check' },
} as const;

export const githubTabs = [
  { source: 'github', label: 'Issues' },
  { source: 'github-pr', label: 'Pull Requests' },
] as const;

export function workPageId(source: IntegrationId) {
  return source === 'github-pr' ? 'github' : source;
}

// A single pull request can appear under multiple roles.
export function activeCount(items: WorkItem[], source?: IntegrationId) {
  const active = items.filter(item => (!source || item.source === source) && isActiveWorkItem(item));
  return new Set(active.map(item => item.url)).size;
}

export function workQueueEntries(queue?: WorkQueue) {
  if (!queue) return [];
  const pages = new Set(queue.enabled.map(workPageId));
  return Array.from(pages, id => {
    const sources = queue.enabled.filter(source => workPageId(source) === id);
    const target = sources.includes(id) ? id : sources[0];
    const items = queue.items.filter(item => sources.includes(item.source));
    const count = activeCount(items);
    const review = items.filter(item => item.kind === 'review' && isActiveWorkItem(item)).length;
    const failed = sources.some(source => queue.errors[source]);
    let summary: string;
    if (id === 'github') {
      const parts = ['GitHub'];
      if (sources.includes('github')) {
        const issues = activeCount(items, 'github');
        parts.push(`${issues} open ${issues === 1 ? 'issue' : 'issues'}`);
      }
      if (sources.includes('github-pr')) {
        const pulls = activeCount(items, 'github-pr');
        parts.push(`${pulls} ${pulls === 1 ? 'pull request' : 'pull requests'}`);
      }
      if (review) parts.push(`${review} to review`);
      summary = parts.join(' · ');
    } else if (id === 'gitlab') {
      const assigned = items.filter(item => item.kind === 'assigned' && isActiveWorkItem(item)).length;
      summary = `${review} merge ${review === 1 ? 'request waits' : 'requests wait'} for your review · ${assigned} assigned to you`;
    } else {
      summary = `${count} open Jira ${count === 1 ? 'issue' : 'issues'}`;
    }
    return { id, target, count, failed, summary };
  });
}
