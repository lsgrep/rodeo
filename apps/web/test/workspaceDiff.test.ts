import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GitDiffSummary } from '@rodeo/protocol';
import { DiffViewer } from '../src/components/WorkspaceDiff.tsx';

function render(opts: Partial<GitDiffSummary>) {
  const diff: GitDiffSummary = {
    repoPath: '/test',
    branch: 'main',
    baseBranch: 'main',
    isGitRepo: true,
    files: [],
    rawDiff: '',
    diffStat: 'Clean',
    ...opts,
  };
  return renderToStaticMarkup(createElement(DiffViewer, { diff }));
}

const binary = {
  path: 'a.xcuserstate',
  status: 'M',
  binary: true,
  patchIndex: 0,
  additions: 0,
  deletions: 0,
};
const untracked = { path: 'new directory/', status: '??', additions: 0, deletions: 0 };
const patch = 'diff --git a/a.xcuserstate b/a.xcuserstate\nBinary files differ\n';

test('diff distinguishes binary, directory, unavailable, clean, and truncated workspaces', () => {
  assert.match(render({ files: [binary, untracked], rawDiff: patch }), /Binary file changed/);
  assert.match(render({ files: [untracked] }), /Untracked directory/);
  assert.match(render({ error: 'Git unavailable' }), /Git unavailable/);
  assert.match(render({}), /Working tree clean/);
  assert.match(
    render({ files: [{ ...binary, binary: false }], truncated: true }),
    /Preview limit reached/
  );
});

test('diff opens the text patch first, with line numbers and separate old and new lines', () => {
  const html = render({
    files: [
      binary,
      untracked,
      { path: 'a/b.ts', status: 'M', patchIndex: 1, additions: 1, deletions: 1 },
    ],
    rawDiff: patch + 'diff --git a/a/b.ts b/a/b.ts\n@@ -11 +12 @@\n-old\n+new\n',
  });
  assert.match(html, /title="a\/b.ts" aria-current="true"/);
  assert.match(html, /data-sign="-"[^>]*><span aria-hidden="true">11/);
  assert.match(html, /data-sign="\+"[^>]*>.*?>12<\/span>/);
  assert.doesNotMatch(html, /Binary files differ/);
});
