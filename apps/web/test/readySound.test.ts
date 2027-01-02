import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';

let tabs = 0;
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); };

function fakeBrowser(t: TestContext) {
  const listeners = new Map<string, () => unknown>();
  const locked = new Set<string>();
  const stored = new Map<string, string>();
  const outputs: AudioContext[] = [];
  const playing: AudioBufferSourceNode[] = [];
  // Browsers hold resume() until someone has used the page.
  const browser = {
    used: true, offline: false, outputs,
    plays: () => outputs.map(o => o.plays),
    click: () => listeners.get('click')?.(),
    /** Lets every sound ring out. */
    async finish() {
      await settle();
      for (const sound of playing.splice(0)) sound.onended?.();
      await new Promise(setImmediate);
    },
  };

  class AudioContext {
    plays = 0;
    state = 'suspended';
    currentTime = 0;
    destination = {};
    private waiting: Array<() => void> = [];
    constructor() { outputs.push(this); }
    resume() {
      return new Promise<void>(resolve => {
        this.waiting.push(resolve);
        if (!browser.used) return;
        this.state = 'running';
        for (const started of this.waiting.splice(0)) started();
      });
    }
    async decodeAudioData(bytes: ArrayBuffer) { assert.ok(bytes.byteLength > 1000); return {}; }
    async suspend() { this.state = 'suspended'; }
  }
  class AudioBufferSourceNode {
    onended?: () => void;
    constructor(private output: AudioContext) {}
    connect<T>(next: T) { return next; }
    start() { this.output.plays++; playing.push(this); }
  }
  const globals = {
    AudioContext, AudioBufferSourceNode,
    fetch: async (path: string) => {
      if (browser.offline) throw new TypeError('Failed to fetch');
      return new Response(readFileSync(new URL('../public' + path, import.meta.url)));
    },
    window: {
      localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) },
      addEventListener: (type: string, listener: () => unknown) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    },
    navigator: {
      locks: {
        async request(name: string, _: { ifAvailable: true }, use: (lock: object | null) => unknown) {
          if (locked.has(name)) return use(null);
          locked.add(name);
          try { return await use({}); } finally { locked.delete(name); }
        },
      },
    },
  };
  const before = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    for (const [name, value] of before) {
      if (value) Object.defineProperty(globalThis, name, value);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return browser;
}

// Every browser tab loads its own copy of the module.
const openTab = (): Promise<typeof import('../src/readySound')> => import('../src/readySound?tab=' + tabs++);

test('work that finishes together shares one sound, across tabs too, and the audio then rests', async t => {
  const browser = fakeBrowser(t);
  const [one, two] = [await openTab(), await openTab()];
  void one.playReadySound();
  void one.playReadySound();
  void two.playReadySound();
  await browser.finish();
  assert.deepEqual(browser.plays(), [1, 0]);
  assert.deepEqual(browser.outputs.map(o => o.state), ['suspended', 'suspended']);

  void one.playReadySound();
  await browser.finish();
  assert.deepEqual(browser.plays(), [2, 0], 'later work gets its own sound');
});

test('an unused page stays silent, and a click much later never plays the old sound', async t => {
  const browser = fakeBrowser(t);
  browser.used = false;
  const tab = await openTab();
  tab.unlockReadySound();
  void tab.playReadySound();
  await browser.finish();
  t.mock.timers.tick(3000);
  await browser.finish();
  browser.used = true;
  browser.click();
  await browser.finish();
  assert.deepEqual(browser.plays(), [0]);
  assert.equal(browser.outputs[0].state, 'suspended');

  void tab.playReadySound();
  await browser.finish();
  assert.deepEqual(browser.plays(), [1]);
});

test('a click right after the work finished still unlocks the page', async t => {
  const browser = fakeBrowser(t);
  browser.used = false;
  const tab = await openTab();
  tab.unlockReadySound();
  void tab.playReadySound();
  await new Promise(setImmediate);
  browser.used = true;
  browser.click();
  await browser.finish();
  assert.deepEqual(browser.plays(), [1]);
  assert.equal(browser.outputs[0].state, 'suspended');
});

test('audio that disappears mid-sound does not silence later work', async t => {
  const browser = fakeBrowser(t);
  const tab = await openTab();
  void tab.playReadySound();
  await settle();
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  void tab.playReadySound();
  await browser.finish();
  assert.deepEqual(browser.plays(), [2]);
});

test('every sound can be chosen from any tab, and off starts no audio', async t => {
  const browser = fakeBrowser(t);
  const [one, two] = [await openTab(), await openTab()];
  assert.equal(two.readySound(), 'horse');
  one.saveReadySound('off');
  two.unlockReadySound();
  browser.click();
  await two.playReadySound();
  assert.deepEqual(browser.outputs, []);
  const sounds = one.readySounds.filter(id => id !== 'off' && id !== 'system');
  for (const id of sounds) {
    one.saveReadySound(id);
    assert.equal(two.readySound(), id);
    void two.playReadySound();
    await browser.finish();
  }
  assert.deepEqual(browser.plays(), [sounds.length]);
});

test('a recording that cannot load leaves the audio resting and later work audible', async t => {
  const browser = fakeBrowser(t);
  const tab = await openTab();
  browser.offline = true;
  await tab.playReadySound();
  assert.deepEqual(browser.plays(), [0]);
  assert.equal(browser.outputs[0].state, 'suspended');
  browser.offline = false;
  void tab.playReadySound();
  await browser.finish();
  assert.deepEqual(browser.plays(), [1]);
});

test('the system sound comes from one notification across tabs, and a horse replaces it when blocked', async t => {
  const browser = fakeBrowser(t);
  const shown: Array<{ silent?: boolean }> = [];
  class Notification {
    static permission = 'granted';
    static requestPermission = async () => Notification.permission;
    constructor(_: string, options: { silent?: boolean }) { shown.push(options); }
  }
  Object.assign(window, { Notification });
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: Notification });
  t.after(() => { Reflect.deleteProperty(globalThis, 'Notification'); });
  const [one, two] = [await openTab(), await openTab()];
  assert.equal(await one.allowSystemSound(), true);
  one.saveReadySound('system');
  void one.playReadySound();
  void two.playReadySound();
  await settle();
  assert.deepEqual(shown.map(n => n.silent), [false]);
  assert.deepEqual(browser.outputs, []);
  t.mock.timers.tick(1000);
  await settle();

  Notification.permission = 'denied';
  assert.equal(await one.allowSystemSound(), false);
  void one.playReadySound();
  await browser.finish();
  assert.equal(shown.length, 1);
  assert.deepEqual(browser.plays(), [1]);
});

test('the desktop app plays the system sound itself', async t => {
  const browser = fakeBrowser(t);
  let beeps = 0;
  Object.assign(window, { rodeoDesktop: { isDesktop: true, beep: async () => { beeps++; } } });
  const tab = await openTab();
  assert.equal(await tab.allowSystemSound(), true);
  tab.saveReadySound('system');
  void tab.playReadySound();
  await settle();
  assert.equal(beeps, 1);
  assert.deepEqual(browser.outputs, []);
});
