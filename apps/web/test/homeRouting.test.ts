import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HomePage } from '../src/components/HomePage.tsx';
import { demoClip, demoPoster, sitePaths } from '../src/siteLinks.ts';
import {
  arenaHref,
  machineId,
  isArenaPathname,
  isWorkspaceHash,
  resolveSurfaceRoute,
  shouldInterceptNavigation,
} from '../src/routing.ts';

test('home and /arena routing preserves home section anchors and redirects legacy /dashboard and workspace hashes', () => {
  assert.deepEqual(resolveSurfaceRoute('/', '', ''), { surface: 'home' });
  assert.equal(resolveSurfaceRoute('/', '', '#philosophy').surface, 'home');
  assert.equal(resolveSurfaceRoute('/', '', '#comparison').surface, 'home');
  assert.equal(resolveSurfaceRoute('/', '', '#approaches').surface, 'home');
  assert.equal(resolveSurfaceRoute('/', '', '#orchestration').surface, 'home');
  assert.equal(resolveSurfaceRoute('/', '', '#horizon').surface, 'home');

  assert.deepEqual(resolveSurfaceRoute('/arena', '', ''), { surface: 'arena' });
  assert.deepEqual(resolveSurfaceRoute('/arena/', '', '#goals/g-1'), { surface: 'arena' });
  assert.equal(isArenaPathname('/arena'), true);
  assert.equal(isArenaPathname('/arena/'), true);
  assert.equal(isArenaPathname('/'), false);

  // Legacy /dashboard links redirect seamlessly to /arena
  assert.deepEqual(resolveSurfaceRoute('/dashboard', '', ''), {
    surface: 'arena',
    redirectUrl: '/arena',
  });
  assert.deepEqual(resolveSurfaceRoute('/dashboard/', '?p=1', '#runs/r-9'), {
    surface: 'arena',
    redirectUrl: '/arena?p=1#runs/r-9',
  });

  for (const legacyHash of [
    '#inbox',
    '#goals',
    '#goals/goal-1/engine/run-2',
    '#problems/prob-1',
    '#actions/act-1',
    '#results/act-1/res-2',
    '#pipelines',
    '#pipelines/pipe-1',
    '#routines',
    '#runs/solo-42',
    '#checks',
    '#projects',
    '#system',
    '#usage',
    '#token-usage',
    '#integrations',
    '#upgrades',
    '#logs',
    '#gitlab',
    '#github-pr',
    '#github',
    '#jira',
  ]) {
    assert.equal(isWorkspaceHash(legacyHash), true, `expected ${legacyHash} to be recognized as workspace hash`);
    assert.deepEqual(resolveSurfaceRoute('/', '?from=doc', legacyHash), {
      surface: 'arena',
      redirectUrl: `/arena?from=doc${legacyHash}`,
    });
  }

  assert.equal(arenaHref(), '/arena');
  assert.equal(arenaHref('#goals'), '/arena#goals');
  assert.equal(arenaHref('runs/r1'), '/arena#runs/r1');
});

test('SPA click interception respects modifier keys and non-primary mouse buttons', () => {
  assert.equal(shouldInterceptNavigation({ button: 0 }), true);
  assert.equal(shouldInterceptNavigation({ button: 1 }), false);
  assert.equal(shouldInterceptNavigation({ button: 0, metaKey: true }), false);
  assert.equal(shouldInterceptNavigation({ button: 0, ctrlKey: true }), false);
  assert.equal(shouldInterceptNavigation({ button: 0, shiftKey: true }), false);
  assert.equal(shouldInterceptNavigation({ button: 0, altKey: true }), false);
  assert.equal(shouldInterceptNavigation({ button: 0, defaultPrevented: true }), false);
});

test('HomePage links to desktop releases and both CLI install guides and shows demos without monetization surfaces', () => {
  const html = renderToStaticMarkup(React.createElement(HomePage));
  assert.match(html, /https:\/\/github\.com\/lsgrep\/rodeo\/releases\/latest/);
  assert.ok(html.includes('href="https://www.npmjs.com/package/rdo.run"'));
  assert.ok(html.includes('npm install -g rdo.run'));
  for (const section of ['npm', 'source']) {
    assert.ok(html.includes(`href="https://rdo.run/docs/cli/#${section}"`));
  }
  assert.doesNotMatch(html, /rdo\.run\.tgz/);
  assert.doesNotMatch(html, /Enter Arena|href="\/arena|googletagmanager/);
  assert.match(html, /Workspace demos/);
  for (const path of Object.values(sitePaths)) {
    assert.ok(html.includes(`href="https://rdo.run${path}"`), path);
    assert.ok(!html.includes(`href="${path}"`), path);
  }
  assert.equal(html.match(/<details>/g)?.length, 6);
  assert.match(html, /Pipeline editor/);
  assert.match(html, /<h1>Ship at scale<br\/><span>with agents\.<\/span><\/h1>/);
  assert.match(html, /class="hero-e2e-badge" href="https:\/\/rdo\.run\/remote-access\/"/);
  assert.match(html, /<p class="home-lead">Coordinate coding agents locally.*end-to-end encrypted remote access\.<\/p>/);
  assert.ok(html.includes(`src="${demoPoster('workspace')}"`));
  for (const id of ['workspace', 'quick-launch', 'pipeline', 'search', 'handoff', 'review']) {
    assert.ok(html.includes(`href="${demoClip(id)}"`), id);
  }
  assert.match(html, /All work.*problems, actions and results/);
  assert.match(html, /rodeo connect/);
  assert.doesNotMatch(html, /Task Master|swarms|E2EE|Continue with GitHub/i);
  assert.match(html, /Blind cross-vendor judging &amp; hybrid synthesis/);
  assert.match(html, /Setup requirements/);
  assert.doesNotMatch(html, /Pricing|Add-on|Pro Builder|License Key|\$\d/);
});

test('remote workspaces select the Mac by hostname and share local arena paths', () => {
  for (const id of ['cedar-ridge', 'silver-mesa-2', '12345678-1234-4abc-9876-123456789abc']) {
    const url = new URL(arenaHref('runs/r1'), 'https://' + id + '.remote.rdo.run');
    assert.equal(machineId(url.hostname), id);
    assert.equal(url.href, 'https://' + id + '.remote.rdo.run/arena#runs/r1');
    assert.deepEqual(resolveSurfaceRoute(url.pathname, url.search, url.hash), { surface: 'arena' });
  }
  for (const host of ['localhost', '127.0.0.1', 'remote.rdo.run', 'mac.remote.rdo.run.example', 'a.b.remote.rdo.run']) {
    assert.equal(machineId(host), undefined);
  }
});
