import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { launchImageLimits } from '@rodeo/protocol';
import { dropFiles, messageAttachments, preventFileNavigation } from '../src/components/LaunchImages';
import { MessageDrafts, type DraftKey } from '../src/components/messageDrafts';

const notes = new File(['one\ntwo'], 'notes.ts');
const photo = new File(['photo'], 'screen.png', { type: 'image/png' });

function transfer(...files: File[]) {
  return { files, items: [], types: ['Files'] } as unknown as DataTransfer;
}

function attachments(drafts: MessageDrafts, key: DraftKey) {
  return messageAttachments({
    ...drafts.get(key),
    edit: changes => drafts.edit(key, changes),
    submit: send => drafts.submit(key, send),
  }, assert.fail);
}

test('Inbox and Solo drops append to just the target draft and keep pasted content', () => {
  const drafts = new MessageDrafts();
  for (const key of ['inbox', 'solo:a'] as const) {
    drafts.edit(key, { text: 'Compare', pastedTexts: ['earlier paste'] });
    dropFiles(drafts, key, transfer(notes));
    assert.equal(attachments(drafts, key).imageAttached, false);
    dropFiles(drafts, key, transfer(photo, notes));
    const current = attachments(drafts, key);
    assert.equal(current.imageAttached, true);
    assert.deepEqual(drafts.get(key).files, [notes, photo, notes]);
    assert.equal(drafts.get(key).text, 'Compare');
    assert.deepEqual(current.texts(), ['earlier paste']);
    const html = renderToStaticMarkup(current.previews);
    assert.match(html, /aria-label="Remove notes.ts"/);
    assert.match(html, /<img alt="screen.png"/);
    assert.match(html, /earlier paste/);
  }
  assert.equal(drafts.get('inbox').files.length, 3);
  assert.deepEqual(drafts.get('solo:b').files, []);
});

test('folders, empty files and batches exceeding combined limits leave the draft unchanged', () => {
  const drafts = new MessageDrafts();
  drafts.edit('inbox', { files: [photo] });
  const original = drafts.get('inbox');
  const folder = { files: [notes], items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] };
  assert.match(dropFiles(drafts, 'inbox', folder as unknown as DataTransfer)!, /folders/);
  assert.match(dropFiles(drafts, 'inbox', transfer(notes, new File([], 'empty')))!, /non-empty/);
  assert.match(dropFiles(drafts, 'inbox', transfer(...Array(launchImageLimits.count).fill(notes)))!, /8 files/);
  const large = { size: launchImageLimits.bytes } as File;
  assert.match(dropFiles(drafts, 'inbox', transfer(large))!, /16 MB/);
  assert.equal(drafts.get('inbox'), original);
});

test('a drop during send cannot change or resurrect the pending draft', async () => {
  const drafts = new MessageDrafts();
  drafts.edit('solo:s', { files: [notes] });
  const sending = drafts.submit('solo:s', async () => ({ ok: true }));
  dropFiles(drafts, 'solo:s', transfer(photo));
  assert.deepEqual(drafts.get('solo:s').files, [notes]);
  await sending;
  assert.deepEqual(drafts.get('solo:s').files, []);
});

test('missed file drops prevent navigation without interfering with text drags or accepted drops', () => {
  for (const [type, accepted] of [['Files', false], ['Files', true], ['text/plain', false]] as const) {
    const dataTransfer = { types: [type], dropEffect: 'copy' };
    let blocked = false;
    preventFileNavigation({
      defaultPrevented: accepted, dataTransfer, preventDefault() { blocked = true; },
    } as unknown as Parameters<typeof preventFileNavigation>[0]);
    assert.equal(blocked, type === 'Files' && !accepted);
    assert.equal(dataTransfer.dropEffect, blocked ? 'none' : 'copy');
  }
});
