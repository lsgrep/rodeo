/** What the cat says when you pet it, in this order. The recordings are credited in public/sounds. */
export const catSounds = ['/sounds/meow.mp3', '/sounds/purr.mp3', '/sounds/trill.mp3'];

let pets = 0;
let voice: HTMLAudioElement | undefined;

/** Call this from a click. Browsers keep a page silent until someone uses it. */
export async function playCatSound() {
  if (voice && !voice.paused && !voice.ended) return;
  // On an iPhone this follows the silent switch and leaves the visitor's music playing.
  if ('audioSession' in navigator) Object.assign(navigator.audioSession as object, { type: 'ambient' });
  // The public site's security policy blocks fetch, which the workspace sounds use, but allows audio elements.
  voice = new Audio(catSounds[pets++ % catSounds.length]);
  // The recordings are as loud as the other alerts, which is a bit much here. iPhones ignore this.
  voice.volume = 0.65;
  try {
    await voice.play();
  } catch {
    voice = undefined; // The next pet tries again.
  }
}
