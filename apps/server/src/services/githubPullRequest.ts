import type { GithubUser, WorkItem } from '@rodeo/protocol';
import { graphql, type GhRunner } from './githubGraphql.js';

const pullRequests = `query PullRequests($limit: Int!) {
  viewer { login avatarUrl(size: 64) }
  review: search(type: ISSUE, first: $limit, query: "is:pr is:open review-requested:@me sort:updated-desc") {
    nodes { __typename ...pr }
  }
  assigned: search(type: ISSUE, first: $limit, query: "is:pr is:open assignee:@me sort:updated-desc") {
    nodes { __typename ...pr }
  }
  authored: search(type: ISSUE, first: $limit, query: "is:pr is:open author:@me sort:updated-desc") {
    nodes { __typename ...pr }
  }
}
fragment pr on PullRequest {
  id number title url state isDraft updatedAt headRefName headRefOid baseRefName
  repository { nameWithOwner }
  author { login avatarUrl(size: 64) }
  viewerDidAuthor mergeable reviewDecision additions deletions changedFiles totalCommentsCount
  latestOpinionatedReviews(first: 100) { nodes { state viewerDidAuthor } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

type PullRequest = {
  __typename: 'PullRequest';
  id: string; number: number; title: string; url: string; state: string; isDraft: boolean; updatedAt: string;
  headRefName: string; headRefOid: string; baseRefName: string;
  repository: { nameWithOwner: string };
  author: GithubUser | null;
  viewerDidAuthor: boolean; mergeable: string; reviewDecision: string | null;
  additions: number; deletions: number; changedFiles: number; totalCommentsCount: number;
  latestOpinionatedReviews: { nodes: { state: string; viewerDidAuthor: boolean }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
};

const tabs = ['review', 'assigned', 'authored'] as const;
type Tab = typeof tabs[number];
type Search = { viewer: GithubUser } & Record<Tab, { nodes: (PullRequest | { __typename: 'Issue' } | null)[] }>;

function mapPullRequest(pr: PullRequest, kind: Tab): WorkItem {
  const project = pr.repository.nameWithOwner;
  const approved = pr.latestOpinionatedReviews.nodes.filter(r => r.state === 'APPROVED');
  const checks = pr.commits.nodes[0]?.commit.statusCheckRollup?.state;
  return {
    id: `github-pr-${kind}-${pr.id}`,
    source: 'github-pr',
    kind,
    reference: `${project}#${pr.number}`,
    title: pr.title,
    url: pr.url,
    project,
    author: pr.author?.login,
    authorAvatarUrl: pr.author?.avatarUrl,
    status: pr.mergeable === 'CONFLICTING' ? 'conflict'
      : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : undefined,
    draft: pr.isDraft,
    updatedAt: pr.updatedAt,
    mr: {
      github: { id: pr.id, headOid: pr.headRefOid, viewerDidAuthor: pr.viewerDidAuthor },
      host: new URL(pr.url).host,
      projectPath: project,
      iid: String(pr.number),
      sourceBranch: pr.headRefName,
      targetBranch: pr.baseRefName,
      authorUsername: pr.author?.login,
      approvedByMe: approved.some(r => r.viewerDidAuthor),
      approvals: approved.length,
      pipeline: checks === 'FAILURE' || checks === 'ERROR' ? 'failed' : checks?.toLowerCase(),
      additions: pr.additions,
      deletions: pr.deletions,
      files: pr.changedFiles,
      comments: pr.totalCommentsCount,
    },
  };
}

export async function githubPullRequests(gh: GhRunner, limit = 50) {
  const data = await graphql<Search>(gh, pullRequests, { limit });
  if (!data.viewer?.login) throw new Error('GitHub did not return the signed-in user.');
  const items = tabs.flatMap(kind => {
    const nodes = data[kind]?.nodes;
    if (!Array.isArray(nodes)) throw new Error('GitHub did not return the pull request list.');
    return nodes.flatMap(pr => pr?.__typename === 'PullRequest' && pr.state === 'OPEN' ? [mapPullRequest(pr, kind)] : []);
  });
  return { viewer: data.viewer, items };
}

const inspect = `query BeforeApproval($id: ID!) {
  viewer { login }
  node(id: $id) { ... on PullRequest { state isDraft viewerDidAuthor headRefOid url } }
}`;

const approve = `mutation ApprovePullRequest($id: ID!, $head: GitObjectID!) {
  addPullRequestReview(input: {pullRequestId: $id, commitOID: $head, event: APPROVE}) {
    pullRequestReview { state }
  }
}`;

// The confirmation is for this account and revision, even if the queue refreshes mid-click.
export async function approveGithubPullRequest(gh: GhRunner, item: WorkItem, viewer: GithubUser | undefined, head: string | undefined) {
  const pr = item.mr?.github;
  if (!pr || item.kind !== 'review' || item.draft || pr.viewerDidAuthor || !head || pr.headOid !== head)
    throw Object.assign(new Error('Refresh Pull Requests and select a reviewable revision.'), { statusCode: 409 });
  if (item.mr?.approvedByMe) return;
  const { id } = pr;
  const current = await graphql<{ viewer: GithubUser; node: PullRequest | null }>(gh, inspect, { id });
  const node = current.node;
  if (current.viewer.login !== viewer?.login || !node || node.url !== item.url || node.state !== 'OPEN' ||
      node.isDraft || node.viewerDidAuthor || node.headRefOid !== head)
    throw Object.assign(new Error('The pull request or GitHub account changed. Refresh and review again.'), { statusCode: 409 });
  const result = await graphql<{ addPullRequestReview: { pullRequestReview: { state: string } } }>(gh, approve, { id, head });
  if (result.addPullRequestReview?.pullRequestReview?.state !== 'APPROVED')
    throw new Error('GitHub did not confirm the approval.');
}
