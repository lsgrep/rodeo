import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ContextWindow, LiveRunProgress, SoloSession } from '@rodeo/protocol';
import { ContextDetails, RunContext, currentContext } from '../src/components/RunContext';

const known: ContextWindow = {
  model: 'model-a', usedTokens: 80, maxTokens: 200, remainingTokens: 120, basis: 'response',
  estimates: { instructions: 1, skills: 2, files: 3, toolOutput: 4, conversation: 5 }, unknownTokens: 65,
};
const session = { telemetry: { contextWindow: known } } as SoloSession;
const details = (report: ContextWindow) => renderToStaticMarkup(createElement(ContextDetails, { report }));
const trigger = (live?: LiveRunProgress) => renderToStaticMarkup(createElement(RunContext, { session, live }));

test('context charts have a text alternative with exact counts and estimated attribution', () => {
  const button = trigger();
  assert.match(button, /aria-label="Context window · Used 80 · Remaining 120 · Maximum 200"/);
  assert.match(button, /Context 40%/);
  const html = details(known);
  assert.match(html, /model-a/);
  assert.match(html, /class="context-bar" aria-hidden="true"/);
  assert.match(html, /Used<\/dt><dd>80.*Remaining<\/dt><dd>120.*Maximum<\/dt><dd>200/);
  assert.match(html, /Estimated breakdown.*Instructions.*Skills.*Files.*Tool output.*Conversation.*Unknown<\/dt><dd>65/);
  assert.doesNotMatch(html, /hit rate/i);
});

test('partial reports, missing measurements and a measured zero are distinct', () => {
  const input = { usedTokens: 15, basis: 'input', unknownTokens: 15 } as const;
  const partial = details(input);
  assert.match(partial, /Used<\/dt><dd>15.*Maximum<\/dt><dd>Unknown/);
  assert.doesNotMatch(partial, /Remaining/);
  assert.match(partial, /Estimated from the last prompt/);
  assert.match(partial, /Unknown<\/dt><dd>15/);
  assert.doesNotMatch(partial, /context-bar|Files|Conversation/);
  assert.match(trigger({ contextWindow: input } as LiveRunProgress), /Context ≈15/);
  assert.match(details({ maxTokens: 20 }), /Used<\/dt><dd>Unknown.*Maximum<\/dt><dd>20.*hasn’t reported/);
  assert.match(details({ usedTokens: 0, unknownTokens: 0 }), /Used<\/dt><dd>0/);
  assert.doesNotMatch(details({}), /context-bar|<dd>0/);
});

test('Claude and Agy on older hosts show approximate capacity and shares of the used prompt', () => {
  for (const [provider, model, usedTokens, maximum, remaining, percent] of [
    ['claude', 'claude-opus-5-5', 24490, 1000000, 975510, 2.4],
    ['agy', 'gemini-4-carbon-medium', 138499, 1048576, 910077, 13.2],
  ] as const) {
    const files = Math.ceil(usedTokens * .4);
    const input = { model, usedTokens, basis: 'input', estimates: { files }, unknownTokens: usedTokens - files };
    const run = { provider, telemetry: { contextWindow: input } } as SoloSession;
    const report = currentContext(run);
    assert.equal(report.maxSource, 'model');
    assert.equal(report.maxTokens, maximum);
    assert.equal(report.remainingTokens, remaining);
    const button = renderToStaticMarkup(createElement(RunContext, { session: run }));
    assert.ok(button.includes('Context ≈' + percent + '%'));
    const html = details(report);
    assert.match(html, /Model limit.*may compact before the model limit/);
    assert.equal(html.match(/class="context-bar"/g)?.length, 2);
    assert.match(html, /Files.*40%/);
    const direct = { contextWindow: { model, usedTokens, maxTokens: 200000, basis: 'input' } } as LiveRunProgress;
    const live = currentContext(run, direct);
    assert.equal(live.maxSource, undefined);
    assert.equal(live.remainingTokens, 200000 - usedTokens);
    assert.deepEqual(live.estimates, { files });
  }
});

test('a live model change or compaction supersedes saved counts even before new usage arrives', () => {
  for (const contextWindow of [{ model: 'model-b' }, { model: 'model-a', maxTokens: 200 }]) {
    const live = { contextWindow } as LiveRunProgress;
    assert.deepEqual(currentContext(session, live), contextWindow);
    assert.doesNotMatch(trigger(live), /Used 80|40%/);
  }
  const live = { contextWindow: { model: 'model-a', usedTokens: 80 } } as LiveRunProgress;
  assert.equal(currentContext(session, live), known);
  const legacy = { telemetry: { contextTokens: 42, outputTokens: 15 } } as SoloSession;
  assert.equal(currentContext(legacy).unknownTokens, 42);
  assert.equal(currentContext(legacy).maxTokens, undefined);
});

test('a live capacity estimate cannot replace a smaller session window or revive old attribution', () => {
  const run = { provider: 'claude', telemetry: { contextWindow: {
    ...known, model: 'claude-opus-5-5', basis: 'input',
  } } } as SoloSession;
  const progress = (usedTokens?: number) => ({ contextWindow: {
    model: 'claude-opus-5-5', basis: 'input', usedTokens, maxTokens: 1000000, maxSource: 'model',
  } }) as LiveRunProgress;
  assert.equal(currentContext(run, progress(80)), run.telemetry?.contextWindow);
  const next = currentContext(run, progress(130));
  assert.equal(next.maxTokens, 200);
  assert.equal(next.remainingTokens, 70);
  assert.equal(next.estimates, undefined);
  assert.equal(currentContext(run, progress()).usedTokens, undefined);
});
