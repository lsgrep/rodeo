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

});

test('the static site restores appearance before styling and ships every theme and font', () => {
  assert.match(html, /data-theme="daylight" data-font="geist"/);
  const init = html.match(/src="\/(init-\w+\.js)".*href="\/(site-\w+\.css)"/s);
  const appearance = html.match(/id="appearance".*src="\/(appearance-\w+\.js)"/s);
  assert.ok(init && appearance);
  assert.match(read(init[1]), /rodeo\.theme/);
  const css = read(init[2]);
  const controls = read(appearance[1]);
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /\.appearance-portal\{[^}]*z-index:\s*[1-9]/);
  for (const [kind, options] of [['theme', themes], ['font', fonts]]) {
    for (const { id, name } of options) {
      assert.ok(css.includes(`[data-${kind}=${id}]`) || css.includes(`[data-${kind}="${id}"]`), id);
      assert.ok(controls.includes(name), name);
    }
  }
  const paths = new Set(Array.from(css.matchAll(/url\(["']?(\/fonts\/[^"')]+\.woff2)/g), m => m[1]));
  assert.ok(paths.size > 0);
  for (const path of paths) {
    assert.deepEqual(readFileSync('dist/site' + path), readFileSync('apps/web/public' + path), path);
  }
});

test('the public tour ships its self-hosted videos and poster', () => {
  assert.match(read('_headers'), /media-src 'self'/);
  const clips = [...html.matchAll(/data-video="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(clips).size, 3);
  assert.ok(html.includes('src="' + clips[0] + '"'));
  for (const path of [...clips, '/demos/preview.jpg']) {
    assert.ok(readFileSync('dist/site' + path).length > 0);
  }
});

test('workflow examples are available without JavaScript on the public homepage', () => {
  for (const name of ['Session search', 'Agent handoffs', 'Automatic pipelines', 'Routines', 'Saved checks', 'System Upgrades']) {
    assert.ok(html.includes(name + '</h3>'));
  }
  assert.equal(html.match(/<details>/g)?.length, 6);
  assert.match(html, /@run.*@pipeline/);
});

test('the public site initializes analytics and loads one async GTM container', () => {
  const tag = 'https://www.googletagmanager.com/gtm.js?id=GTM-TXQ3KMBC';
  for (const page of [html, read('404.html')]) {
    const init = page.match(/src="\/(init-\w+\.js)"/)[1];
    assert.match(read(init), /dataLayer/);
    assert.match(read(init), /gtag\("js",new Date/);
    assert.equal(page.split(tag).length, 2);
    assert.match(page.match(/<script[^>]+gtm\.js[^>]+>/)[0], / async/);
  }
  const headers = read('_headers');
  assert.ok(headers.includes("script-src 'self' https://www.googletagmanager.com;"));
  assert.match(headers, /connect-src [^;]*google-analytics\.com/);
});
