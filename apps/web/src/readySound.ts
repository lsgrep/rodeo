import { getDesktopBridge } from './desktop';
import { uiText } from './workspaceText';

const key = 'rodeo.readySound';
const fallback = 'horse';
const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

let audio: AudioContext | undefined;
let playing = false;
const recordings = new Map<string, AudioBuffer>();

export const readySounds = ['horse', 'whip', 'gallop', 'cow', 'cowbell', 'meow', 'purr', 'trill', 'system', 'off'] as const;
export type ReadySound = (typeof readySounds)[number];

export function readySound(): ReadySound {
  try {
    const saved = window.localStorage.getItem(key);
    return readySounds.find(id => id === saved) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveReadySound(choice: ReadySound) {
  try {
    window.localStorage.setItem(key, choice);
  } catch {
    // The choice cannot be kept when browser storage is disabled.
  }
}

// Safari only lets a page make sound later if its audio first started in a click or key press.
export function unlockReadySound() {
  async function unlock() {
    if (readySound() === 'off') return;
    try {
      audio ??= new AudioContext();
      await audio.resume();
      stop();
      if (!playing) await audio.suspend();
    } catch {
      // The next click or key press tries again.
    }
  }
  function stop() {
    window.removeEventListener('click', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  }
  window.addEventListener('click', unlock, true);
  window.addEventListener('keydown', unlock, true);
  return stop;
}

// Browsers have no system sound of their own. A system notification brings it.
export async function allowSystemSound() {
  if (getDesktopBridge()?.beep) return true;
  if (!('Notification' in window)) return false;
  return await Notification.requestPermission() === 'granted';
}

async function playSystemSound() {
  const beep = getDesktopBridge()?.beep;
  if (beep) return beep();
  if (Notification.permission !== 'granted') throw new Error('Notifications are not allowed.');
  // `renotify` is missing from TypeScript's DOM types. Without it a second notification is silent.
  const options = { body: uiText('Something is ready for you.'), tag: key, renotify: true, silent: false };
  const notification = new Notification('Rodeo', options);
  notification.onclick = () => { window.focus(); notification.close(); };
}

async function load(output: AudioContext, choice: ReadySound) {
  const saved = recordings.get(choice);
  if (saved) return saved;
  const response = await fetch(`/sounds/${choice}.mp3`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Sound unavailable: ${response.status}`);
  const recording = await output.decodeAudioData(await response.arrayBuffer());
  recordings.set(choice, recording);
  return recording;
}

async function play(output: AudioContext, choice: ReadySound) {
  const source = new AudioBufferSourceNode(output, { buffer: await load(output, choice) });
  source.connect(output.destination);
  // Timers can run very late in a hidden tab, so the audio says when it ends. The timer covers lost audio.
  const ended = new Promise(resolve => { source.onended = resolve; });
  source.start();
  await Promise.race([ended, wait(5000)]);
}

export async function playReadySound() {
  let choice = readySound();
  if (playing || choice === 'off') return;
  playing = true;
  try {
    if (choice === 'system') {
      try {
        await navigator.locks.request(key, { ifAvailable: true }, async lock => {
          if (!lock) return;
          await playSystemSound();
          await wait(1000); // Other tabs hear about the same work a moment later.
        });
        return;
      } catch {
        choice = fallback;
      }
    }
    const output = audio ??= new AudioContext();
    // resume() stays pending until the page has been used. Give up rather than play at a later click.
    await Promise.race([output.resume(), wait(3000)]);
    if (output.state !== 'running') return;
    // Every open tab hears about the same work. Only the first one plays.
    await navigator.locks.request(key, { ifAvailable: true }, lock => lock ? play(output, choice) : undefined);
  } catch {
    // A browser without audio still shows the result.
  } finally {
    // Audio that keeps running can stop the computer from sleeping.
    await audio?.suspend().catch(() => {});
    playing = false;
  }
}
