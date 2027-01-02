import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../src/App';
import { SidebarBuild } from '../src/components/BuildFooter';
import { catMoves } from '../src/components/PerchedCat';
import { SittingCat, type CatPose } from '../src/components/RanchAnimals';
import { MessageDrafts } from '../src/components/messageDrafts';

test('the workspace keeps one appearance menu in the top bar even with the sidebar collapsed', t => {
  const storage = new Map<string, string>();
  const browser = { localStorage: { getItem: (key: string) => storage.get(key) ?? null } };
  Object.assign(globalThis, { window: browser, location: new URL('http://localhost/arena') });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'location');
  });

  function checkSidebar(expanded: boolean) {
    const html = renderToStaticMarkup(createElement(App, { drafts: new MessageDrafts() }));
    const sidebar = html.match(/<aside[^>]*id="workspace-sidebar"[^>]*>.*?<\/aside>/s)?.[0];
    const header = html.match(/<header[^>]*class="topbar-v2"[^>]*>.*?<\/header>/s)?.[0];
    const toggle = header?.match(/<button[^>]*aria-controls="workspace-sidebar"[^>]*>/)?.[0];
    assert.ok(sidebar && header && toggle);
    assert.equal(/^<aside[^>]*sidebar-rail/.test(sidebar), !expanded);
    assert.doesNotMatch(sidebar, /^<aside[^>]* hidden=/);
    for (const name of ['Pipelines', 'Runs', 'Overview', 'Logs']) {
      assert.match(sidebar, new RegExp(`<span>${name}</span>`));
      assert.equal(sidebar.includes(`title="${name}"`), !expanded, `${name} has a tooltip only in the rail`);
    }
    const [fixed, scrollable] = sidebar.split('<div class="sidebar-scroll">');
    assert.ok(scrollable);
    assert.match(fixed, /brand-home-link/);
    assert.match(scrollable, /class="nav-group-label">Workspace/);
    assert.doesNotMatch(sidebar, /daemon/i);
    assert.match(header, /class="machine-status"/);
    assert.doesNotMatch(sidebar, /appearance-trigger/);
    assert.equal(header.match(/appearance-trigger/g)?.length, 1);
    assert.match(header, /aria-label="Language &amp; appearance"/);
    assert.match(header, /lucide-palette.*?<\/svg><span class="language-code">EN<\/span>/s);
    assert.match(header, /Theme, currently Warm Graphite/);
    assert.match(header, /Interface font, currently JetBrains Mono/);
    assert.match(header, /Language, currently Automatic \(English\)/);
    assert.doesNotMatch(header, /<select[^>]*aria-label="Language/);
    assert.ok(toggle.includes(`aria-expanded="${expanded}"`));
    assert.ok(toggle.includes(`aria-label="${expanded ? 'Collapse' : 'Expand'} sidebar"`));
  }

  checkSidebar(true);
  storage.set('rodeo.sidebarCollapsed', 'true');
  checkSidebar(false);
  storage.set('rodeo.sidebarCollapsed', 'false');
  checkSidebar(true);
  Object.defineProperty(browser, 'localStorage', { get() { throw new Error('Storage unavailable'); } });
  checkSidebar(true);
});

test('the cat sits on the version row, outside the menu, in colors the sidebar defines', t => {
  Object.assign(globalThis, { __WEB_BUILD__: { version: '2.1.0', builtAt: '2026-12-28T05:00:00.000Z' } });
  t.after(() => Reflect.deleteProperty(globalThis, '__WEB_BUILD__'));

  const html = renderToStaticMarkup(createElement(SidebarBuild));
  const cat = html.match(/^<div class="perched-cat sidebar-cat"[^>]* aria-hidden="true">(.*)<\/div><details class="sidebar-build">/s)?.[1];
  assert.ok(cat, 'the cat comes right before the version row');
  assert.equal(cat.split('class="ranch-cat"').length - 1, 1);

  const css = readFileSync(new URL('../src/ranch.css', import.meta.url), 'utf8');
  const rule = css.match(/^\.perched-cat \{(.*?)^\}/ms)?.[1] ?? '';
  const colors = new Set(Array.from(cat.matchAll(/var\((--[\w-]+)\)/g), ([, name]) => name));
  assert.ok(colors.size > 0);
  for (const name of colors) assert.ok(rule.includes(`${name}:`), `${name} has no color`);

  // Every pose stays a single cat drawn strictly from the palette `.perched-cat` defines, facing either direction.
  const poses: CatPose[] = ['sit', 'stretch', 'groom', 'bat', 'nap', 'pet'];
  for (const pose of poses) {
    for (const dir of [1, -1] as const) {
      const markup = renderToStaticMarkup(createElement('svg', null, createElement(SittingCat, { transform: 'translate(60 119)', onEdge: true, pose, dir })));
      assert.equal(markup.split('class="ranch-cat"').length - 1, 1, `${pose} ${dir}`);
      for (const [, name] of markup.matchAll(/var\((--[\w-]+)\)/g)) assert.ok(rule.includes(`${name}:`), `${pose}: ${name} has no color`);
    }
  }

  // A move without an animation never ends, and the cat would sit frozen from then on.
  for (const move of catMoves) assert.match(css, new RegExp(`\\.perched-cat\\[data-move='${move}'\\] \\S+ \\{[^}]*animation: `), move);
});
