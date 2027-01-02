import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';

let visits = 0;
// Every page load starts with its own copy of the module.
const openPage = (): Promise<typeof import('../src/catSounds')> => import('../src/catSounds?visit=' + visits++);

function fakeBrowser(t: TestContext) {
  const browser = { offline: false, heard: [] as string[], volume: 0, session: { type: 'auto' }, finish: () => {} };
  class Audio {
    paused = true;
    ended = false;
    volume = 1;
    constructor(private src: string) {}
    async play() {
      // A browser leaves `paused` false when the file fails to load.
      this.paused = false;
      if (browser.offline) throw new DOMException('Failed to load', 'NotSupportedError');
      browser.heard.push(this.src);
      browser.volume = this.volume;
      browser.finish = () => { this.ended = true; };
    }
  }
  const globals = { Audio, navigator: { audioSession: browser.session } };
  const before = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    for (const [name, value] of before) {
      if (value) Object.defineProperty(globalThis, name, value);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  return browser;
}

test('each pet gets the next sound, and petting again never talks over the cat', async t => {
  const browser = fakeBrowser(t);
  const { catSounds, playCatSound } = await openPage();
  assert.ok(catSounds.length > 1);
  for (const sound of [...catSounds, catSounds[0]]) {
    await playCatSound();
    await playCatSound();
    assert.equal(browser.heard.at(-1), sound);
    browser.finish();
  }
  assert.equal(browser.heard.length, catSounds.length + 1);
});

test('a sound that cannot load does not silence the cat', async t => {
  const browser = fakeBrowser(t);
  const { playCatSound } = await openPage();
  browser.offline = true;
  await playCatSound();
  assert.deepEqual(browser.heard, []);
  browser.offline = false;
  await playCatSound();
  assert.equal(browser.heard.length, 1);
});

test('the cat speaks more softly on the homepage than in an alert', async t => {
  const browser = fakeBrowser(t);
  const { playCatSound } = await openPage();
  await playCatSound();
  assert.ok(browser.volume > 0 && browser.volume < 1);
});

test('the cat leaves music on a phone playing, and still speaks in browsers without audio sessions', async t => {
  const browser = fakeBrowser(t);
  const { playCatSound } = await openPage();
  await playCatSound();
  assert.equal(browser.session.type, 'ambient');

  browser.finish();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  await playCatSound();
  assert.equal(browser.heard.length, 2);
});

test('every cat sound is a short recording with a credited public domain source', async () => {
  const { catSounds } = await openPage();
  const credits = readFileSync(new URL('../public/sounds/README.md', import.meta.url), 'utf8');
  for (const path of catSounds) {
    const size = readFileSync(new URL('../public' + path, import.meta.url)).length;
    assert.ok(size > 5_000 && size < 40_000, `${path} is ${size} bytes`);
    assert.match(credits, new RegExp(`^- ${path.split('/').at(-1)}: https://freesound\\.org/s/\\d+/ by \\S+$`, 'm'));
  }
});
