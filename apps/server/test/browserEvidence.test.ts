import { BrowserWorkflow, browserCommand } from '../src/services/browserWorkflow.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserEvidence, browserRequest, observePage, publicHost } from '../src/services/browserEvidence.js';
import { reportSettings } from '../src/services/productReport.js';

test('Browser reads take a literal path and optionally one static filename', async () => {
  assert.deepEqual(browserRequest('/start/ block engine.wasm.gz'), {
    path: '/start/',
    file: 'engine.wasm.gz',
  });
  assert.equal(browserRequest('/')?.path, '/');
  for (const v of [
    'https://other.example',
    '//host.com',
    '/../file',
    '/a%2Fb',
    '/api/remove',
    '/logout',
    '/a?query',
    '/a block *.js',
    '/a block ../app.js',
    '/a block a.js b.js',
  ])
    assert.equal(browserRequest(v), undefined, v);
  for (const host of [
    '127.0.0.1',
    'foo.local',
    'localhost',
    'file://x',
    'alpha.example@other.example',
    'alpha.example:443',
  ])
    assert.equal(publicHost(host), false, host);
  await assert.rejects(browserEvidence(undefined, '/'), /No public website/);
  await assert.rejects(browserEvidence('alpha.example', '/', AbortSignal.abort()), { name: 'AbortError' });
});

test('The browser host is project scoped and cannot be selected by repo content', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'browser-scope-'));
  const before = process.env.RODEO_DATA_DIR;
  process.env.RODEO_DATA_DIR = root;
  t.after(() => {
    if (before === undefined) delete process.env.RODEO_DATA_DIR;
    else process.env.RODEO_DATA_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'AGENTS.md'), 'Live URL: https://other.example/');
  const settings = (...dataSources: string[]) =>
    reportSettings('demo', { name: 'alpha', primaryRepo: root, dataSources }).browserHost;
  const linked = 'Search Console (sc-domain:alpha.example)';
  assert.equal(settings(), undefined);
  assert.equal(settings(linked), 'alpha.example');
  assert.equal(settings(linked, 'Search Console (beta.example)'), undefined);
  const file = join(root, 'reporting.json');
  writeFileSync(file, JSON.stringify({ demo: { browserHost: 'PLAY.Alpha.Example' } }));
  assert.equal(settings(linked), 'play.alpha.example');
  writeFileSync(file, JSON.stringify({ demo: { browserHost: false } }));
  assert.equal(settings(linked), false);
  writeFileSync(file, '{');
  assert.equal(settings(linked), false);
});

test('Chromium compares a normal load with a controlled failure without sending analytics', async (t) => {
  const calls: string[] = [];
  const html = `<small id="progress">21%</small><script>
    window.dataLayer=[];
    fetch('https://other.example/tracker.js').catch(()=>{});
    fetch('/api/private.json').catch(()=>{});
    fetch('/save.js',{method:'POST',body:'secret'}).catch(()=>{});
    fetch('/app.wasm.gz').then(()=>{document.getElementById('progress').textContent='100%';return 'ready'},()=> 'failed').then(event=>{
      dataLayer.push(['event',event,{key:'secret'}]);
      fetch('https://www.google-analytics.com/g/collect?en='+event+'&cid=secret',{mode:'no-cors'});
    });
  </script>`;
  const run = (arg: string) =>
    observePage(
      'alpha.example',
      arg,
      undefined,
      async (u) => {
        calls.push(u.href);
        return {
          status: 200,
          body: Buffer.from(u.pathname === '/start/' ? html : 'bytes'),
          headers: { 'content-type': 'text/html' },
        };
      },
      350
    );
  const normal = await run('/start/').catch((e) => {
    if (!process.env.RODEO_REQUIRE_BROWSER && /Chromium unavailable/.test(e.message))
      return t.skip('Install the Chromium headless shell to exercise live browser checks');
    throw e;
  });
  if (!normal) return;
  assert.deepEqual(calls, ['https://alpha.example/start/', 'https://alpha.example/app.wasm.gz']);
  assert.match(normal.text, /intercepted locally · ready/);
  assert.match(normal.browserSummary!, /Progress 100% · ready/);
  assert.doesNotMatch(normal.text, /secret/);
  calls.length = 0;
  const blocked = await run('/start/ block app.wasm.gz');
  assert.deepEqual(calls, ['https://alpha.example/start/']);
  assert.match(blocked.text, /1 attempt blocked locally/);
  assert.match(blocked.text, /intercepted locally · failed/);
  assert.match(blocked.browserSummary!, /Progress 21% · failed/);
  assert.doesNotMatch(blocked.text, /secret/);
  const missed = await run('/start/ block missing.js');
  assert.equal(missed.kind, 'context');
  assert.match(missed.caution!, /inconclusive/);

  calls.length = 0;
  await assert.rejects(
    observePage('alpha.example', '/start', undefined, async (url) => {
      calls.push(url.href);
      return { status: 301, body: Buffer.alloc(0), headers: { location: 'https://other.example/' } };
    }),
    /Page redirected/
  );
  assert.deepEqual(calls, ['https://alpha.example/start']);

  const controller = new AbortController();
  await assert.rejects(
    observePage('alpha.example', '/', controller.signal, async (_url, signal) => {
      controller.abort();
      signal.throwIfAborted();
      throw Error('Expected abort');
    }),
    /interrupted/
  );
});

test('Interactive reads accept only bounded controls, plain text and public paths', () => {
  for (const v of [
    'open //example.org',
    'open /login?user=x',
    'open /api/save',
    'open /a block file.js',
    'eval document',
    'click 0',
    'click #go',
    'click 1 text',
    'fill 2',
    'fill 2 hello\nclick 1',
    'press Meta+V',
    'fill 1 ' + 'a'.repeat(97),
  ])
    assert.equal(browserCommand(v), undefined, v);
  assert.ok(browserCommand('fill 2 Hello world'));
  assert.ok(browserCommand('select 12 First option'));
  assert.ok(browserCommand('press Escape'));
});

test('An isolated Chromium tab handles controls and navigation, clears stale references and captures JPEGs', async (t) => {
  const calls: string[] = [];
  const html = `<form method="POST" action="/api/save">
 <label>Destination <input id="city"></label>
 <select aria-label="Seats" id="seats"><option>One</option><option>Two</option></select>
 <button>Preview</button></form>
 <div id="result"></div><input type="password" aria-label="Password" value="secret">
 <a href="https://other.example/">External</a>
 <a href="/details/">Details</a>
 <script>
 document.querySelector('form').onsubmit=()=>{sessionStorage.setItem('draft',city.value+' '+seats.value);document.getElementById('result').innerText='Preview '+sessionStorage.getItem('draft');fetch('/save.json',{method:'POST',body:'private'}).catch(()=>{});};
 </script>`;
  const tab = new BrowserWorkflow(async (url) => {
    calls.push(url.href);
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(
        url.pathname === '/'
          ? html
          : `<body><script>document.body.innerText='Details '+sessionStorage.getItem('draft')</script></body>`
      ),
    };
  });
  t.after(() => tab.close());
  const controller = new AbortController();
  const run = (v: string) => tab.run('demo.example', v, controller.signal);
  await assert.rejects(run('screenshot'), /Start with/);
  const first = await run('open /').catch((e) => {
    if (!process.env.RODEO_REQUIRE_BROWSER && /Chromium unavailable/.test(e.message))
      return t.skip('Install Chromium to run this test');
    throw e;
  });
  if (!first) return;
  const id = (text: string, label: string) =>
    text
      .split('Current controls in view\n')
      .at(-1)!
      .split('\n')
      .find((l) => l.includes(label))!
      .split(' ')[0];
  assert.equal(first.image.subarray(0, 3).toString('hex'), 'ffd8ff');
  assert.doesNotMatch(first.source.text, /secret|Password|\d+ a External/);
  const field = id(first.source.text, 'Destination');
  const filled = await run('fill ' + field + ' London');
  assert.notDeepEqual(filled.image, first.image);
  await assert.rejects(run('click ' + field), /Control unavailable/);
  const selected = await run('select ' + id(filled.source.text, 'Seats') + ' Two');
  const preview = await run('click ' + id(selected.source.text, 'Preview'));
  assert.match(preview.source.text, /Preview London Two/);
  assert.deepEqual(calls, ['https://demo.example/']);
  const next = await run('click ' + id(preview.source.text, 'Details'));
  assert.match(next.source.text, /Details London Two/);
  assert.deepEqual(calls, ['https://demo.example/', 'https://demo.example/details/']);
  assert.match((await run('screenshot')).source.browserSummary!, /details/);
  await assert.rejects(tab.run('other.example', 'screenshot', controller.signal), /settings changed/);
  controller.abort();
  await assert.rejects(run('screenshot'), { name: 'AbortError' });
});
