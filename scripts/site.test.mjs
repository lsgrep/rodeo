import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fonts, themes } from '../apps/web/src/theme.ts';

const read = file => readFileSync('dist/site/' + file, 'utf8');
const html = read('index.html');

test('the public homepage offers the documented npm command and keeps the dashboard local', () => {
  const command = readFileSync('README.md', 'utf8').match(/^npx \S+ start$/m)?.[0];
  assert.ok(command);
  assert.ok(html.includes(`<code id="commands">${command}</code>`));
  assert.doesNotMatch(html, /href="(?:\/arena|\/api\/|http:\/\/127\.0\.0\.1)/);
  assert.match(read('_headers'), /connect-src 'none'/);
});

test('the static site restores appearance before styling and ships every theme and font', () => {
  assert.match(html, /src="\/init\.js".*href="\/site\.css"/s);
  assert.match(html, /id="appearance".*src="\/appearance\.js"/s);
  const css = read('site.css');
  const controls = read('appearance.js');
  for (const [kind, options] of [['theme', themes], ['font', fonts]]) {
    for (const { id, name } of options) {
      assert.ok(css.includes(`[data-${kind}="${id}"]`), id);
      assert.ok(controls.includes(name), name);
    }
  }
  const paths = new Set(Array.from(css.matchAll(/url\(["']?(\/fonts\/[^"')]+\.woff2)/g), m => m[1]));
  assert.ok(paths.size > 0);
  for (const path of paths) {
    assert.deepEqual(readFileSync('dist/site' + path), readFileSync('apps/web/public' + path), path);
  }
});
