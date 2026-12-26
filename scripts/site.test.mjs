import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fonts, themes } from '../apps/web/src/theme.ts';

const read = (file) => readFileSync('dist/site/' + file, 'utf8');
const html = read('index.html');

test('the public homepage links to desktop releases and the npm CLI without local workspace routes', () => {
  assert.ok(html.includes('href="https://github.com/lsgrep/rodeo/releases/latest"'));
  assert.ok(html.includes('href="https://www.npmjs.com/package/rdo.run"'));
  assert.ok(html.includes('npm install -g rdo.run'));
  assert.ok(html.includes('href="https://github.com/lsgrep/rodeo#install-from-source"'));
  assert.doesNotMatch(html, /rdo\.run\.tgz/);
  assert.doesNotMatch(html, /href="(?:\/arena|\/api\/|http:\/\/127\.0\.0\.1)/);
});

test('the static site restores appearance before styling and ships every theme and font', () => {
  assert.match(html, /data-theme="obsidian" data-font="geist"/);
  const init = html.match(/src="\/(init-\w+\.js)".*href="\/(site-\w+\.css)"/s);
  const appearance = html.match(/id="appearance".*src="\/(appearance-\w+\.js)"/s);
  assert.ok(init && appearance);
  assert.match(read(init[1]), /rodeo\.theme/);
  const css = read(init[2]);
  const controls = read(appearance[1]);
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /\.ui-positioner\{[^}]*z-index:\s*[1-9]/);
  for (const [kind, options] of [['theme', themes], ['font', fonts]]) {
    for (const { id, name } of options) {
      assert.ok(css.includes(`[data-${kind}=${id}]`) || css.includes(`[data-${kind}="${id}"]`), id);
      assert.ok(controls.includes(name), name);
    }
  }
  const paths = new Set(Array.from(css.matchAll(/url\(["']?(\/fonts\/[^"')]+\.woff2)/g), (m) => m[1]));
  assert.ok(paths.size > 0);
  for (const path of paths) {
    assert.deepEqual(readFileSync('dist/site' + path), readFileSync('apps/web/public' + path), path);
  }
});

test('the interactive showcase ships 2x Retina dark and light product UI captures without low-res videos', () => {
  assert.doesNotMatch(html, /<video\b|\.mp4\b/);
  for (const slug of ['goal-canvas', 'quick-launch', 'pipeline-strategy', 'run-review']) {
    assert.ok(html.includes(`data-shot="/demos/${slug}-dark.webp"`));
    for (const variant of ['dark', 'light']) {
      const file = `demos/${slug}-${variant}.webp`;
      assert.ok(existsSync('dist/site/' + file), `expected ${file}`);
      assert.ok(readFileSync('dist/site/' + file).length > 10000, `expected non-empty ${file}`);
    }
  }
  assert.ok(html.includes('/demos/goal-canvas-dark.webp'));
  assert.ok(html.includes('/demos/goal-canvas-light.webp'));
  for (const stage of ['Goal runs', 'Quick Launch', 'Pipeline editor', 'Remote review']) {
    assert.ok(html.includes(stage), `expected product stage ${stage}`);
  }
  for (const approach of ['Independent levers', 'Bottleneck analysis', 'Root-cause diagnosis']) {
    assert.ok(html.includes(approach + '</h3>'), `expected goal approach ${approach}`);
  }
  for (const gear of ['Map the goal', 'Falsify Rivals', 'Choose a test', 'Attribute &amp; Shift']) {
    assert.ok(html.includes(gear), `expected epistemic gear ${gear}`);
  }
});

test('the homepage distinguishes macOS and Linux support from the Apple Silicon requirement for Goals', () => {
  assert.match(html, /<p class="home-lead">[^<]*macOS or Linux/);
  assert.match(html, /Goals and investigations[^<]*Apple Silicon Mac with Apple Container/);
  assert.doesNotMatch(html, /\b(?:connected|online|this|your) Mac\b/i);
});

test('the homepage explains optional browser access to a connected computer', () => {
  assert.match(html, /No Rodeo account needed/);
  assert.match(html, /Access your workspace from anywhere/);
  for (const command of ['login', 'connect', 'status', 'disconnect']) {
    assert.ok(html.includes(`<code>rodeo ${command}</code>`));
  }
  assert.match(html, /href="https:\/\/rdo\.run\/dashboard"/);
  assert.match(html, /awake and online/);
  assert.match(html, /gateway can read sessions/);
  assert.doesNotMatch(html, /E2EE|Upcoming|Task Master|swarms|playbook|Query History/i);
});

test('workflow examples are available without JavaScript on the public homepage', () => {
  for (const name of ['Session search', 'Agent handoffs', 'Pipeline editor', 'Routines', 'Saved checks', 'System Upgrades']) {
    assert.ok(html.includes(name + '</h3>'));
  }
  assert.equal(html.match(/<details>/g)?.length, 6);
  assert.match(html, /@run.*@pipeline/);
});

test('the homepage presents the outcome thesis and full comparison matrix without JavaScript', () => {
  assert.match(html, /<title>Rodeo — Run coding agents side by side<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]*macOS or Linux[^"]*pipelines[^"]*browser/);
  assert.ok(html.includes('Why did one order trigger two charges?'));
  for (const col of ['Provider Apps', 'IDE &amp; Forge Suites', 'OSS Launchers', 'Analytics Agents']) {
    assert.ok(html.includes(col), `expected comparison column ${col}`);
  }
  for (const row of [
    'Parallel isolated Git worktrees',
    'Blind cross-vendor judging &amp; hybrid synthesis',
    'Product &amp; infra evidence with independent verifier',
    'Hard gate blocking agent self-reported metrics',
    'Post-release Goal → Action → Result loop',
    'Remote access to active work',
  ]) {
    assert.ok(html.includes(row), `expected comparison row ${row}`);
  }
  assert.ok(html.includes('CHOOSE RODEO WHEN'));
  assert.ok(html.includes('Setup requirements'));
});

test('the shared auth origin has no analytics tags', () => {
  for (const page of [html, read('404.html')]) assert.doesNotMatch(page, /googletagmanager|google-analytics/);
});

test('sign-in pages ship without analytics and the homepage offers GitHub sign-in', () => {
  assert.ok(!existsSync('dist/site/_headers'), 'the static build leaves headers to the host');
  for (const [file, script] of [['auth/callback/index.html', 'callback'], ['dashboard/index.html', 'dashboard']]) {
    const page = read(file);
    assert.match(page, /<meta name="robots" content="noindex"\/>/, file);
    assert.doesNotMatch(page, /googletagmanager/, file);
    assert.match(page, /<div id="root"><\/div>/, file);
    const src = page.match(new RegExp(`src="/(${script}-\\w+\\.js)"`));
    assert.ok(src, `${file} loads its ${script} bundle`);
    assert.ok(existsSync('dist/site/' + src[1]));
  }
  assert.match(html, /<div id="account"><\/div>/);
  const appearance = read(html.match(/src="\/(appearance-\w+\.js)"/)[1]);
  assert.ok(appearance.includes('Continue with GitHub'));
});
