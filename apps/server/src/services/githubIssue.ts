import { isGithubProgressLabel, type GithubUser } from '@rodeo/protocol';
import { graphql, type GhRunner } from './githubGraphql.js';

type Label = { id: string; name: string };
type User = GithubUser & { id: string };
type Issue = {
  __typename: string;
  state: string;
  number: number;
  viewerCanAssign: boolean;
  viewerCanLabel: boolean;
  assignees: { nodes: User[] };
  labels: { nodes: Label[] };
  repository: { id: string; nameWithOwner: string; labels: { nodes: Label[] } };
};

function isProgressLabel(label: Label) {
  return isGithubProgressLabel(label.name);
}

const inspectIssue = `query IssueForLaunch($issue: ID!) {
  viewer { id login avatarUrl(size: 64) }
  node(id: $issue) {
    __typename
    ... on Issue {
      number state viewerCanAssign viewerCanLabel
      assignees(first: 100) { nodes { id login avatarUrl(size: 64) } }
      labels(first: 100) { nodes { id name } }
      repository {
        id nameWithOwner
        labels(first: 100, query: "progress") { nodes { id name } }
      }
    }
  }
}`;

const createLabel = `mutation CreateProgressLabel($repo: ID!) {
  createLabel(input: {repositoryId: $repo, name: "in progress", color: "1D76DB"}) {
    label { id name }
  }
}`;

// Both mutations are additive. Never write back a possibly stale list of collaborators or labels.
const markStarted = `mutation StartIssue($issue: ID!, $user: ID!, $label: ID!, $assign: Boolean!, $tag: Boolean!) {
  addAssigneesToAssignable(input: {assignableId: $issue, assigneeIds: [$user]}) @include(if: $assign) {
    assignable { ... on Issue { assignees(first: 100) { nodes { id login avatarUrl(size: 64) } } } }
  }
  addLabelsToLabelable(input: {labelableId: $issue, labelIds: [$label]}) @include(if: $tag) {
    labelable { ... on Issue { labels(first: 100) { nodes { id name } } } }
  }
}`;

function profile({ login, avatarUrl }: User): GithubUser {
  return { login, avatarUrl };
}

export async function markGithubIssueStarted(
  gh: GhRunner, item: { id: string; reference: string }, retry = true
): Promise<{ viewer: GithubUser; assignees: GithubUser[]; labels: string[] }> {
  const issue = item.id.slice('github-'.length);
  const { viewer, node } = await graphql<{ viewer: User; node: Issue | null }>(gh, inspectIssue, { issue });
  if (node?.__typename !== 'Issue' || node.state !== 'OPEN' ||
      (node.repository.nameWithOwner + '#' + node.number).toLowerCase() !== item.reference.toLowerCase()) {
    throw new Error('The issue is closed, moved or unavailable. Refresh GitHub Issues.');
  }

  const assign = !node.assignees.nodes.some(user => user.id === viewer.id);
  const applied = node.labels.nodes.find(isProgressLabel);
  if ((assign && !node.viewerCanAssign) || (!applied && !node.viewerCanLabel)) {
    throw new Error('The signed-in GitHub account needs permission to assign and label this issue.');
  }
  if (!assign && applied) return {
    viewer: profile(viewer), assignees: node.assignees.nodes.map(profile), labels: node.labels.nodes.map(l => l.name),
  };

  let label = applied ?? node.repository.labels.nodes.find(isProgressLabel);
  if (!label) {
    try {
      const created = await graphql<{ createLabel: { label: Label } }>(gh, createLabel, { repo: node.repository.id });
      label = created.createLabel?.label;
      if (!label?.id) throw new Error('GitHub did not confirm creation of the progress label.');
    } catch (error) {
      // Two different issues in the same repository can start at the same time.
      if (retry && error instanceof Error && /already[_ ]exists|already (?:been )?taken/i.test(error.message))
        return markGithubIssueStarted(gh, item, false);
      throw error;
    }
  }
  const result = await graphql<{
    addAssigneesToAssignable?: { assignable: Pick<Issue, 'assignees'> };
    addLabelsToLabelable?: { labelable: Pick<Issue, 'labels'> };
  }>(gh, markStarted, { issue, user: viewer.id, label: label.id, assign, tag: !applied });

  const users = assign ? result.addAssigneesToAssignable?.assignable?.assignees.nodes : node.assignees.nodes;
  const labels = applied ? node.labels.nodes : result.addLabelsToLabelable?.labelable?.labels.nodes;
  if (!users?.some(user => user.id === viewer.id) || !labels?.some(isProgressLabel))
    throw new Error('GitHub did not confirm both the assignment and progress label.');
  return { viewer: profile(viewer), assignees: users.map(profile), labels: labels.map(l => l.name) };
}
