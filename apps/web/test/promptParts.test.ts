import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchPromptBlocks } from '@rodeo/protocol';
import { withImagePaths, withPastedText } from '../../server/src/services/launchImages.ts';
import { parseMentionToken, promptParts, remarkMentions } from '../src/components/promptParts.ts';

const project = {
  reference: '@[Project · Rodeo]',
  id: 'rodeo',
  context: 'Rodeo',
  details: { primaryRepo: '/code/rodeo', goals: ['Solve hard problems'] },
};
const goal = { reference: '@[Goal · Solve hard problems]', id: 'g', context: 'Rodeo', details: { brief: 'x'.repeat(9000) } };
// Older launches cut long records mid-JSON.
const records = [JSON.stringify(project), JSON.stringify(goal).slice(0, 5999) + '…'];

test('a launched prompt splits back into the request and its attachments', () => {
  const request = 'Use ' + project.reference + ' and ' + goal.reference + '\nkeep `code`';
  const task = request + '\n\n' + launchPromptBlocks.references + records.join('\n');
  const pasted = withPastedText(task, ['a\n```b```', 'second']);
  const prompt = withImagePaths(pasted, ['/home/.rodeo/attachments/launch-AbC123/image-1.png', '/tmp/x.webp']);
  const parts = promptParts(prompt);
  assert.equal(parts.request, request);
  assert.deepEqual(promptParts(prompt + launchPromptBlocks.codexToolingSuffix), parts);
  assert.deepEqual(
    parts.references.map((r) => [r.token, r.kind, r.title, r.context]),
    [
      ['@[Project · Rodeo]', 'project', 'Rodeo', 'Rodeo'],
      ['@[Goal · Solve hard problems]', 'goal', 'Solve hard problems', 'Rodeo'],
    ]
  );
  assert.deepEqual(parts.references[0].details, project.details);
  assert.equal(parts.references[1].truncated, true);
  assert.equal(parts.references[1].inspect, undefined);
  assert.equal(typeof parts.references[1].details, 'string', 'shortened records keep their raw text');
  assert.deepEqual(parts.texts, ['a\n```b```', 'second']);
  assert.deepEqual(parts.images, ['/home/.rodeo/attachments/launch-AbC123/image-1.png', '/tmp/x.webp']);
});

test('ordinary messages and look-alike text stay in the request', () => {
  for (const text of [
    'Plain request',
    'Talk about [Rodeo references] and [Pasted text 1] inline',
    'Explain this' + launchPromptBlocks.codexToolingSuffix + '\n\nWhy is it here?',
    'Use this rule\n\n[CLI Tooling Rule: Run tests locally.]',
    'Broken\n\n[Pasted text 1]\n```\nnever closed',
  ])
    assert.deepEqual(promptParts(text), { request: text, references: [], texts: [], images: [] });
  const follow = withImagePaths('Describe the attached images.', ['/a/image-1.png']);
  assert.deepEqual(promptParts(follow).images, ['/a/image-1.png']);
});

test('mention tokens resolve to a kind only when the label is a known reference type', () => {
  assert.deepEqual(parseMentionToken('@[Shared rule · Format · x1]'), {
    kind: 'rule',
    title: 'Format · x1',
  });
  assert.equal(parseMentionToken('@[Nope · Thing]'), undefined);
  assert.equal(parseMentionToken('@[Project]'), undefined);
});

test('mentions in prose become marked elements while code keeps the literal token', () => {
  const text = (value: string) => ({ type: 'text', value });
  const tree = {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          text('Use @[Project · Rodeo] with @[Nope · X]'),
          { type: 'inlineCode', value: '@[Run · x]' },
          { type: 'strong', children: [text('@[Goal · A]')] },
        ],
      },
    ],
  };
  remarkMentions()(tree);
  const [paragraph] = tree.children;
  assert.deepEqual(
    paragraph.children.map((n) => [n.type, 'value' in n ? n.value : undefined]),
    [
      ['text', 'Use '],
      ['mention', undefined],
      ['text', ' with @[Nope · X]'],
      ['inlineCode', '@[Run · x]'],
      ['strong', undefined],
    ]
  );
  assert.deepEqual(paragraph.children[1], {
    type: 'mention',
    data: { hName: 'mark', hProperties: { dataKind: 'project', title: '@[Project · Rodeo]' } },
    children: [text('Rodeo')],
  });
  assert.equal((paragraph.children[4] as { children: { type: string }[] }).children[0].type, 'mention');
});

test('a shortened pipeline preview keeps its exact identity and snapshot path in a native transcript', () => {
  const reference = '@[Pipeline · Launch]';
  const inspect = { path: '/tmp/launch context/reference-1.json', contents: 'All stages' };
  const record = { reference, id: 'p1', truncated: true, inspect, details: { status: 'completed' } };
  const request = 'Review ' + reference;
  const suffix = '\n\nAdditional CLI instructions';
  const parts = promptParts(request + '\n\n' + launchPromptBlocks.references +
    launchPromptBlocks.inspection + JSON.stringify(record) + suffix);
  assert.equal(parts.request, request + suffix);
  assert.equal(parts.references[0].kind, 'pipeline');
  assert.equal(parts.references[0].id, record.id);
  assert.equal(parts.references[0].truncated, true);
  assert.deepEqual(parts.references[0].inspect, inspect);
  assert.deepEqual(parts.references[0].details, record.details);
});

test('mixed media paths stay out of the displayed request', () => {
  const files = ['/tmp/image-1.png', '/tmp/video-1.mov'];
  const parts = promptParts(withPastedText('Compare', ['notes']) + '\n\n' + launchPromptBlocks.media + files.join('\n'));
  assert.equal(parts.request, 'Compare');
  assert.deepEqual(parts.texts, ['notes']);
  assert.deepEqual(parts.images, files);
});
