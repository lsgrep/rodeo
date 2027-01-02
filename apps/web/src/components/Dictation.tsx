import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Mic, Square } from 'lucide-react';
import {
  DICTATION_KEY,
  browserSpeech,
  dictationPreference,
  idleDictationAudio,
  insertTranscript,
  record,
  type DictationAudioState,
} from '../dictation';
import { Picker } from './Controls';
import { Button } from './ui/button';

export function DictationSettings() {
  const [provider, setProvider] = useState(dictationPreference);
  if (!browserSpeech()) return null;
  return (
    <section className="dictation-settings">
      <div>
        <strong>Dictation</strong>
        <p className="section-hint">Choose how this browser transcribes new tasks and replies.</p>
      </div>
      <Picker label="Dictation" value={provider} options={[
        { value: 'browser', label: 'Browser speech recognition' },
        { value: 'off', label: 'Off' },
      ]} onChange={value => { localStorage.setItem(DICTATION_KEY, value); setProvider(value); }} />
    </section>
  );
}

interface Props {
  inputId: string;
  value: string;
  disabled: boolean;
  edit: (text: string) => void;
  busy: (active: boolean) => void;
  notify: (text: string) => void;
}

export function Dictation({ inputId, value, disabled, edit, busy, notify }: Props) {
  const [provider] = useState(dictationPreference);
  const session = useRef<AbortController | null>(null);
  const finish = useRef<() => void>(() => {});
  const appliedValue = useRef(value);
  const [listening, setListening] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audio, setAudio] = useState(idleDictationAudio);

  function abortSession() {
    session.current?.abort();
    session.current = null;
    finish.current = () => {};
    setListening(false);
    setAudio(idleDictationAudio());
    busy(false);
  }

  function stopListening() {
    if (!listening) return;
    // Immediately end the active animation back to idle — no secondary loading spinner.
    setListening(false);
    setAudio(idleDictationAudio());
    busy(false);
    const end = finish.current;
    finish.current = () => {};
    end();
  }

  useEffect(() => {
    if (!session.current) {
      appliedValue.current = value;
      return;
    }
    // If the user manually types or sends/clears the composer, user edits win.
    if (value !== appliedValue.current) {
      abortSession();
    }
  }, [value]);

  useEffect(() => {
    if (disabled && session.current) abortSession();
  }, [disabled]);

  useEffect(() => () => abortSession(), []);

  useEffect(() => {
    if (!listening) return;
    const interval = window.setInterval(() => setSeconds(t => t + 1), 1000);
    const cap = window.setTimeout(() => stopListening(), 300000);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        stopListening();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearInterval(interval);
      clearTimeout(cap);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [listening]);

  if (provider === 'off') return null;

  async function start() {
    const input = document.getElementById(inputId);
    if (!(input instanceof HTMLTextAreaElement) || disabled) return;
    if (session.current) abortSession();

    const base = value;
    const { selectionStart, selectionEnd } = input;
    appliedValue.current = base;

    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;

    setSeconds(0);
    setAudio(idleDictationAudio());
    setListening(true);
    busy(true);
    window.addEventListener('pagehide', abortSession, { signal });

    let streamedAny = false;
    const applyWords = (words: string, moveCaret: boolean) => {
      if (signal.aborted || !input.isConnected) return;
      if (input.value !== appliedValue.current) {
        abortSession();
        return;
      }
      if (!words.trim()) return;
      streamedAny = true;
      const next = insertTranscript(base, selectionStart, selectionEnd, words);
      appliedValue.current = next.value;
      edit(next.value);
      if (moveCaret) {
        requestAnimationFrame(() => {
          if (!input.isConnected || input.value !== next.value) return;
          input.focus();
          input.setSelectionRange(next.caret, next.caret);
        });
      }
    };

    try {
      const words = await record(
        signal,
        stop => { finish.current = stop; },
        state => { if (!signal.aborted) setAudio(state); },
        interim => applyWords(interim, false),
      );
      if (signal.aborted) return;
      if (words.trim()) {
        applyWords(words, true);
      } else if (!streamedAny) {
        input.focus();
      }
    } catch (error) {
      if (!signal.aborted) notify(error instanceof Error ? error.message : 'Dictation failed.');
    } finally {
      if (session.current === controller) {
        session.current = null;
        finish.current = () => {};
        setListening(false);
        setAudio(idleDictationAudio());
        busy(false);
      }
    }
  }

  const label = listening ? 'Stop dictation' : 'Dictate';
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={listening ? 'dictation-trigger dictation-stage' : 'dictation-trigger'}
      style={listening ? ({
        '--dictation-level': audio.level.toFixed(3),
        '--dictation-peak': audio.peak.toFixed(3),
      } as CSSProperties) : undefined}
      aria-label={label}
      aria-pressed={listening}
      title={listening ? 'Click to stop dictation (Esc)' : 'Dictate'}
      disabled={disabled}
      onClick={() => {
        if (listening) stopListening();
        else void start();
      }}
    >
      {listening ? (
        <>
          <span className="dictation-status" aria-hidden="true">
            <span className="dictation-beacon">
              <i className="dictation-beacon-ring" />
              <i className="dictation-beacon-core" />
            </span>
            <span className="dictation-timer">
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
            </span>
          </span>
          <DictationRibbonCanvas audio={audio} />
          <span className="dictation-stop-badge" aria-hidden="true">
            <Square size={8.5} fill="currentColor" className="dictation-stop" />
          </span>
        </>
      ) : (
        <Mic size={15} />
      )}
    </Button>
  );
}

function DictationRibbonCanvas({ audio }: { audio: DictationAudioState }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef(audio);
  audioRef.current = audio;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let lastPaint = 0;
    const started = performance.now();

    const readThemeColors = () => {
      const styles = getComputedStyle(canvas);
      const accent = styles.getPropertyValue('--accent').trim() || '#ff6b2b';
      const bright = styles.getPropertyValue('--accent-bright').trim() || accent;
      return { accent, bright };
    };
    let palette = readThemeColors();
    let paletteTick = 0;

    const sampleWave = (wave: number[], u: number) => {
      if (!wave.length) return 0;
      if (wave.length === 1) return wave[0];
      const pos = Math.min(1, Math.max(0, u)) * (wave.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(wave.length - 1, lo + 1);
      const frac = pos - lo;
      return wave[lo] * (1 - frac) + wave[hi] * frac;
    };

    const traceSmooth = (pts: Array<{ x: number; y: number }>, reverse = false) => {
      const list = reverse ? [...pts].reverse() : pts;
      if (!list.length) return;
      if (!reverse) ctx.moveTo(list[0].x, list[0].y);
      else ctx.lineTo(list[0].x, list[0].y);
      for (let i = 0; i < list.length - 1; i++) {
        const p0 = list[Math.max(0, i - 1)];
        const p1 = list[i];
        const p2 = list[i + 1];
        const p3 = list[Math.min(list.length - 1, i + 2)];
        ctx.bezierCurveTo(
          p1.x + (p2.x - p0.x) / 6,
          p1.y + (p2.y - p0.y) / 6,
          p2.x - (p3.x - p1.x) / 6,
          p2.y - (p3.y - p1.y) / 6,
          p2.x,
          p2.y,
        );
      }
    };

    const render = (now: number) => {
      const reduced = !!reducedQuery?.matches;
      if (reduced && now - lastPaint < 66) {
        raf = requestAnimationFrame(render);
        return;
      }
      lastPaint = now;
      if (++paletteTick % 60 === 0) palette = readThemeColors();

      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { level, peak, brightness, wave } = audioRef.current;
      const midY = h * 0.5;
      const maxAmp = h * 0.44;
      const t = ((now - started) / 1000) * (reduced ? 0.25 : 1);
      const freqScale = 1 + 0.55 * brightness;

      const grad = ctx.createLinearGradient(0, midY, w, midY);
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(0.18, palette.accent);
      grad.addColorStop(0.5, palette.bright);
      grad.addColorStop(0.82, palette.accent);
      grad.addColorStop(1, 'transparent');

      // 1. Tapered acoustic horizon hairline.
      ctx.save();
      ctx.globalAlpha = 0.22 + 0.15 * level;
      ctx.strokeStyle = grad;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();
      ctx.restore();

      const steps = 40;
      const primary: Array<{ x: number; y: number }> = [];
      const counter: Array<{ x: number; y: number }> = [];
      const echo: Array<{ x: number; y: number }> = [];

      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const centered = (u - 0.5) * 2;
        const bell = Math.pow(Math.max(0, Math.cos(centered * Math.PI * 0.5)), 1.32);
        const spatial = sampleWave(wave, u);
        const breath = reduced ? 0.1 : 0.11 + 0.045 * Math.sin(t * 2.2);
        const voice = Math.min(1, spatial * 0.82 + level * 0.22 + peak * 0.16);
        const drive = Math.max(breath, voice) * bell;

        const yA = (0.72 * Math.sin(centered * Math.PI * 2.35 * freqScale - t * 4.6) +
          0.28 * Math.cos(centered * Math.PI * 4.7 * freqScale + t * 6.1) * (0.45 + 0.55 * brightness)) * drive;
        const yB = (0.76 * Math.sin(centered * Math.PI * 2.05 * freqScale + t * 3.4 + 1.15) +
          0.24 * Math.sin(centered * Math.PI * 3.8 * freqScale - t * 4.9)) * drive * 0.82;
        const yC = Math.sin(centered * Math.PI * 3.35 * freqScale - t * 2.7 - 0.8) * drive * (0.48 + 0.24 * brightness);

        const x = u * w;
        primary.push({ x, y: midY + yA * maxAmp });
        counter.push({ x, y: midY + yB * maxAmp });
        echo.push({ x, y: midY + yC * maxAmp });
      }

      // 2. Even-odd silk interference ribbon fill between primary and counter strands.
      ctx.save();
      ctx.globalAlpha = 0.16 + 0.24 * level;
      ctx.fillStyle = grad;
      ctx.beginPath();
      traceSmooth(primary, false);
      traceSmooth(counter, true);
      ctx.closePath();
      ctx.fill('evenodd');
      ctx.restore();

      // 3. Center harmonic micro-filaments for crisp syllabic articulation.
      const filaments = 13;
      const span = Math.min(w * 0.78, 152);
      const startX = (w - span) * 0.5;
      const stepX = span / (filaments - 1);
      for (let i = 0; i < filaments; i++) {
        const frac = i / (filaments - 1);
        const bx = startX + i * stepX;
        const taper = Math.cos((frac - 0.5) * 2 * Math.PI * 0.46);
        const energy = sampleWave(wave, bx / w);
        const shimmer = reduced ? 1 : 0.88 + 0.12 * Math.sin(t * 11 + i * 1.3);
        const amp = Math.max(0.08 * taper, Math.min(1, energy * taper * shimmer));
        if (amp <= 0.05) continue;
        const barH = Math.max(2, amp * h * 0.76);
        ctx.save();
        ctx.globalAlpha = 0.14 + 0.34 * amp;
        ctx.fillStyle = amp > 0.58 ? palette.bright : palette.accent;
        ctx.beginPath();
        ctx.roundRect(bx - 0.75, midY - barH * 0.5, 1.5, barH, 0.75);
        ctx.fill();
        ctx.restore();
      }

      // 4. Three continuous Bezier harmonic strands.
      const strokeStrand = (pts: Array<{ x: number; y: number }>, lineWidth: number, alpha: number) => {
        ctx.save();
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.strokeStyle = grad;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        traceSmooth(pts, false);
        ctx.stroke();
        ctx.restore();
      };
      strokeStrand(echo, 0.85, 0.32 + 0.22 * brightness);
      strokeStrand(counter, 1.15, 0.58 + 0.22 * level);
      strokeStrand(primary, 1.75, 0.92 + 0.08 * peak);

      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvasRef} className="dictation-canvas" aria-hidden="true" />;
}
