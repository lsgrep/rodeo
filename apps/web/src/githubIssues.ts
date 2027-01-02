import { isClosedGithubIssue, type GithubUser, type Project, type WorkItem } from '@rodeo/protocol';

export function isActiveWorkItem(item: WorkItem) {
  return !item.dismissed && !isClosedGithubIssue(item);
}

export function projectForWorkItem(item: WorkItem, projects: Project[]) {
  if (item.source === 'github' || item.source === 'github-pr') {
    // The server also checks secondary checkouts. Never guess an owner from a folder name.
    if (item.projectId) return projects.find(p => p.id === item.projectId);
    return projects.find(p => p.githubRemote?.toLowerCase() === item.project.toLowerCase());
  }
  return projects.find(p => p.name === item.project || p.repos.some(repo => repo.split('/').pop() === item.project));
}

export function githubIssueGroups(items: WorkItem[], projects: Project[]) {
  const groups = new Map<Project | undefined, WorkItem[]>();
  for (const item of items) {
    if (item.source !== 'github') continue;
    const project = projectForWorkItem(item, projects);
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project)!.push(item);
  }
  return groups;
}

export type GithubFilters = {
  state: 'open' | 'closed' | 'all';
  search: string;
  // Prefix names to keep real logins and labels distinct from the 'me' and 'none' choices.
  assignee: string;
  label: string;
  sort: 'updated' | 'least-updated' | 'newest' | 'oldest';
  savedOnly: boolean;
  hideStale: boolean;
  dismissed: boolean;
};

export const defaultGithubFilters: GithubFilters = {
  state: 'open', search: '', assignee: '', label: '', sort: 'updated',
  savedOnly: false, hideStale: false, dismissed: false,
};

function matchesSearch(item: WorkItem, project: Project | undefined, term: string) {
  const contains = (value?: string) => value?.toLowerCase().includes(term);
  return [item.reference, item.title, item.author && '@' + item.author, item.status, item.project, project?.name].some(contains)
    || item.labels?.some(contains)
    || item.assignees?.some(user => contains('@' + user.login))
    || item.issueRuns?.some(run => contains(run.title + ' ' + run.sessionId));
}

export function githubIssueView(
  issues: WorkItem[], projects: Project[], projectId: string,
  filters: GithubFilters, viewer: GithubUser | undefined, cutoff: number,
) {
  const selected = projects.find(p => p.id === projectId);
  const focused = !!selected || projectId === '';
  const term = filters.search.trim().toLowerCase();
  const login = (filters.assignee === 'me' ? viewer?.login : filters.assignee.slice(1))?.toLowerCase();
  const counts = { open: 0, closed: 0, all: 0 };
  let dismissed = 0;
  const matches = issues.filter(item => {
    const project = projectForWorkItem(item, projects);
    const inProject = !focused || project === selected;
    const state = isClosedGithubIssue(item) ? 'closed' : 'open';
    const inState = filters.state === 'all' || filters.state === state;
    if (inProject && inState && item.dismissed) dismissed++;
    if (!!item.dismissed !== filters.dismissed || (filters.savedOnly && item.matchesGithubSearch === false)) return false;
    if (filters.hideStale && Date.parse(item.updatedAt) < cutoff) return false;
    if (filters.assignee === 'none') {
      if (item.assignees?.length) return false;
    } else if (filters.assignee && !item.assignees?.some(u => u.login.toLowerCase() === login)) return false;
    if (filters.label === 'none') {
      if (item.labels?.length) return false;
    } else if (filters.label && !item.labels?.includes(filters.label.slice(1))) return false;
    if (term && !matchesSearch(item, project, term)) return false;

    // State counts ignore the selected state. Project counts ignore the selected project.
    if (inProject) {
      counts[state]++;
      counts.all++;
    }
    return inState;
  });
  const created = filters.sort === 'newest' || filters.sort === 'oldest';
  const ascending = filters.sort === 'oldest' || filters.sort === 'least-updated';
  const date = (i: WorkItem) => created ? i.createdAt ?? i.updatedAt : i.updatedAt;
  matches.sort((a, b) => (ascending ? 1 : -1) * date(a).localeCompare(date(b)));
  const groups = githubIssueGroups(matches, projects);
  const items = focused ? groups.get(selected) ?? [] : matches;
  return { counts, dismissed, groups, items, focused, selected, total: matches.length };
}
