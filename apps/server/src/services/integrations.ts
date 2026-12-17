import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  defaultJiraJql,
  initialMrReview,
  type IntegrationId,
  type IntegrationSettings,
  type MrReviewSettings,
  type WorkItem,
  type WorkQueue,
} from '@rodeo/protocol';

type Stored = {
  gitlab: IntegrationSettings['gitlab'];
  jira: Omit<IntegrationSettings['jira'], 'tokenSet'>;
  // Dismissal time by item URL. The URL stays the same across refreshes and tabs.
  dismissed?: Record<string, string>;
};

export type GlabRunner = (host: string, args: string[]) => Promise<unknown>;
export type HttpFetch = (url: string, init: { redirect?: 'error'; method: string; headers: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const defaultIntegrations: Stored = {
  gitlab: { enabled: false, host: 'gitlab.com' },
  jira: { enabled: false, site: '', email: '', jql: defaultJiraJql },
};

export function normalizeHost(value: string) {
  return value.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

export const runGlab: GlabRunner = (host, args) =>
  new Promise((resolve, reject) => {
    execFile('glab', ['api', ...args], { env: { ...process.env, GITLAB_HOST: host }, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
          return reject(new Error(missing
            ? 'glab is not installed. Install it with `brew install glab`.'
            : (stderr.trim().split('\n').filter(l => !l.includes('Update available')).pop() || error.message)));
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('glab returned a response that is not JSON.'));
        }
      });
  });

export const mergeRequestQuery = `query {
  currentUser {
    username
    reviewRequestedMergeRequests(state: opened, first: 50) { nodes { ...mr } }
    assignedMergeRequests(state: opened, first: 50) { nodes { ...mr } }
  }
}
fragment mr on MergeRequest {
  id iid title webUrl draft updatedAt sourceBranch targetBranch detailedMergeStatus userNotesCount
  approvedBy { nodes { username } }
  author { name username }
  project { fullPath name }
  diffStatsSummary { additions deletions fileCount }
  headPipeline { status }
}`;

type MergeRequestNode = {
  id: string; iid: string; title: string; webUrl: string; draft?: boolean; updatedAt: string;
  sourceBranch: string; targetBranch: string; detailedMergeStatus?: string; userNotesCount?: number;
  approvedBy?: { nodes: { username: string }[] };
  author?: { name?: string; username?: string };
  project: { fullPath: string; name: string };
  diffStatsSummary?: { additions: number; deletions: number; fileCount: number } | null;
  headPipeline?: { status: string } | null;
};

const quietMergeStatus = ['UNCHECKED', 'CHECKING', 'MERGEABLE', 'DRAFT_STATUS', 'NOT_APPROVED', 'APPROVALS_SYNCING'];

export function mapMergeRequest(mr: MergeRequestNode, kind: 'review' | 'assigned', host: string, me: string): WorkItem {
  const approvers = mr.approvedBy?.nodes.map(n => n.username) ?? [];
  return {
    id: `gitlab-${kind}-${mr.id.split('/').pop()}`,
    source: 'gitlab',
    kind,
    reference: `${mr.project.fullPath}!${mr.iid}`,
    title: mr.title.replace(/^Draft:\s*/i, ''),
    url: mr.webUrl,
    project: mr.project.name,
    author: mr.author?.name,
    // Show only merge states that need attention. Approval and draft state have their own fields.
    status: mr.detailedMergeStatus && !quietMergeStatus.includes(mr.detailedMergeStatus)
      ? mr.detailedMergeStatus.toLowerCase().replace(/_/g, ' ')
      : undefined,
    draft: !!mr.draft,
    updatedAt: mr.updatedAt,
    mr: {
      host,
      projectPath: mr.project.fullPath,
      iid: mr.iid,
      sourceBranch: mr.sourceBranch,
      targetBranch: mr.targetBranch,
      authorUsername: mr.author?.username,
      approvedByMe: approvers.includes(me),
      approvals: approvers.length,
      pipeline: mr.headPipeline?.status?.toLowerCase(),
      additions: mr.diffStatsSummary?.additions,
      deletions: mr.diffStatsSummary?.deletions,
      files: mr.diffStatsSummary?.fileCount,
      comments: mr.userNotesCount,
    },
  };
}

type JiraIssue = {
  id: string; key: string;
  fields: { summary?: string; updated?: string; status?: { name?: string }; project?: { key?: string }; reporter?: { displayName?: string } };
};

export function mapJiraIssue(issue: JiraIssue, site: string): WorkItem {
  return {
    id: `jira-${issue.id}`,
    source: 'jira',
    kind: 'issue',
    reference: issue.key,
    title: issue.fields.summary || issue.key,
    url: `https://${site}/browse/${issue.key}`,
    project: issue.fields.project?.key || issue.key.split('-')[0],
    author: issue.fields.reporter?.displayName,
    status: issue.fields.status?.name,
    updatedAt: issue.fields.updated || '',
  };
}

// Find a local clone whose origin remote points at the GitLab project, for example `group/sub/repo`.
export function findLocalRepo(projectPath: string, repos: string[]) {
  const wanted = projectPath.toLowerCase();
  for (const repo of repos) {
    try {
      const config = readFileSync(path.join(repo, '.git', 'config'), 'utf8');
      const origin = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(config)?.[1];
      const remotePath = origin?.replace(/\.git$/, '').replace(/^.*?:\/\/[^/]+\//, '').replace(/^[^@]+@[^:]+:/, '');
      if (remotePath?.toLowerCase() === wanted) return repo;
    } catch {
      // Not a git clone, or not readable.
    }
  }
  return undefined;
}

export function reviewPrompt(item: WorkItem, repo?: string, settings: MrReviewSettings = initialMrReview) {
  const { host, iid, projectPath: project, sourceBranch: source, targetBranch: target } = item.mr!;
  if (![host, project, source, target, String(iid)].every(value => /^[a-zA-Z0-9_][a-zA-Z0-9_./:-]*$/.test(value))) {
    throw Error('Review requires safe repository and branch names.');
  }
  const glab = `GITLAB_HOST=${host} glab mr`;
  const activeChecks = settings.checks.filter(check => check.enabled);
  const checks = (activeChecks.length ? activeChecks : initialMrReview.checks).map(
    (check, index) => `${index + 3}. ${check.title}: ${check.criteria.trim()}`
  );
  return [
    `Review GitLab MR ${item.reference}: ${item.title}`,
    `${item.url} · ${source} → ${target}`,
    '',
    `1. Context: \`${glab} view ${iid} -R ${project} --comments\`. Do not repeat points that reviewers already raised.`,
    repo
      ? `2. Code: this folder is a worktree of a local clone. Run \`git fetch origin ${source} ${target} && git checkout --detach origin/${source}\`, then \`git diff origin/${target}...HEAD\`. Read the callers and tests around each change, not only the hunks. Run fast tests that cover the change.`
      : `2. Code: there is no local clone. Use \`${glab} diff ${iid} -R ${project}\`. Mark findings that need code outside the diff as unverified.`,
    ...checks,
    '',
    'Reply in this format:',
    (settings.replyFormat || initialMrReview.replyFormat).trim(),
    '',
    'Write each finding so it can be posted as an MR comment. Do not comment, approve or push on GitLab.',
  ].join('\n');
}

// A second pass in the same review session. The MR or the instructions may have changed since the last pass.
export function reReviewPrompt(item: WorkItem, repo?: string, settings: MrReviewSettings = initialMrReview) {
  return [
    'Review this merge request again from its current state. It may have new commits, and the review instructions may have changed.',
    'Check each earlier finding again: say which are fixed, which still apply, and what is new. Then follow the instructions below.',
    '',
    reviewPrompt(item, repo, settings),
  ].join('\n');
}

const rateLimited = (error: unknown) => error instanceof Error && /\b429\b|rate limit/i.test(error.message);

export class Integrations {
  private queue: WorkQueue = { enabled: [], items: [], errors: {} };
  private refreshing?: Promise<WorkQueue>;
  private timer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  // Waits before each retry when GitLab answers HTTP 429. Tests pass shorter waits.
  retryDelaysMs = [3000, 10000];
  failureRetryMs = 60 * 1000;

  constructor(
    private load: () => Stored | undefined,
    private save: (settings: Stored) => void,
    private home: string,
    private glab: GlabRunner = runGlab,
    private http: HttpFetch = fetch,
    private onChange: () => void = () => {},
  ) {}

  private stored(): Stored {
    const value = this.load();
    return {
      gitlab: { ...defaultIntegrations.gitlab, ...value?.gitlab },
      jira: { ...defaultIntegrations.jira, ...value?.jira },
      dismissed: { ...value?.dismissed },
    };
  }

  private tokenFile() {
    return path.join(this.home, 'secrets', 'jira-token');
  }

  private token() {
    try {
      return readFileSync(this.tokenFile(), 'utf8').trim();
    } catch {
      return '';
    }
  }

  settings(): IntegrationSettings {
    const s = this.stored();
    return { gitlab: s.gitlab, jira: { ...s.jira, tokenSet: !!this.token() } };
  }

  update(id: IntegrationId, body: Record<string, unknown>) {
    const s = this.stored();
    const text = (key: string, fallback: string) => typeof body[key] === 'string' ? (body[key] as string).trim() : fallback;
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : s[id].enabled;
    if (id === 'gitlab') {
      s.gitlab = { enabled, host: normalizeHost(text('host', s.gitlab.host)) || defaultIntegrations.gitlab.host };
    } else {
      const site = normalizeHost(text('site', s.jira.site)).toLowerCase();
      if (site && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(site))
        throw Object.assign(Error('Enter a valid Jira hostname.'), { statusCode: 400 });
      if (site !== s.jira.site && this.token() && body.clearToken !== true && !(typeof body.token === 'string' && body.token.trim()))
        throw Object.assign(Error('Clear the saved token or enter a new token for this Jira site.'), { statusCode: 400 });
      s.jira = {
        enabled,
        site,
        email: text('email', s.jira.email),
        jql: text('jql', s.jira.jql) || defaultJiraJql,
      };
      if (typeof body.token === 'string' && body.token.trim()) {
        mkdirSync(path.dirname(this.tokenFile()), { recursive: true, mode: 0o700 });
        writeFileSync(this.tokenFile(), body.token.trim(), { mode: 0o600 });
      }
      if (body.clearToken === true) rmSync(this.tokenFile(), { force: true });
      if (enabled && (!s.jira.site || !s.jira.email || !this.token()))
        throw Object.assign(new Error('Enter the Jira site, email and API token before you turn Jira on.'), { statusCode: 400 });
    }
    this.save(s);
    return this.settings();
  }

  private jira(apiPath: string, body?: unknown) {
    const { site, email } = this.stored().jira;
    return this.http(`https://${site}${apiPath}`, {
      redirect: 'error',
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${email}:${this.token()}`).toString('base64'),
      },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async res => {
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403
        ? 'Jira rejected the email or API token.'
        : `Jira returned HTTP ${res.status}.`);
      return res.json();
    });
  }

  // Confirm that the saved settings can sign in, and return the account name.
  async test(id: IntegrationId) {
    if (id === 'gitlab') {
      const host = this.stored().gitlab.host;
      const user = await this.glabWithRetry(host, ['user']) as { username?: string };
      return user.username || 'unknown user';
    }
    const s = this.stored().jira;
    if (!s.site || !s.email || !this.token()) throw new Error('Enter the Jira site, email and API token first.');
    const me = await this.jira('/rest/api/3/myself') as { displayName?: string; emailAddress?: string };
    return me.displayName || me.emailAddress || s.email;
  }

  // GitLab limits bursts of API calls, so send one request at a time and retry after HTTP 429.
  private async glabWithRetry(host: string, args: string[]) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.glab(host, args);
      } catch (error) {
        if (!rateLimited(error) || attempt >= this.retryDelaysMs.length) throw error;
        await new Promise(resolve => setTimeout(resolve, this.retryDelaysMs[attempt]));
      }
    }
  }

  private async gitlabItems() {
    const { host } = this.stored().gitlab;
    const result = await this.glabWithRetry(host, ['graphql', '-f', `query=${mergeRequestQuery}`]) as {
      data?: { currentUser?: { username: string; reviewRequestedMergeRequests: { nodes: MergeRequestNode[] }; assignedMergeRequests: { nodes: MergeRequestNode[] } } };
      errors?: { message: string }[];
    };
    const user = result.data?.currentUser;
    if (!user) throw new Error(result.errors?.[0]?.message || 'GitLab did not return the signed-in user.');
    return [
      ...user.reviewRequestedMergeRequests.nodes.map(mr => mapMergeRequest(mr, 'review', host, user.username)),
      ...user.assignedMergeRequests.nodes.map(mr => mapMergeRequest(mr, 'assigned', host, user.username)),
    ];
  }

  // Approve a merge request on GitLab as the signed-in user, then mark it in the queue.
  async approve(itemId: string) {
    const item = this.queue.items.find(i => i.id === itemId);
    if (!item?.mr) throw Object.assign(new Error('This merge request is no longer in the queue. Refresh and try again.'), { statusCode: 404 });
    const { host, projectPath, iid } = item.mr;
    await this.glabWithRetry(host, ['-X', 'POST', `projects/${encodeURIComponent(projectPath)}/merge_requests/${iid}/approve`]);
    for (const i of this.queue.items)
      if (i.mr && i.mr.projectPath === projectPath && i.mr.iid === iid)
        i.mr = { ...i.mr, approvedByMe: true, approvals: i.mr.approvals + (i.mr.approvedByMe ? 0 : 1) };
    this.onChange();
    return item;
  }

  item(itemId: string) {
    return this.queue.items.find(i => i.id === itemId);
  }

  private known(itemId: string) {
    const item = this.item(itemId);
    if (!item) throw Object.assign(new Error('This item is no longer in the queue. Refresh and try again.'), { statusCode: 404 });
    return item;
  }

  dismiss(itemId: string, dismissed: boolean) {
    const item = this.known(itemId);
    const s = this.stored();
    if (dismissed) s.dismissed![item.url] = new Date().toISOString();
    else delete s.dismissed![item.url];
    this.save(s);
    this.onChange();
  }

  private async jiraItems() {
    const { site, jql } = this.stored().jira;
    const result = await this.jira('/rest/api/3/search/jql', {
      jql, maxResults: 50, fields: ['summary', 'status', 'updated', 'project', 'reporter'],
    }) as { issues?: JiraIssue[] };
    return (result.issues ?? []).map(issue => mapJiraIssue(issue, site));
  }

  workQueue(): WorkQueue {
    const enabled = this.enabledIds();
    const { dismissed } = this.stored();
    const items = this.queue.items.filter(i => enabled.includes(i.source)).map(item => ({
      ...item,
      // A dismissed item comes back when it changes after the dismissal.
      dismissed: !!dismissed![item.url] && Date.parse(dismissed![item.url]) >= Date.parse(item.updatedAt),
    }));
    return { ...this.queue, enabled, items };
  }

  // Forget dismissals of items that are no longer open.
  private prune(source: IntegrationId, items: WorkItem[]) {
    const s = this.stored();
    const open = new Set(items.map(i => i.url));
    const stale = (url: string) => !open.has(url) && this.queue.items.some(i => i.url === url && i.source === source);
    const gone = Object.keys(s.dismissed!).filter(stale);
    for (const url of gone) delete s.dismissed![url];
    if (gone.length) this.save(s);
  }

  private enabledIds() {
    const s = this.stored();
    return (['gitlab', 'jira'] as const).filter(id => s[id].enabled);
  }

  refresh() {
    this.refreshing ??= (async () => {
      const enabled = this.enabledIds();
      const items: WorkItem[] = [];
      const errors: WorkQueue['errors'] = {};
      await Promise.all(enabled.map(async id => {
        try {
          const fresh = await (id === 'gitlab' ? this.gitlabItems() : this.jiraItems());
          this.prune(id, fresh);
          items.push(...fresh);
        } catch (error) {
          errors[id] = error instanceof Error ? error.message : String(error);
          // Keep the last good list so a short outage does not empty the queue.
          items.push(...this.queue.items.filter(i => i.source === id));
        }
      }));
      items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      this.queue = { enabled, items, errors, fetchedAt: new Date().toISOString() };
      // Try again soon after a failure instead of waiting for the next regular refresh.
      clearTimeout(this.retryTimer);
      if (Object.keys(errors).length) {
        this.retryTimer = setTimeout(() => void this.refresh(), this.failureRetryMs);
        this.retryTimer.unref();
      }
      this.onChange();
      return this.workQueue();
    })().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  start(intervalMs = 5 * 60 * 1000) {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
  }
}
