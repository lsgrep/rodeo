import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAudioMeter,
  DICTATION_BARS,
  DICTATION_WAVE_POINTS,
  dictationPreference,
  estimateTextBrightness,
  idleDictationAudio,
  insertTranscript,
  normalizeAudioLevel,
  record,
} from '../src/dictation';

test('dictation preserves existing text, punctuation, selections and newlines', () => {
  assert.deepEqual(insertTranscript('Fix login', 4, 4, 'the'), { value: 'Fix the login', caret: 7 });
  assert.deepEqual(insertTranscript('Try this.', 4, 8, ' that '), { value: 'Try that.', caret: 8 });
  assert.equal(insertTranscript('Steps\n', 6, 6, 'Run tests').value, 'Steps\nRun tests');
  assert.equal(insertTranscript('Keep this', 0, 9, ' ').value, 'Keep this');
  assert.equal(insertTranscript('Hello', 5, 5, ', world').value, 'Hello, world');
});

test('audio level meter gates background floor, propagates spatial wave and tracks brightness', () => {
  assert.equal(normalizeAudioLevel(0), 0);
  assert.equal(normalizeAudioLevel(0.002), 0);
  const speech = normalizeAudioLevel(0.08);
  assert.ok(speech > 0.55 && speech < 0.85);
  assert.equal(normalizeAudioLevel(0.4), 1);

  assert.ok(estimateTextBrightness('strict tests checks') > estimateTextBrightness('audio aura'));

  const idle = idleDictationAudio();
  assert.equal(idle.level, 0);
  assert.equal(idle.peak, 0);
  assert.equal(idle.bars.length, DICTATION_BARS);
  assert.equal(idle.wave.length, DICTATION_WAVE_POINTS);

  const meter = createAudioMeter();
  let state = meter.step(0.8, undefined, 0.78);
  assert.ok(state.level > 0.45 && state.peak >= state.level);
  state = meter.step(0.85, [0.5, 0.75, 0.9, 0.7, 0.45], 0.82);
  assert.ok(state.bars[2] > state.bars[0] && state.bars[2] > state.bars[4]);
  const mid = Math.floor(DICTATION_WAVE_POINTS / 2);
  assert.ok(state.wave[mid] > state.wave[0] && state.wave[mid] > state.wave[DICTATION_WAVE_POINTS - 1]);

  const peak = state.level;
  const decayed = meter.step(0);
  assert.ok(decayed.level < peak && decayed.level > 0);
  assert.ok(decayed.wave[mid - 1] > 0.2 && decayed.wave[mid + 1] > 0.2);
});

test('web dictation requires explicit browser opt-in, streams interim updates and stops cleanly', async t => {
  let saved: string | null = null;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const browser = {
    localStorage: { getItem: () => saved },
    SpeechRecognition: class {
      interimResults = false;
      onresult!: (e: { results: Array<Array<{ transcript: string }>> }) => void;
      onend!: () => void;
      start() {}
      stop() {
        assert.equal(this.interimResults, true);
        this.onresult({ results: [[{ transcript: 'Hello' }]] });
        this.onend();
      }
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  assert.equal(dictationPreference(), 'off');
  saved = 'gpt';
  assert.equal(dictationPreference(), 'off');
  saved = 'off';
  assert.equal(dictationPreference(), 'off');
  saved = 'browser';
  assert.equal(dictationPreference(), 'browser');
  const signal = new AbortController().signal;
  const streamed: string[] = [];
  assert.equal(await record(signal, finish => finish(), undefined, words => streamed.push(words)), 'Hello');
  assert.deepEqual(streamed, ['Hello']);

  Reflect.deleteProperty(browser, 'SpeechRecognition');
  assert.equal(dictationPreference(), 'off');
  await assert.rejects(record(signal, () => assert.fail()), /Browser dictation is unavailable/);
});
