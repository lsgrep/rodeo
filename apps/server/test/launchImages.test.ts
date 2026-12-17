import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchImageLimits, launchPromptBlocks } from '@rodeo/protocol';
import { prepareFollowUp, prepareLaunch, readAttachment, withImagePaths, withPastedText } from '../src/services/launchImages.js';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

test('text-only launches are unchanged and pasted files stay private to each launch', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-images-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const plain = await prepareLaunch(home, 'Check this', undefined);
  assert.equal(plain.prompt, 'Check this');
  assert.deepEqual(await readdir(home), []);

  const first = await prepareLaunch(home, 'Check this', [png, png]);
  const second = await prepareLaunch(home, 'Compare', [png]);
  assert.equal(first.imagePaths.length, 2);
  assert.notEqual(first.imagePaths[0], first.imagePaths[1]);
  assert(!first.prompt.includes('base64'));
  for (const file of first.imagePaths) {
    assert(first.prompt.includes(file));
    assert.equal((await stat(file)).mode & 0o077, 0);
    assert.equal((await readFile(file)).toString('base64'), png.split(',')[1]);
  }
  await first.discard();
  await assert.rejects(stat(first.imagePaths[0]), { code: 'ENOENT' });
  assert((await stat(second.imagePaths[0])).isFile());
});

test('invalid pasted files and oversized batches are rejected before writing', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-images-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const large = Buffer.alloc(launchImageLimits.bytes / 2 + 1);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(large);
  const data = 'data:image/png;base64,' + large.toString('base64');
  for (const images of [png, [png, '/tmp/file'], [png + '!'], [png.replace('png', 'jpeg')],
    [null], Array(launchImageLimits.count + 1).fill(png), [data, data]]) {
    await assert.rejects(prepareLaunch(home, 'Check this', images), { statusCode: 400 });
  }
  assert.deepEqual(await readdir(home), []);
});

test('follow-up images survive a rewritten worker instruction and stay scoped to the turn', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-reply-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const message = await prepareFollowUp(home, { text: 'Compare these', images: [png, png] });
  assert.equal(message.imagePaths.length, 2);
  assert.equal(withImagePaths(message.prompt, message.imagePaths), message.prompt);
  const rewritten = withImagePaths('Investigate', message.imagePaths);
  for (const file of message.imagePaths) assert.ok(rewritten.includes(file));
  const imageOnly = await prepareFollowUp(home, { images: [png] });
  assert.match(imageOnly.prompt, /^Describe the attached images/);
  assert.ok(!message.imagePaths.includes(imageOnly.imagePaths[0]));
  const plain = await prepareFollowUp(home, { text: 'Continue' });
  assert.deepEqual(plain.imagePaths, []);
  assert.equal(plain.prompt, 'Continue');
  assert.throws(() => prepareFollowUp(home, { text: ' ', images: [] }), { statusCode: 400 });
  await assert.rejects(prepareFollowUp(home, { images: ['/tmp/file'] }), { statusCode: 400 });
});

test('pasted text keeps its exact layout inside a fence longer than any backtick run', async t => {
  const pasted = 'def f():\n    return "```"\n\n\tdone\n';
  const prompt = withPastedText('Fix this', [pasted, '@[not a mention]']);
  assert.equal(prompt, 'Fix this\n\n[Pasted text 1]\n````\ndef f():\n    return "```"\n\n\tdone\n````'
    + '\n\n[Pasted text 2]\n```\n@[not a mention]\n```');
  assert.equal(withPastedText('Fix this', undefined), 'Fix this');
  for (const texts of ['x', [1], [' '], Array(9).fill('x'), ['x'.repeat(200_001)]])
    assert.throws(() => withPastedText('Fix this', texts), { statusCode: 400 });

  const home = await mkdtemp(join(tmpdir(), 'rodeo-text-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const textOnly = await prepareFollowUp(home, { texts: ['a\nb'] });
  assert.equal(textOnly.prompt, 'Use the pasted text below.\n\n[Pasted text 1]\n```\na\nb\n```');
  assert.deepEqual(await readdir(home), []);
});

test('the transcript can read back a launch image but nothing outside its own folder', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-attachment-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { imagePaths } = await prepareLaunch(home, 'Check this', [png]);
  const [dir, file] = imagePaths[0].split('/').slice(-2);
  const found = await readAttachment(home, dir, file);
  assert.equal(found?.type, 'image/png');
  assert.equal(found?.data.toString('base64'), png.split(',')[1]);
  for (const [d, f] of [[dir, 'image-9.png'], ['..', file], [dir, '../' + file], ['launch-x/..', file], [dir, 'image-1.svg']])
    assert.equal(await readAttachment(home, d, f), undefined);
});

test('follow-ups resolve selected references like a launch and reject unselected tokens', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-reply-refs-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const token = '@[Run · Fix login]';
  const entries = [{
    kind: 'run' as const, id: 'r1', title: 'Fix login', context: '', token,
    resolve: () => ({ details: { status: 'done' } }),
  }];
  let loaded = 0;
  const catalog = () => (loaded++, entries);
  const mentions = [{ kind: 'run', id: 'r1', token }];

  const reply = await prepareFollowUp(home, { text: `Compare with ${token}`, mentions }, catalog);
  assert.ok(reply.prompt.startsWith(`Compare with ${token}\n\n${launchPromptBlocks.references}`));
  assert.match(reply.prompt, /"id":"r1".*"status":"done"/);

  const mentionOnly = await prepareFollowUp(home, { text: token, texts: ['log'], mentions }, catalog);
  assert.ok(mentionOnly.prompt.startsWith(`${token} Use the pasted text below.`));
  assert.throws(() => prepareFollowUp(home, { text: token, mentions }, catalog), { statusCode: 400 });

  await assert.rejects(prepareFollowUp(home, { text: `See ${token}` }, catalog), { statusCode: 400 });
  await assert.rejects(
    prepareFollowUp(home, { text: 'See @[Run · Other]', mentions: [{ kind: 'run', id: 'x', token: '@[Run · Other]' }] }, catalog),
    { statusCode: 409 }
  );
  const plain = await prepareFollowUp(home, { text: 'Continue' }, catalog);
  assert.equal(plain.prompt, 'Continue');
  assert.equal(loaded, 3);
});
