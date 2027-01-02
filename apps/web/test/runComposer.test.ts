import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SoloSession } from '@rodeo/protocol';
import { MessageDrafts } from '../src/components/messageDrafts';
import { RunComposer } from '../src/components/RunComposer';

const drafts = new MessageDrafts();
drafts.edit('solo:s', { text: 'Another idea' });
const pending = [{ id: 'a', text: 'First request' }, { id: 'b', text: 'Second request' }];

function render(status: SoloSession['status'], queuedMessages: SoloSession['queuedMessages'] | null = pending, worktreeSetup?: SoloSession['worktreeSetup']) {
  return renderToStaticMarkup(createElement(RunComposer, {
    drafts, targetId: 's', projectId: 'project', notify: () => {},
    solo: { id: 's', status, ...(queuedMessages && { queuedMessages }), worktreeSetup } as SoloSession,
    onCancel: status === 'running' ? async () => {} : undefined,
  }));
}

test('a permission change holds the draft until the server confirms the new mode', () => {
  const html = renderToStaticMarkup(createElement(RunComposer, {
    drafts, targetId: 's', projectId: 'project', notify: () => {}, changingAutonomy: true,
    solo: { id: 's', status: 'ready', queuedMessages: [] } as SoloSession,
  }));
  assert.match(html, /Another idea/);
  assert.match(html, /<button(?=[^>]*aria-label="Run")(?=[^>]* disabled=)/);
});

test('chat settings take priority over the last response and stay local to each Solo', () => {
  function chat(provider: SoloSession['provider'], settings?: SoloSession['settings']) {
    return renderToStaticMarkup(createElement(RunComposer, {
      drafts, targetId: 's', projectId: 'project', notify: () => {},
      solo: { id: 's', provider, status: 'idle', settings, telemetry: { model: 'previous', effort: 'medium' } } as SoloSession,
    }));
  }
  const codex = chat('codex', { model: 'next', effort: 'xhigh' });
  assert.match(codex, /aria-label="Codex model and effort, currently next · Extra high"/);
  assert.match(codex, /Another idea/);
  assert.match(chat('codex', { model: '', effort: '' }), /currently previous · Medium/);
  assert.match(chat('claude', { model: 'sonnet', effort: 'max' }), /currently sonnet · Max/);
  assert.match(chat('agy', { model: 'gemini-high', effort: '' }), /Antigravity model, currently gemini-high"/);
  assert.doesNotMatch(chat('acp-custom'), /composer-model-trigger/);
  assert.doesNotMatch(chat('claude'), /composer-model-trigger/);
});

test('a new tab attached to a pre-queue host keeps the draft and Stop without offering a rejected send', () => {
  for (const status of ['running', 'awaiting_approval'] as const) {
    const legacy = render(status, null);
    assert.match(legacy, /needs an update to queue messages/);
    assert.match(legacy, /Another idea/);
    assert.doesNotMatch(legacy, /aria-label="Queue"|Queue a follow-up/);
    assert.match(legacy, /<button(?=[^>]*aria-label="Run")(?=[^>]* disabled=)/);
    if (status === 'running') assert.match(legacy, /aria-label="Cancel run"/);
    const upgraded = render(status, []);
    assert.match(upgraded, /aria-label="Queue"/);
    assert.doesNotMatch(upgraded, /needs an update|<button(?=[^>]*aria-label="Queue")(?=[^>]* disabled=)/);
  }
  const idle = render('idle', null);
  assert.match(idle, /aria-label="Run"/);
  assert.doesNotMatch(idle, /needs an update|<button(?=[^>]*aria-label="Run")(?=[^>]* disabled=)/);
});

test('Solo switches from Run to Queue during a turn without losing the draft or stop control', () => {
  const idle = render('idle', []);
  assert.match(idle, /aria-label="Run"/);
  assert.doesNotMatch(idle, /Queued messages/);
  const busy = render('running');
  assert.match(busy, /aria-label="Queue"/);
  assert.match(busy, /aria-label="Cancel run"/);
  assert.match(busy, /2 queued.*First request.*Second request/s);
  assert.match(busy, /aria-label="Remove queued message 2"/);
  assert.match(busy, /Another idea/);
  assert.doesNotMatch(busy, /Resume queue/);
});

test('paused queues expose resume only when the next turn can start', () => {
  assert.match(render('error'), /Paused.*Resume queue/s);
  assert.match(render('awaiting_approval'), /Waiting for approval/);
  assert.doesNotMatch(render('awaiting_approval'), /Resume queue/);
  assert.match(render('running', [], { status: 'running', message: 'Preparing' }), /aria-label="Queue"/);
  const failed = render('error', pending, { status: 'failed', message: 'Setup failed' });
  assert.match(failed, /Remove queued message 1/);
  assert.doesNotMatch(failed, /Resume queue|aria-label="Queue"/);
});

test('an interrupted turn warns about possible side effects before retry', () => {
  const recovered = render('idle', [{ ...pending[0], interrupted: true }, pending[1]]);
  assert.match(recovered, /Retry &amp; resume/);
  assert.match(recovered, /agent may still be working/);
  assert.match(recovered, /Remove queued message 1/);
  assert.doesNotMatch(recovered, /Resume queue/);
});

test('only large idle Antigravity conversations show a cache warning', () => {
  function followUp(provider: string, contextTokens: number, hours: number) {
    return renderToStaticMarkup(createElement(RunComposer, {
      drafts, targetId: 's', projectId: 'project', notify: () => {},
      solo: { id: 's', status: 'idle', provider, telemetry: { contextTokens },
        updatedAt: new Date(Date.now() - hours * 3600000).toISOString() } as SoloSession,
    }));
  }
  assert.match(followUp('agy', 20000, 2), /save quota/);
  assert.doesNotMatch(followUp('agy', 19999, 3), /save quota/);
  assert.doesNotMatch(followUp('agy', 20000, 1), /save quota/);
  assert.doesNotMatch(followUp('codex', 20000, 3), /save quota/);
});
