import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HomePage } from '../src/components/HomePage.tsx';
import { CORE_CAPABILITIES } from '../src/homeCatalog.ts';
import {
  arenaHref,
  isArenaPathname,
  isWorkspaceHash,
  resolveSurfaceRoute,
  shouldInterceptNavigation,
} from '../src/routing.ts';

test('home and /arena routing preserves home section anchors and redirects legacy /dashboard and workspace hashes', () => {
  assert.deepEqual(resolveSurfaceRoute('/', '', ''), { surface: 'home' });
  assert.deepEqual(resolveSurfaceRoute('/', '', '#core'), { surface: 'home' });
  assert.deepEqual(resolveSurfaceRoute('/', '', '#faq'), { surface: 'home' });

  assert.deepEqual(resolveSurfaceRoute('/arena', '', ''), { surface: 'arena' });
  assert.deepEqual(resolveSurfaceRoute('/arena/', '', '#runs/r-1'), { surface: 'arena' });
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
    '#pipelines',
    '#routines',
    '#runs/solo-42',
    '#checks',
    '#search',
    '#projects',
    '#system',
    '#upgrades',
    '#logs',
    '#gitlab',
    '#jira',
  ]) {
    assert.equal(isWorkspaceHash(legacyHash), true, `expected ${legacyHash} to be recognized as workspace hash`);
    assert.deepEqual(resolveSurfaceRoute('/', '?from=doc', legacyHash), {
      surface: 'arena',
      redirectUrl: `/arena?from=doc${legacyHash}`,
    });
  }

  assert.equal(arenaHref(), '/arena');
  assert.equal(arenaHref('#pipelines'), '/arena#pipelines');
  for (const hash of ['#goals', '#problems', '#actions', '#results']) assert.equal(isWorkspaceHash(hash), false);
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

test('HomePage renders core capabilities and /arena entrypoints without monetization surfaces', () => {
  assert.ok(CORE_CAPABILITIES.length >= 6);
  const html = renderToStaticMarkup(React.createElement(HomePage));
  assert.match(html, /href="\/arena"/);
  assert.doesNotMatch(html, /#goals|#problems|Investigations|Apple (?:Container )?VM/);
  assert.match(html, /href="\/arena#pipelines"/);
  assert.match(html, /href="\/arena#runs"/);
  assert.match(html, /Enter Arena/);
  assert.match(html, /Local workspace/);
  assert.match(html, /Loading workspace/);
  assert.doesNotMatch(html, /home-stage|@rodeo\/cli@latest|42\/42/);
  assert.doesNotMatch(html, /Pricing|Add-on|Pro Builder|License Key|\$\d/);
});
