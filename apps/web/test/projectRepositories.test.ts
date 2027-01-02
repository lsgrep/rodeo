import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectVcs } from '@rodeo/protocol';
import { ProjectRepositories } from '../src/components/ProjectRepositories.tsx';

function render(repos: string[], vcs?: ProjectVcs) {
  return renderToStaticMarkup(createElement(ProjectRepositories, { repos, vcs }));
}

test('repository details show just the linked remote and branch, even when a commit is available', () => {
  const html = render(['/cli', '/web', '/lib'], {
    '/cli': {
      kind: 'git', branch: 'main', commit: '1234abcd',
      remote: { name: 'origin', webUrl: 'https://github.com/team/cli' },
    },
    '/lib': { kind: 'git', commit: 'abcdef12' },
    '/web': {
      kind: 'git', branch: 'feature/signup', commit: '11223344',
      remote: { name: 'origin', webUrl: 'https://gitlab.example/group/sub/web' },
    },
  });
  assert.match(html, /href="https:\/\/gitlab.example\/group\/sub\/web".*rel="noopener noreferrer"/);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(text, /\/cli github\.com\/team\/cli main/);
  assert.match(text, /\/web gitlab\.example\/group\/sub\/web feature\/signup/);
  assert.match(text, /\/lib No remote Detached HEAD/);
  assert.doesNotMatch(text, /\b(VCS|Git|1234abcd|11223344|abcdef12)\b/);
});

test('VCS field distinguishes loading, non-Git folders and missing checkouts', () => {
  assert.match(render(['/web']), /Checking/);
  const html = render(['/notes', '/missing'], { '/notes': { kind: 'none' }, '/missing': { kind: 'unavailable' } });
  assert.match(html, /No Git repository.*Unavailable/);
  assert.doesNotMatch(html, /href=/);
});
