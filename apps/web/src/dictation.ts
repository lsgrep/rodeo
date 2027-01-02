export function insertTranscript(base: string, start: number, end: number, words: string) {
  const left = base.slice(0, start);
  const right = base.slice(end);
  const text = words.trim();
  if (!text) return { value: base, caret: start };
  const before = left && !/\s$/.test(left) && !/^[.,!?;:]/.test(text) ? ' ' : '';
  const after = right && !/^[\s.,!?;:]/.test(right) ? ' ' : '';
  const prefix = left + before + text;
  return { value: prefix + after + right, caret: prefix.length };
}

type SpeechEngine = {
  start(): void;
  stop(): void;
  abort(): void;
  continuous: boolean;
  interimResults?: boolean;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onspeechstart?: () => void;
  onspeechend?: () => void;
  onend: () => void;
  onerror: () => void;
};
type EngineClass = new () => SpeechEngine;
export function browserSpeech() {
  if (typeof window === 'undefined') return;
  const w = window as Window & { SpeechRecognition?: EngineClass; webkitSpeechRecognition?: EngineClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const DICTATION_KEY = 'rodeo.dictation.provider';

export function dictationPreference() {
  // A previous GPT selection isn't consent to use the browser's speech service.
  try {
    if (browserSpeech() && window.localStorage.getItem(DICTATION_KEY) === 'browser') return 'browser';
  } catch {
    // Storage may be blocked.
  }
  return 'off';
}

export const DICTATION_BARS = 5;
export const DICTATION_WAVE_POINTS = 21;
const BAR_WEIGHTS = [0.6, 0.86, 1, 0.86, 0.6] as const;
const RIDGE_SLOTS = 11;

export interface DictationAudioState {
  level: number;
  peak: number;
  brightness: number;
  bars: number[];
  wave: number[];
  metered: boolean;
}

export function idleDictationAudio(metered = false): DictationAudioState {
  return {
    level: 0,
    peak: 0,
    brightness: 0.34,
    bars: [0, 0, 0, 0, 0],
    wave: Array.from({ length: DICTATION_WAVE_POINTS }, () => 0),
    metered,
  };
}

export function normalizeAudioLevel(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 1e-5) return 0;
  const db = 20 * Math.log10(rms);
  const linear = Math.min(1, Math.max(0, (db + 48) / 36));
  return Math.pow(linear, 1.25);
}

export function estimateTextBrightness(text: string): number {
  const sample = text.slice(-24);
  if (!sample) return 0.36;
  let bright = 0;
  let voiced = 0;
  for (const ch of sample) {
    if (/[sSzZfFtTkKcCpPxXhH]/.test(ch)) bright++;
    else if (/[aAeEiIoOuUmMnNlLrRwWyY]/.test(ch)) voiced++;
  }
  const total = bright + voiced;
  if (total === 0) return 0.38;
  return Math.min(1, Math.max(0.18, 0.24 + (bright / total) * 0.72));
}

export function createAudioMeter() {
  let level = 0;
  let peak = 0;
  let brightness = 0.34;
  const bars = [0, 0, 0, 0, 0];
  const history = [0, 0, 0, 0, 0];
  const ridge = Array.from({ length: RIDGE_SLOTS }, () => 0);
  const wave = Array.from({ length: DICTATION_WAVE_POINTS }, () => 0);

  return {
    step(rawLevel: number, bands?: readonly number[], brightnessHint?: number): DictationAudioState {
      const clamped = Math.min(1, Math.max(0, Number.isFinite(rawLevel) ? rawLevel : 0));
      const rate = clamped > level ? 0.62 : 0.24;
      level += (clamped - level) * rate;

      const peakRate = clamped > peak ? 0.86 : 0.34;
      peak += (clamped - peak) * peakRate;

      if (brightnessHint !== undefined && Number.isFinite(brightnessHint)) {
        const targetB = Math.min(1, Math.max(0, brightnessHint));
        brightness += (targetB - brightness) * (level > 0.06 ? 0.38 : 0.14);
      }

      const energy = Math.min(1, Math.max(0, 0.68 * clamped + 0.32 * level));
      for (let i = DICTATION_BARS - 1; i > 0; i--) history[i] = history[i - 1];
      history[0] = energy;

      for (let i = RIDGE_SLOTS - 1; i > 0; i--) ridge[i] = ridge[i - 1];
      ridge[0] = energy;

      const ripple = [history[3], history[1], history[0], history[2], history[4]];
      for (let i = 0; i < DICTATION_BARS; i++) {
        const band = bands && Number.isFinite(bands[i]) ? Math.min(1, Math.max(0, bands[i])) : ripple[i];
        const blended = bands ? 0.55 * band * Math.min(1, energy * 1.35 + 0.08) + 0.45 * ripple[i] : ripple[i];
        const target = Math.min(1, Math.max(0, blended * BAR_WEIGHTS[i]));
        const barRate = target > bars[i] ? 0.74 : 0.3;
        bars[i] += (target - bars[i]) * barRate;
      }

      const center = Math.floor(DICTATION_WAVE_POINTS / 2);
      for (let node = 0; node < DICTATION_WAVE_POINTS; node++) {
        const distance = Math.min(Math.abs(node - center), RIDGE_SLOTS - 1);
        const normDist = distance / center;
        const taper = 0.26 + 0.74 * Math.cos(normDist * Math.PI * 0.5);
        const harmonic = 1 - 0.1 * (distance % 2) * (1 - brightness);
        const target = Math.min(1, Math.max(0, ridge[distance] * taper * harmonic));
        const nodeRate = target > wave[node] ? 0.78 : 0.32;
        wave[node] += (target - wave[node]) * nodeRate;
      }

      return {
        level,
        peak,
        brightness,
        bars: [...bars],
        wave: [...wave],
        metered: true,
      };
    },
  };
}

export async function record(
  signal: AbortSignal,
  ready: (finish: () => void) => void,
  onLevel?: (state: DictationAudioState) => void,
  onTranscript?: (words: string) => void,
): Promise<string> {
  const Engine = browserSpeech();
  if (!Engine) throw Error('Browser dictation is unavailable.');
  return new Promise((resolve, reject) => {
    const engine = new Engine();
    let words = '';
    let speaking = false;
    let phase = 0;
    const meter = createAudioMeter();
    let pulseTimer: number | undefined;
    const clearPulse = () => {
      if (pulseTimer !== undefined) {
        window.clearInterval(pulseTimer);
        pulseTimer = undefined;
      }
    };
    const pulseSpeech = (energy: number, brightnessHint?: number) => {
      if (!onLevel) return;
      const state = meter.step(energy, undefined, brightnessHint);
      onLevel({ ...state, metered: false });
    };
    const ensureCadenceLoop = () => {
      if (pulseTimer !== undefined || typeof window === 'undefined' || !onLevel || ! window.setInterval) return;
      pulseTimer = window.setInterval(() => {
        phase += 0.42;
        if (speaking) {
          const syllable = 0.46 + 0.26 * Math.sin(phase * 1.7) + 0.16 * Math.cos(phase * 2.9);
          const bright = 0.34 + 0.24 * (0.5 + 0.5 * Math.sin(phase * 2.3));
          pulseSpeech(Math.max(0.18, syllable), bright);
        } else {
          pulseSpeech(0, 0.32);
        }
      }, 55);
    };
    engine.continuous = true;
    engine.interimResults = true;
    engine.onspeechstart = () => {
      speaking = true;
      pulseSpeech(0.72, 0.48);
      ensureCadenceLoop();
    };
    engine.onspeechend = () => {
      speaking = false;
      pulseSpeech(0.08, 0.32);
    };
    engine.onresult = e => {
      const next = Array.from(e.results, r => r[0].transcript).join(' ');
      const delta = Math.max(1, Math.abs(next.length - words.length));
      words = next;
      speaking = true;
      onTranscript?.(words);
      const energy = Math.min(0.96, 0.58 + Math.min(12, delta) * 0.032);
      pulseSpeech(energy, estimateTextBrightness(words));
      ensureCadenceLoop();
    };
    engine.onend = () => { clearPulse(); resolve(words); };
    engine.onerror = () => { clearPulse(); reject(Error('Browser dictation failed. Check microphone access.')); };
    signal.addEventListener('abort', () => { clearPulse(); engine.abort(); }, { once: true });
    engine.start();
    onLevel?.(idleDictationAudio(false));
    ready(() => {
      speaking = false;
      clearPulse();
      engine.stop();
    });
  });
}
