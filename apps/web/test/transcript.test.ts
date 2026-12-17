import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SwarmMessage } from '@rodeo/protocol';
import { groupTranscript, Transcript, type StepExpandMode } from '../src/components/Transcript.tsx';

function turn(n: number, text: string, roleKind: SwarmMessage['roleKind'] = 'tool'): SwarmMessage {
  return {
    id: 'm' + n,
    targetId: 'session',
    turnNumber: n,
    roleKind,
    provider: roleKind === 'user' ? 'user' : 'claude',
    author: roleKind === 'user' ? 'You' : 'Claude',
    text,
    createdAt: '2026-12-12T07:00:00Z',
  };
}

const conversation = [
  turn(1, 'Check visitors', 'user'),
  turn(2, 'mcp__google-analytics__run_report {"property_id":123}'),
  turn(3, 'mcp__search_console__search_analytics {"query":"clicks"}'),
  turn(4, '{"result":[],"error":null}'),
  turn(5, JSON.stringify({ error: "Failed to execute tool 'run_report': 403 Permission denied" })),
  turn(6, '**Search** returned no results.', 'assistant'),
  turn(7, 'Bash {"description":"Locate the project","command":"pwd"}'),
  turn(8, '/workspace'),
];

function render(mode: StepExpandMode, highlight = '', messages = conversation) {
  return renderToStaticMarkup(createElement(Transcript, { messages, mode, highlight }));
}

test('activity preserves interleaved calls and results and stops at messages', () => {
  const entries = groupTranscript(conversation, '', false);
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries[1].steps?.map((s) => [s.id, s.label]),
    [
      ['m2', 'Google Analytics'],
      ['m3', 'Search Console'],
      ['m4', 'Output'],
      ['m5', 'Error'],
    ]
  );
  const compact = render('compact');
  assert.match(compact, /4 steps/);
  assert.match(compact, /1 error</);
  assert.match(compact, /403 Permission denied/);
  assert.match(compact, /<strong>Search<\/strong>/);
  assert.doesNotMatch(compact, /property_id|step-body|pwd/);
});

test('search reveals matching raw steps, and each display mode respects message boundaries', () => {
  const match = render('compact', 'PROPERTY_ID');
  assert.match(match, /msg-highlight/);
  assert.match(match, /property_id/);
  assert.equal(match.match(/class="step-body"/g)?.length, 1);
  const recent = render('recent');
  assert.doesNotMatch(recent, /property_id/);
  assert.match(recent, /pwd/);
  assert.equal(render('all').match(/class="step-body"/g)?.length, 6);
  const chat = render('messages');
  assert.doesNotMatch(chat, /activity-toggle|403|pwd/);
  assert.match(chat, /Check visitors/);
});

test('long runs keep errors in the trace and avoid mounting folded outputs', () => {
  const messages = Array.from({ length: 220 }, (_, i) =>
    turn(i, '{"error":null,"result":"success"}')
  );
  messages[218] = turn(218, '{"error":{"code":500,"message":"Report failed"}}');
  const compact = render('compact', '', messages);
  assert.equal(compact.match(/<rect/g)?.length, 28);
  assert.match(compact, /data-kind="error"/);
  assert.match(compact, /Report failed/);
  assert.doesNotMatch(compact, /success|step-body/);
});

test('full activity includes file changes, shell errors and truncated error responses', () => {
  const all = render('all', '', [
    turn(1, 'Edit {"old_string":"prior","new_string":"replacement"}'),
    turn(2, '$ npm run test\nExit code 1'),
    turn(3, '{"error":"Rate limit exceeded'),
  ]);
  assert.match(all, /class="removed">prior/);
  assert.match(all, /class="added">replacement/);
  assert.match(all, /2 errors/);
  assert.match(all, /Rate limit exceeded/);
});

test('Antigravity tool-only turns show questions, plans and recent work in compact mode', () => {
  const messages = [
    'ask_question {"questions":[{"question":"What should restart?","options":["Preview","Server"]}]}',
    'run_command {"CommandLine":"pwd","toolSummary":"Inspect workspace"}',
    'Created At: now\nCompleted At: later\nCommand exited with code 0.\n\nCommand output:\n/workspace',
    'update_steps {"steps":[{"title":"Build","status":"in_progress"}]}',
    'update_steps {"steps":[{"title":"Test","status":"in_progress"}]}',
    'edit_file {"Path":"/project/src/app.ts","Target":"old code","Replacement":"new code"}',
    'write_file {"Path":"/project/src/page.ts","Content":"page source"}',
    'Created At: now\nCompleted At: later\nCreated file.',
  ].map((text, i): SwarmMessage => ({ ...turn(i, text), provider: 'agy' }));
  const compact = render('compact', '', messages);
  for (const title of [
    'What should restart?',
    '• Preview',
    'Inspect workspace',
    'Test',
    'src/app.ts',
    'src/page.ts',
    'Created file.',
  ])
    assert.ok(compact.includes(title), title);
  assert.doesNotMatch(compact, /Build|page source|old code|Created At/);
  const all = render('all', '', messages);
  assert.match(all, /\$ pwd/);
  assert.match(all, /class="removed">old code/);
  assert.match(all, /class="added">new code/);
  assert.match(all, /class="added">page source/);
  assert.match(render('compact', 'workspace', messages), /Command output:/);
  assert.doesNotMatch(render('messages', '', messages), /Preview|Inspect workspace/);
});

test('Antigravity command results surface output and failed exits', () => {
  const result = (code: number) =>
    render('compact', '', [
      {
        ...turn(
          1,
          'Created At: now\nCompleted At: later\nCommand exited with code ' +
            code +
            '.\n\nCommand output:\nfirst line\nsecond line'
        ),
        provider: 'agy',
      },
    ]);
  assert.match(result(0), /first line/);
  assert.doesNotMatch(result(0), /second line/);
  assert.match(result(1), /1 error</);
});
