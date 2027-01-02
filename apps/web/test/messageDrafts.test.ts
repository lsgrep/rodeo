import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkItem } from '@rodeo/protocol';
import { MessageDrafts } from '../src/components/messageDrafts';

test('Inbox and Solo conversations retain independent edits, line breaks and attachments', async () => {
  const drafts = new MessageDrafts();
  drafts.edit('inbox', { text: 'Launch\n  a new task' });
  drafts.edit('solo:a', { text: 'First idea' });
  assert.equal(drafts.get('solo:b').text, '');
  drafts.edit('solo:b', { text: 'Run again', pastedTexts: ['one\ntwo'] });
  assert.equal(drafts.get('solo:a').text, 'First idea');
  const edited = '  Revised\n\n@[Run · Earlier]  \n';
  drafts.edit('solo:a', { text: edited });

  await drafts.submit('solo:b', async () => ({ ok: true }));
  assert.equal(drafts.get('solo:b').text, '');
  assert.deepEqual(drafts.get('solo:b').pastedTexts, []);
  assert.equal(drafts.get('solo:a').text, edited);
  assert.equal(drafts.get('inbox').text, 'Launch\n  a new task');

  drafts.edit('solo:a', { text: '' });
  assert.equal(drafts.get('solo:a').text, '');
  assert.equal(drafts.get('inbox').text, 'Launch\n  a new task');
});

test('failed sends and launches retain the original draft for retry', async () => {
  const drafts = new MessageDrafts();
  for (const key of ['inbox', 'solo:a'] as const) {
    const text = ' Try again\n';
    const file = new File(['screenshot'], 'pasted.png', { type: 'image/png' });
    drafts.edit(key, { text, pastedTexts: ['pasted\ntext'], files: [file] });
    const original = drafts.get(key);
    await assert.rejects(drafts.submit(key, async () => { throw new Error('offline'); }), /offline/);
    assert.deepEqual(drafts.get(key), original);
    await assert.rejects(drafts.submit(key, async () => ({ ok: false })));
    assert.deepEqual(drafts.get(key), original);
    await drafts.submit(key, async () => ({ ok: true }));
    assert.equal(drafts.get(key).text, '');
    assert.deepEqual(drafts.get(key).files, []);
  }
});

test('returning mid-send cannot submit twice or clear a different or newer draft', async () => {
  const drafts = new MessageDrafts();
  drafts.edit('solo:b', { text: 'Send this' });
  const request = Promise.withResolvers<{ ok: boolean }>();
  const pending = drafts.submit('solo:b', () => request.promise);
  drafts.edit('solo:a', { text: 'Still writing' });
  assert.equal(drafts.get('solo:b').sending, true);
  assert.equal(drafts.get('solo:b').text, 'Send this');
  await drafts.submit('solo:b', async () => assert.fail('duplicate send'));
  request.resolve({ ok: true });
  await pending;
  assert.equal(drafts.get('solo:b').text, '');
  assert.equal(drafts.get('solo:a').text, 'Still writing');

  drafts.edit('inbox', { text: 'Launch this' });
  const launch = drafts.submit('inbox', async () => ({ ok: true }));
  drafts.edit('inbox', { text: 'A new work item' });
  await launch;
  assert.equal(drafts.get('inbox').text, 'A new work item');
  assert.equal(drafts.get('inbox').sending, false);
});

test('an Inbox draft from an issue keeps the issue for retries and clears it after launch', async () => {
  const drafts = new MessageDrafts();
  const issue: WorkItem = {
    id: 'jira-7', source: 'jira', kind: 'issue', project: 'WEB', reference: 'WEB-7',
    title: 'Fix login', url: 'https://tracker.test/browse/WEB-7', updatedAt: '',
  };
  drafts.edit('inbox', { text: `Fix login ${issue.url}`, issue });
  await assert.rejects(drafts.submit('inbox', async () => ({ ok: false })));
  assert.equal(drafts.get('inbox').issue, issue);
  assert.equal(drafts.get('solo:other').issue, undefined);
  await drafts.submit('inbox', async () => ({ ok: true }));
  assert.equal(drafts.get('inbox').issue, undefined);
});

test('quick commands append to the selected draft without sending or replacing attachments', async () => {
  const drafts = new MessageDrafts();
  drafts.edit('solo:a', { text: 'Check first', pastedTexts: ['reference'] });
  assert.ok(drafts.appendCommand('a', 'Continue'));
  assert.equal(drafts.get('solo:a').text, 'Check first\nContinue');
  assert.deepEqual(drafts.get('solo:a').pastedTexts, ['reference']);
  assert.equal(drafts.get('solo:b').text, '');
  await drafts.submit('solo:a', async () => {
    assert.equal(drafts.appendCommand('a', 'Retry'), false);
    return { ok: true };
  });
  assert.equal(drafts.get('solo:a').text, '');
});
