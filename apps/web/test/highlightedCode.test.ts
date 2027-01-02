import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sessionFiles } from '../src/api.ts';
import HighlightedCode from '../src/components/HighlightedCode.tsx';
import { MarkdownView } from '../src/components/MarkdownView.tsx';

const render = (code: string, language?: string) =>
  renderToStaticMarkup(createElement(HighlightedCode, { code, language }));
const plain = (html: string) => html.replace(/<[^>]+>/g, '');

test('session code is coloured by token without changing its text or injecting markup', () => {
  const code = '// Who the crew seats.\nfunction builder(plan: RecordData) {\n  return seat("<script>", 3);\n}';
  const html = render(code, 'ts');
  assert.match(html, /<span class="hljs-comment">\/\/ Who the crew seats\.<\/span>/);
  assert.match(html, /<span class="hljs-keyword">function<\/span>/);
  assert.match(html, /<span class="hljs-title function_">builder<\/span>/);
  assert.match(html, /<span class="hljs-title class_">RecordData<\/span>/);
  assert.match(html, /<span class="hljs-string">&quot;&lt;script&gt;&quot;<\/span>/);
  assert.match(html, /<span class="hljs-number">3<\/span>/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(plain(html), plain(renderToStaticMarkup(createElement('code', null, code))));
});

test('the fence names agents write resolve to a grammar', () => {
  const samples: Record<string, string> = {
    ts: 'const a = 1;', typescript: 'const a = 1;', tsx: 'const a = <b />;', TS: 'const a = 1;',
    js: 'const a = 1;', jsx: 'const a = <b />;', json: '{"a": 1}', jsonc: '{"a": 1} // note',
    bash: 'echo "$HOME"', sh: 'echo "$HOME"', zsh: 'echo "$HOME"', console: '$ npm test',
    diff: '-old\n+new', patch: '-old\n+new', python: 'def run(): pass', py: 'def run(): pass',
    go: 'func main() {}', rust: 'fn main() {}', rs: 'fn main() {}', swift: 'let a = 1',
    kotlin: 'val a = 1', java: 'class A {}', c: 'int main() { return 0; }', cpp: 'int main() { return 0; }',
    sql: 'SELECT 1', yaml: 'a: 1', yml: 'a: 1', toml: 'a = 1', env: 'PORT=4310',
    html: '<p class="a">b</p>', xml: '<a b="c" />', css: 'a { color: red; }', scss: 'a { color: red; }',
    markdown: '# Title', md: '# Title', graphql: 'query { a }', ruby: 'def run; end', php: '<?php echo 1;',
  };
  for (const [language, code] of Object.entries(samples)) {
    const html = render(code, language);
    assert.match(html, /<span class="hljs-/, language);
    assert.equal(plain(html), plain(renderToStaticMarkup(createElement('code', null, code))), language);
  }
});

test('code that is still streaming keeps every character at each step', () => {
  const samples: Record<string, string> = {
    ts: 'const label = `retry ${plan.id}: ${crashed ? \'crash\' : "fail"}`; /* note */\nreturn { pattern: /^fix\\/\\w+$/i };',
    bash: 'SHA="$(git rev-parse --short HEAD)"\nfor f in dist/*.js; do echo "${f##*/}"; done # all',
    html: '<div class="card"><!-- note --><style>a { color: red; }</style><script>let a = "b";</script></div>',
    python: 'def run(self) -> bool:\n    """One turn."""\n    return f"{self.attempts!r}"',
  };
  for (const [language, code] of Object.entries(samples)) {
    for (let end = 1; end <= code.length; end++) {
      const partial = code.slice(0, end);
      assert.equal(
        plain(render(partial, language)),
        plain(renderToStaticMarkup(createElement('code', null, partial))),
        language + ' at ' + end,
      );
    }
  }
});

test('unlabelled, unfamiliar and oversized code stays readable as plain text', () => {
  assert.equal(render('const a = 1 < 2;'), 'const a = 1 &lt; 2;');
  assert.equal(render('const a = 1;', 'Pasted text 1'), 'const a = 1;');
  assert.equal(render('const a = 1;', 'constructor'), 'const a = 1;');
  assert.equal(render('plain output', 'text'), 'plain output');
  assert.doesNotMatch(render('const a = 1;\n'.repeat(6000), 'ts'), /<span/);
});

test('a transcript code block keeps its label, copy control and code while the highlighter loads', () => {
  const html = renderToStaticMarkup(createElement(MarkdownView, {
    source: sessionFiles('session'),
    content: 'new helpers:\n\n```ts\nconst html = "<script>";\n```\n\n```\nplain\noutput\n```\n\nand `inline`',
  }));
  assert.match(html, /<span class="mono">ts<\/span>/);
  assert.equal(html.match(/class="md-copy-btn"/g)?.length, 2);
  assert.match(html, /<code class="mono">const html = &quot;&lt;script&gt;&quot;;<\/code>/);
  assert.match(html, /<code class="mono">plain\noutput<\/code>/);
  assert.match(html, /<code class="md-inline-code mono">inline<\/code>/);
  assert.doesNotMatch(html, /<script>/);
});
