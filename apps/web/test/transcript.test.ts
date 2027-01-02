import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { launchPromptBlocks, type LiveRunProgress, type SwarmMessage } from '@rodeo/protocol';
import { withImagePaths, withPastedText } from '../../server/src/services/launchImages.ts';
import { groupTranscript, Transcript, type StepExpandMode } from '../src/components/Transcript.tsx';
import { splitStableMarkdownBlocks } from '../src/components/MarkdownView.tsx';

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

test('the pending reply becomes a single accessible wave, then yields to text or live steps', () => {
  const prompt = turn(1, 'Check the build', 'user');
  const reply = turn(2, '…', 'assistant');
  const live: LiveRunProgress = {
    targetId: 'session', messageId: reply.id, provider: 'claude', phase: 'starting',
    stepCount: 0, headline: 'Starting CLAUDE CLI…', startedAtMs: 0, lastEventAtMs: 0,
  };
  const renderLive = (progress?: LiveRunProgress, mode: StepExpandMode = 'compact', messages = [prompt, reply]) =>
    renderToStaticMarkup(createElement(Transcript, {
      messages, live: progress, session: { status: 'running' }, mode, highlight: '',
    }));
  for (const html of [renderLive(), renderLive(live), renderLive(live, 'messages'), renderLive(live, 'recent', [prompt])]) {
    assert.equal(html.match(/class="reply-status" role="status"/g)?.length, 1);
    assert.match(html, /<svg [^>]*aria-hidden="true">.*<\/svg>Starting/);
    assert.doesNotMatch(html, /…|run-wave|activity-heading/);
  }
  const thinking = { ...live, phase: 'thinking' } as const;
  assert.match(renderLive(thinking), /Thinking/);
  const streamed = renderLive(thinking, 'compact', [prompt, { ...reply, text: '**Checking** now' }]);
  assert.match(streamed, /<strong>Checking<\/strong> now/);
  assert.doesNotMatch(streamed, /reply-status|Starting|Thinking/);

  const tools: LiveRunProgress = {
    ...live, phase: 'tool_running', stepCount: 1, headline: 'Reading files',
    recentSteps: [{ kind: 'tool_call', index: 1, title: 'Read file', timestamp: reply.createdAt }],
  };
  const activity = renderLive(tools, 'recent', [prompt, { ...reply, text: 'Running tools…' }]);
  assert.match(activity, /Live · 1 step/);
  assert.match(activity, /Read file/);
  assert.doesNotMatch(activity, /reply-status|…/);
  const chat = renderLive(tools, 'messages');
  assert.match(chat, /Using tool/);
  assert.doesNotMatch(chat, /…|Read file|activity-heading/);
});

test('only the current agent placeholder animates, never literal punctuation in history', () => {
  const earlier = turn(1, '…', 'assistant');
  const prompt = turn(2, '…', 'user');
  const messages = [earlier, prompt, turn(3, '…', 'assistant')];
  assert.doesNotMatch(render('compact', '', messages), /reply-status/);
  const active = (messages: SwarmMessage[]) => renderToStaticMarkup(createElement(Transcript, {
    messages, mode: 'compact', session: { status: 'running' }, highlight: '',
  }));
  assert.equal(active(messages).match(/<p>…<\/p>/g)?.length, 2);
  assert.doesNotMatch(active([earlier, prompt]), /reply-status/);
  assert.doesNotMatch(active([{ ...earlier, provider: 'system' }]), /reply-status/);
  assert.doesNotMatch(active([turn(4, '…')]), /reply-status/);
});

test('the inline mention and the attachment open the same saved workspace ID', () => {
  const records = [
    { reference: '@[Pipeline · Compare tools]', id: 'pipe-96927351', details: { stages: [{ title: 'Compare' }] } },
    { reference: '@[Routine · Check usage]', id: 'daily #1' },
    { reference: '@[Goal · Growth]', id: 'g1' },
  ];
  const request = records.map(r => r.reference).join(' ') + ' What should we do next?';
  const prompt = request + '\n\n' + launchPromptBlocks.references + launchPromptBlocks.inspection +
    records.map(r => JSON.stringify(r)).join('\n') + launchPromptBlocks.codexToolingSuffix;
  const html = render('compact', '', [turn(1, prompt, 'user')]);
  for (const hash of ['#pipelines/pipe-96927351', '#routines/daily%20%231', '#goals/g1']) {
    assert.equal(html.split('href="' + hash + '"').length - 1, 2, hash);
  }
  assert.match(html, /aria-label="Saved details for Compare tools"/);
  assert.doesNotMatch(html, /Rodeo references|CLI Tooling Rule|&quot;stages&quot;/);
});

test('mention links stay scoped to resolved user references and never nest in Markdown links', () => {
  const token = '@[Pipeline · Same title]';
  const request = 'Review ' + token + ' and [' + token + '](https://example.org)';
  const prompt = (id?: string) => request + '\n\n' + launchPromptBlocks.references +
    JSON.stringify({ reference: token, id });
  const html = render('compact', '', [
    turn(1, prompt('pipe-first'), 'user'),
    turn(2, token, 'assistant'),
    turn(3, prompt('pipe-second'), 'user'),
    turn(4, prompt(), 'user'),
  ]);
  assert.equal(html.match(/href="#pipelines\/pipe-first"/g)?.length, 2);
  assert.equal(html.match(/href="#pipelines\/pipe-second"/g)?.length, 2);
  assert.equal(html.match(/href="https:\/\/example.org"/g)?.length, 3);
  assert.doesNotMatch(html, /#pipelines\/(undefined|Same)/);
  assert.match(html, /<button type="button" class="mention-artifact" aria-expanded="false"/);
});

test('launch and follow-up attachments render identically after Codex history sync', () => {
  const suffix =
    '\n\n[CLI Tooling Rule: Prefer local CLI tools, unit test runners, git, and GitHub CLI (`gh`) over desktop GUI or browser automation.]';
  const messages = [
    turn(1, withImagePaths('Check this', ['/home/.rodeo/attachments/launch-AbC123/image-1.png']), 'user'),
    turn(2, 'Checked', 'assistant'),
    turn(3, withPastedText('Check again', ['sample output']), 'user'),
    turn(4, 'All done', 'assistant'),
    turn(5, 'Merge those', 'user'),
  ];
  const local = render('compact', '', messages);
  assert.match(local, /src="\/api\/attachments\/launch-AbC123\/image-1.png"/);
  assert.match(local, /Pasted text/);
  const synced = messages.map(m => m.provider === 'user' ? { ...m, text: m.text + suffix } : m);
  assert.equal(render('compact', '', synced), local);
});

test('dropped documents show file cards without requesting image previews', () => {
  const path = '/home/.rodeo/attachments/launch-AbC123/file-1/report.pdf';
  const message = 'Review\n\n' + launchPromptBlocks.media + path;
  const html = render('compact', '', [turn(1, message, 'user')]);
  assert.match(html, />File</);
  assert.match(html, />report.pdf</);
  assert.doesNotMatch(html, /src="\/api\/attachments|Inspect the attached media/);
});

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
  assert.match(compact, /data-kind="error"/);
  assert.match(compact, /<strong>Search<\/strong>/);
  assert.doesNotMatch(compact, /activity-warning|403 Permission denied|property_id|step-body|pwd/);
  assert.match(render('all'), /403 Permission denied/);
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
  assert.doesNotMatch(compact, /activity-warning|Report failed|success|step-body/);
});

test('full activity includes file changes, shell errors and truncated error responses', () => {
  const all = render('all', '', [
    turn(1, 'Edit {"old_string":"prior","new_string":"replacement"}'),
    turn(2, '$ npm run test\nExit code 1'),
    turn(3, '{"error":"Rate limit exceeded'),
  ]);
  assert.match(all, /class="removed">prior/);
  assert.match(all, /class="added">replacement/);
  assert.equal(all.match(/class="activity-step" data-kind="error"/g)?.length, 2);
  assert.match(all, /Rate limit exceeded/);
});

test('Codex file changes, shell exit precedence, thinking snippets and system notes parse honestly', () => {
  const entries = groupTranscript(
    [
      turn(1, '✻ Thinking: weighing options'),
      turn(2, 'System: Conversation compacted'),
      turn(3, '$ rg "error:" src\nerror: matched text in source'),
      turn(4, '$ cargo test\nExit code 101\nfailed'),
      turn(5, 'fileChange {"changes":[{"path":"/repo/src/app.ts","kind":"update","diff":"-old\\n+new"}]}'),
    ],
    '',
    false
  );
  const steps = entries[0].steps!;
  assert.deepEqual(
    steps.map((s) => [s.kind, s.label, s.title]),
    [
      ['note', 'Thinking', 'weighing options'],
      ['note', 'System', 'Conversation compacted'],
      ['call', 'Shell', 'rg "error:" src'],
      ['error', 'Error', 'Exit code 101 · cargo test'],
      ['change', 'File change', 'src/app.ts'],
    ]
  );
  assert.match(steps[4].body!, /-old\n\+new/);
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
  const result = (code: number, mode: StepExpandMode = 'compact') =>
    render(mode, '', [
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
  assert.match(result(1), /data-kind="error"/);
  assert.doesNotMatch(result(1), /activity-warning|Command exited with code 1/);
  assert.match(result(1, 'all'), /Command exited with code 1/);
  const denied = (mode: StepExpandMode) =>
    render(mode, '', [{
      ...turn(1, 'Created At: now\nCompleted At: later\nEncountered error in step execution: permission check failed for unsandboxed "git status"'),
      provider: 'agy',
    }]);
  assert.match(denied('compact'), /data-kind="error"/);
  assert.doesNotMatch(denied('compact'), /activity-warning|needed approval|git status/);
  assert.match(denied('all'), /needed approval/);
});

test('both sides of a transcript open local file links in a preview and keep web links external', () => {
  const html = render('compact', '', [
    turn(1, 'Check [the source](app.ts:3)', 'user'),
    turn(2, 'Created [RIP-0014](file:///repo/docs/Proposal%2014.md) and [tests](/repo/check.ts#L8). ' +
      'See [the issue](https://example.com/issue).', 'assistant'),
  ]);
  assert.equal(html.match(/aria-haspopup="dialog"/g)?.length, 3);
  assert.match(html, /title="\/repo\/docs\/Proposal 14.md">RIP-0014/);
  assert.match(html, /href="https:\/\/example.com\/issue" target="_blank"/);
  assert.doesNotMatch(html, /href="(?:file:|\/repo|app.ts)/);
});

test('answered turns collapse tool previews but retain questions and searchable logs', () => {
  const messages = [
    'ask_question {"questions":[{"question":"Which environment?"}]}',
    'run_command {"CommandLine":"pwd","toolSummary":"Inspect workspace"}',
  ].map((text, i): SwarmMessage => ({ ...turn(i, text), provider: 'agy' }));
  messages.push(turn(3, 'Finished checking.', 'assistant'));
  const compact = render('compact', '', messages);
  assert.match(compact, /Which environment/);
  assert.match(compact, /Finished checking/);
  assert.doesNotMatch(compact, /Inspect workspace/);
  assert.match(render('all', '', messages), /Inspect workspace/);
});

test('groupTranscript reuses cached parsed steps across streaming re-renders and caps huge tool bodies', () => {
  const first = groupTranscript(conversation, '', false);
  const second = groupTranscript([...conversation, turn(9, 'Streaming…', 'assistant')], '', false);
  assert.equal(first[1]?.steps?.[0], second[1]?.steps?.[0]);
  assert.equal(first[1]?.steps?.[1], second[1]?.steps?.[1]);

  const huge = turn(1, 'x'.repeat(12_000));
  const html = render('all', '', [huge]);
  assert.match(html, /Show full output/);
  assert.ok(!html.includes('x'.repeat(9_000)));
});

test('splitStableMarkdownBlocks freezes completed prefix blocks outside fences, tables, and reference links', () => {
  const sectionA = '## Section A\n\n' + 'Paragraph text with **bold** details.\n\n'.repeat(80) + '```ts\nconst x = 1;\n\nconst y = 2;\n```\n';
  const sectionB = '## Section B\n\nStreaming tail paragraph';
  const blocks1 = splitStableMarkdownBlocks(sectionA + '\n' + sectionB);
  const blocks2 = splitStableMarkdownBlocks(sectionA + '\n' + sectionB + ' grows...');
  assert.ok(blocks1.length >= 2);
  assert.equal(blocks1[0], blocks2[0], 'frozen prefix chunk keeps exact string identity across delta ticks');

  const withRefDef = sectionA + '\n[docs]: https://rdo.run\n';
  assert.equal(splitStableMarkdownBlocks(withRefDef).length, 1, 'reference link definitions keep single-document scope');
});
