// node apps/web/test/mobilePipelines.mjs (with Playwright Chromium installed)
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PipelinesPage } from '/src/components/PipelinesPage';
import '/src/ui.css';
import '/src/themes.css';
import '/src/styles.css';
import '/src/studio.css';
const project = {id:'p',name:'Demo',shipCommands:[]};
function Fixture() {
  const [selectedId, onSelect] = useState('');
  const [pipelines, update] = useState([]);
  return <PipelinesPage projects={[project]} pipelines={pipelines} activeProject="all"
    liveProgressMap={{}} selectedId={selectedId} onSelect={onSelect} defaultProvider="codex"
    notify={console.log} refreshSnapshot={async () => update(await fetch('/fixture').then(r => r.json()))} />;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;
const server = await createServer({
  root, optimizeDeps: { entries: ['src/components/PipelinesPage.tsx'] },
  server: { host: '127.0.0.1', port: 0, open: false },
  plugins: [{
    name: 'pipeline-fixture',
    resolveId(id) { if (id === '/fixture.jsx') return root + 'fixture.jsx'; },
    load(id) { if (id === root + 'fixture.jsx') return entry; },
    configureServer(dev) {
      dev.middlewares.use('/check', async (_, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(await dev.transformIndexHtml('/check', '<html><head></head><body><div id="root" style="height:100vh"></div><script type="module" src="/fixture.jsx"></script></body></html>'));
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => console.error(error));
  const calls = [];
  const pipeline = {
    id: 'pipe-a', title: 'Review', objective: 'Review', status: 'draft', projectId: 'p',
    pattern: 'sequential', criteria: [], checkCommands: [], planRevision: 1,
    repoPath: '/repo', updatedAt: new Date().toISOString(), baseBranch: 'main',
    stages: [{ id: 's', title: 'Read', kind: 'work', workspacePolicy: 'readonly',
      gate: 'auto', visibility: 'upstream', continueRule: 'all_succeeded', status: 'pending',
      tasks: [{ id: 'a', label: 'Research', instruction: 'Review', status: 'draft', provider: 'codex' }] }],
  };
  let revision = 0;
  await page.route('**/fixture', route => {
    pipeline.updatedAt = new Date(++revision * 1000).toISOString();
    return route.fulfill({ json: [{ ...pipeline, compact: true }] });
  });
  let failRead = true;
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && failRead) {
      failRead = false;
      return route.fulfill({ status: 403, json: { error: 'Access denied' } });
    }
    if (request.method() !== 'GET') calls.push([path, request.postDataJSON()]);
    if (path.endsWith('/execute')) pipeline.status = 'running';
    if (path.endsWith('/stop')) pipeline.status = 'paused_at_gate';
    pipeline.activeStageId = 's';
    return route.fulfill({ json: { ok: true, pipeline } });
  });
  await page.goto(server.resolvedUrls.local[0] + 'check', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const button = name => page.getByRole('button', { name }).first();
  const fits = async () => {
    const overflow = await page.locator('.studio-body').evaluate(e => e.scrollWidth - e.clientWidth);
    assert.ok(overflow <= 1, 'Horizontal overflow of ' + overflow + 'px');
  };
  await button('New').press('Enter');
  const draft = button('Draft Pipeline →');
  await draft.waitFor();
  await fits();
  assert.ok(await draft.isDisabled());
  await page.locator('#pipeline-objective').fill('x'.repeat(20001));
  assert.ok(await draft.isDisabled());
  await page.locator('#pipeline-objective').fill(' Review ');
  await draft.click();
  await button('Retry').waitFor();
  assert.equal(await button('Approve & Launch').count(), 0);
  await button('Retry').click();
  await button('Approve & Launch').waitFor();
  await fits();
  assert.deepEqual(calls, [['/api/pipelines', { objective: 'Review', projectId: 'p', useDynamicArchitect: true }]]);
  await button('Delete pipeline').click();
  await button('Cancel').click();
  await button('← Pipelines').press('Enter');
  await page.locator('.run-list-head button:focus').waitFor();
  assert.ok(await button('New').evaluate(e => e === document.activeElement));
  await page.locator('.pipeline-rail-item').click();
  await button('Approve & Launch').click();
  await button('Stop Stage').waitFor();
  await fits();
  await button('Stop Stage').click();
  await button('Continue Stage').waitFor();
  await button('Continue Stage').click();
  await button('Stop Stage').waitFor();
  assert.deepEqual(calls.slice(1), [
    ['/api/pipelines/pipe-a/execute', {}], ['/api/pipelines/pipe-a/stop', {}],
    ['/api/pipelines/pipe-a/execute', { approveGateForStageId: 's' }],
  ]);
  for (const width of [375, 859, 860, 1200]) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, width % 2 ? 'midnight' : 'daylight');
    await page.setViewportSize({width, height: 760});
    await page.locator('.pipelines-rail').waitFor({state: width < 860 ? 'hidden' : 'visible'});
    await fits();
  }
} finally {
  await browser?.close();
  await server.close();
}
