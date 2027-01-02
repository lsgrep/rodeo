import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import { parseFragment } from 'parse5';
import { createHash } from 'node:crypto';
import { api, MissingApiRoute, pipelineFiles, sessionFiles, type WorkspaceFile } from '../src/api.ts';
import { FileMedia } from '../src/components/FileMedia.tsx';
import { FileTextPreview } from '../src/components/FilePreviewDrawer.tsx';
import { FilePreviewError } from '../src/components/FilePreviewError.tsx';
import { fileLink } from '../src/components/fileLinks.ts';
import HtmlFrame from '../src/components/HtmlFrame.tsx';
import { MarkdownView } from '../src/components/MarkdownView.tsx';
import PreviewCode from '../src/components/PreviewCode.tsx';

test('older hosts explain the restart without retrying a remote link as a raw path', async t => {
  const path = './docs/hosting/plan.md';
  const key = createHash('sha256').update(path).digest('hex');
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(url);
    assert.deepEqual(JSON.parse(String(init.body)), { key });
    return Response.json({ message: `Route POST:${url} not found`, error: 'Not Found', statusCode: 404 },
      { status: 404 });
  });
  for (const source of [sessionFiles('one'), pipelineFiles('two', 'task')]) {
    await assert.rejects(api.getWorkspaceFile(source, path), (error: Error) => {
      assert.ok(error instanceof MissingApiRoute);
      const html = renderToStaticMarkup(createElement(FilePreviewError, { error, retry() {} }));
      assert.match(html, /restart Rodeo/);
      assert.match(html, /Retry preview/);
      assert.doesNotMatch(html, /Route POST|\/api\//);
      return true;
    });
  }
  assert.deepEqual(requests, ['/api/sessions/one/files/resolve', '/api/pipelines/two/tasks/task/files/resolve']);
});

test('a missing file on a current host does not ask for a restart', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/resolve')
    ? Response.json({ id: 'ref' })
    : Response.json({ message: 'File not found. It may have moved or been deleted.' }, { status: 404 }));
  await assert.rejects(api.getWorkspaceFile(sessionFiles('one'), 'missing.md'), (error: Error) => {
    const html = renderToStaticMarkup(createElement(FilePreviewError, { error, retry() {} }));
    assert.match(html, /File not found/);
    assert.doesNotMatch(html, /restart Rodeo/);
    return true;
  });
});

test('file URLs, relative links and line suffixes are resolved before requesting the file', () => {
  assert.deepEqual(fileLink('file:///repo/docs/Team%20%231.md#next-steps'), {
    path: '/repo/docs/Team #1.md', heading: 'next-steps',
  });
  assert.deepEqual(fileLink('file://localhost/repo/main.ts:42:3'), { path: '/repo/main.ts', line: 42 });
  assert.deepEqual(fileLink('app.ts:12'), { path: 'app.ts', line: 12 });
  assert.deepEqual(fileLink('../src/x.ts#L7-L10', '/repo/docs/start.md'), {
    path: '/repo/docs/../src/x.ts', line: 7, endLine: 10,
  });
  assert.deepEqual(fileLink('#L3C4', 'docs/guide.md'), { path: 'docs/guide.md', line: 3 });
  assert.deepEqual(fileLink('README.md#overview', 'docs/index.md'), { path: 'docs/README.md', heading: 'overview' });
  for (const href of ['#heading', '?page=2', '/arena#runs/abc', '/#goals/1', '/dashboard', '//cdn.test/a.md', 'https://example.com/a.md', 'mailto:a@b.test',
    'file://host/test', 'javascript:alert(1)', 'data:text/plain,foo', 'broken%ab', 'a%00b'])
    assert.equal(fileLink(href), undefined, href);
});

test('remote previews use scoped media URLs and native playback controls without exposing workspace paths', () => {
  const file = { id: 'ref', snapshots: [], canManage: false, content: '', binary: true, truncated: false };
  const video = renderToStaticMarkup(createElement(FileMedia, {
    source: sessionFiles('one'), retry() {},
    file: { ...file, path: 'edits/Rodeo-From-My-iPhone.mp4', mediaType: 'video/mp4' },
  }));
  assert.match(video, /<video src="\/api\/sessions\/one\/files\/ref\/media"/);
  assert.match(video, /aria-label="Rodeo-From-My-iPhone.mp4"/);
  assert.match(video, /controls=""/);
  assert.match(video, /playsInline=""/i);
  assert.doesNotMatch(video, /autoplay|edits\//i);
  const image = renderToStaticMarkup(createElement(FileMedia, {
    source: pipelineFiles('two', 'task'), retry() {},
    file: { ...file, path: 'output/photo.jpg', mediaType: 'image/jpeg' },
  }));
  assert.match(image, /<img src="\/api\/pipelines\/two\/tasks\/task\/files\/ref\/media" alt="photo.jpg"/);
});

test('local images wait for workspace resolution and preserve enclosing links', () => {
  const html = renderToStaticMarkup(createElement(MarkdownView, {
    source: sessionFiles('one'),
    content: '![Footer](.rodeo-previews/footer.png) ![](file:///repo/photo.png) [![Alt](a.png)](guide.md)',
  }));
  assert.match(html, /title="\.rodeo-previews\/footer.png"><span aria-busy="true">Footer/);
  assert.match(html, /title="\/repo\/photo.png"><span aria-busy="true">photo.png/);
  assert.match(html, /title="guide.md"><span aria-busy="true">Alt<\/span>/);
  assert.doesNotMatch(html, /<img/);
});

test('nested Markdown images follow the document path and unsupported formats stay links', () => {
  const html = renderToStaticMarkup(createElement(MarkdownView, {
    source: pipelineFiles('two', 'task'), filePath: 'docs/readme.md', parentId: 'ref',
    content: '![Preview](my%20image.PNG) ![Vector](diagram.svg) ![Remote](//example.org/pixel.png)',
  }));
  assert.match(html, /title="docs\/my image.PNG"><span aria-busy="true">Preview/);
  assert.match(html, /title="docs\/diagram.svg"><span>Vector/);
  assert.equal(html.match(/aria-busy/g)?.length, 1);
  assert.doesNotMatch(html, /<img|example.org/);
});

test('transcript images allow inline/scoped media while turning external URLs into click-to-open links', () => {
  const external = renderToStaticMarkup(createElement(MarkdownView, {
    source: sessionFiles('session'), content: '![example](https://example.com/diagram.png)',
  }));
  assert.doesNotMatch(external, /<img/);
  assert.match(external, /<a href="https:\/\/example\.com\/diagram\.png" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" class="md-link">example<\/a>/i);

  const inline = renderToStaticMarkup(createElement(MarkdownView, {
    source: sessionFiles('session'), content: '![pixel](data:image/gif;base64,R0lGODlhAQABAAAAACw=)',
  }));
  assert.match(inline, /<img src="data:image\/gif;base64,R0lGODlhAQABAAAAACw=" alt="pixel"/);
});

test('workspace Markdown resolves nested links and keeps external links safe', () => {
  const html = renderToStaticMarkup(createElement(MarkdownView, {
    source: sessionFiles('session'),
    filePath: '/repo/docs/start.md',
    content: '# Plan\n\n[Guide](other.md) [top](#plan) [external](https://example.com/a.md) ' +
      '[bad](javascript:alert(1)) ![diagram](https://example.com/pixel.png)\n\n`other.md`',
  }));
  assert.match(html, /<h1>Plan<\/h1>/);
  assert.match(html, /title="\/repo\/docs\/other.md">Guide/);
  assert.match(html, /title="\/repo\/docs\/start.md">top/);
  assert.match(html, /href="https:\/\/example.com\/a.md" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /javascript:|<img|pixel.png/);
  assert.equal(html.match(/aria-haspopup="dialog"/g)?.length, 2);
});

test('source preview numbers and highlights the requested range without injecting markup', () => {
  const html = renderToStaticMarkup(createElement(PreviewCode, {
    path: 'test.ts', line: 2, endLine: 3,
    content: 'const html = "<script>";\r\n\r\nalert(html);\r\n',
  }));
  assert.match(html, /class="keyword">const/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(html.match(/data-line=/g)?.length, 3);
  assert.equal(html.match(/data-selected="true"/g)?.length, 2);
  assert.match(html, /data-line="1" data-selected="false"/);
});

async function textPreview(path: string, changes: Partial<WorkspaceFile> = {}, line?: number) {
  const stream = await renderToReadableStream(createElement(FileTextPreview, {
    file: { path, content: '<h1>Hello</h1>\n<p>World</p>', id: 'file', snapshots: [], canManage: false,
      truncated: false, ...changes },
    target: line ? { path, line } : undefined,
  }));
  await stream.allReady;
  return new Response(stream).text();
}

test('HTML files and saved versions default to preview, with source and copy available', async () => {
  for (const html of [await textPreview('example.html'), await textPreview('docs/INDEX.HTM', { snapshot: 'saved' })]) {
    assert.match(html, /aria-pressed="true"[^>]*>Preview</);
    assert.match(html, /aria-pressed="false"[^>]*>Source</);
    assert.match(html, /aria-label="Expand preview"/);
    assert.match(html, /Copy<\/button>/);
    assert.match(html, /<iframe [^>]*title="HTML preview"/);
    assert.match(html, /&lt;h1&gt;Hello&lt;\/h1&gt;/);
    assert.doesNotMatch(html, /<h1>|file-code/);
  }
});

test('HTML line links open highlighted source and partial or unrelated files never render HTML', async () => {
  const source = await textPreview('report.htm', {}, 2);
  assert.match(source, /aria-pressed="true"[^>]*>Source</);
  assert.match(source, /aria-pressed="false"[^>]*>Preview</);
  assert.match(source, /data-line="2" data-selected="true"/);
  assert.match(source, /class="tag"/);
  assert.doesNotMatch(source, /<iframe|<h1>/);
  const partial = await textPreview('large.html', { truncated: true });
  assert.match(partial, /Preview limited/);
  for (const html of [partial, await textPreview('example.html.txt'), await textPreview('markup.svg')]) {
    assert.doesNotMatch(html, /HTML preview|<iframe|<h1>/);
    assert.match(html, /class="file-code"/);
  }
});

test('HTML preview preserves inline styles and embedded images inside a restricted document', () => {
  const content = `<!doctype html><html lang="fr"><head>
    <meta http-equiv="refresh" content="0;url=/redirect"><base href="/api/">
    <link rel="preconnect" href="https://example.com"><style>p { color: blue }</style>
    </head><body class="page" onload="run()">
    <a href="/leave" ping="/ping">Link</a><img src="data:image/png;base64,AA==" onerror="run()">
    <img src="/api/never" alt="External">
    <script>run()</script><iframe src="/frame"></iframe><p>Bonjour</p></body></html>`;
  const html = renderToStaticMarkup(createElement(HtmlFrame, { content }));
  const { childNodes } = parseFragment(html);
  assert.equal(childNodes.length, 1);
  const frame = childNodes[0];
  assert.ok('tagName' in frame && frame.tagName === 'iframe');
  const attrs = Object.fromEntries(frame.attrs.map(a => [a.name, a.value]));
  assert.equal(attrs.sandbox, '');
  assert.equal(attrs.referrerpolicy, 'no-referrer');
  assert.equal(attrs.src, undefined);
  assert.match(attrs.srcdoc, /<html lang="fr"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
  assert.match(attrs.srcdoc, /base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:/);
  assert.match(attrs.srcdoc, /<style>p { color: blue }<\/style>/);
  assert.match(attrs.srcdoc, /<body class="page">/);
  assert.match(attrs.srcdoc, /<a>Link<\/a><img src="data:image\/png;base64,AA==">/);
  assert.match(attrs.srcdoc, /<img alt="External">/);
  assert.doesNotMatch(attrs.srcdoc, /<script|run\(\)|<iframe|refresh|<base|<link|\/leave|\/ping/i);
});

test('only HTML fences offer a preview, with no frame or active markup in the transcript', () => {
  const content = ['html', 'HTM', 'xml', 'js', 'html5'].map(language =>
    '```' + language + '\n<script>hello()</script>\n```'
  ).join('\n\n');
  const html = renderToStaticMarkup(createElement(MarkdownView, { source: sessionFiles('one'), content }));
  assert.equal(html.match(/aria-label="HTML preview"/g)?.length, 2);
  assert.equal(html.match(/class="md-copy-btn"/g)?.length, 5);
  assert.equal(html.match(/&lt;script&gt;hello\(\)&lt;\/script&gt;/g)?.length, 5);
  assert.doesNotMatch(html, /<iframe|<script|<dialog/);
});
