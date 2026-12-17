import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveLaunchContext, type launchReferences } from './launchReferences.js';
import { launchImageLimits, launchPromptBlocks, launchTextLimits } from '@rodeo/protocol';

// Allow for base64 expansion plus the original text request budget, only on endpoints that accept images.
export const launchBodyLimit = 1024 * 1024 + Math.ceil(launchImageLimits.bytes * 4 / 3);

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function decodeImage(url: unknown) {
  if (typeof url !== 'string') invalid('Expected a pasted image.');
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(url);
  if (!prefix) invalid('Paste a PNG, JPEG or WebP image.');
  const encoded = url.slice(prefix[0].length);
  const data = Buffer.from(encoded, 'base64');
  const ext = prefix[1];
  const matches = ext === 'png'
    ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : ext === 'jpeg'
      ? data.subarray(0, 3).toString('hex') === 'ffd8ff'
      : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
  if (!matches || data.toString('base64') !== encoded) invalid('Invalid pasted image data.');
  return { data, ext };
}

export function withPastedText(instruction: string, texts: unknown) {
  if (texts === undefined || (Array.isArray(texts) && !texts.length)) return instruction;
  if (!Array.isArray(texts) || texts.length > launchTextLimits.count || texts.some(t => typeof t !== 'string' || !t.trim()))
    invalid(`Attach up to ${launchTextLimits.count} pasted texts per message.`);
  if (texts.reduce((sum, t) => sum + t.length, 0) > launchTextLimits.chars)
    invalid('Keep pasted text under 200,000 characters in total.');
  return instruction + texts.map((text: string, i: number) => {
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(longest + 1);
    return `\n\n${launchPromptBlocks.pastedText(i + 1)}\n${fence}\n${text.replace(/\n+$/, '')}\n${fence}`;
  }).join('');
}

export async function prepareLaunch(
  home: string,
  task: string,
  images: unknown = [],
  texts?: unknown,
  references?: { mentions: unknown; entries: ReturnType<typeof launchReferences> }
) {
  const pasted = withPastedText('', texts);
  if (!Array.isArray(images) || images.length > launchImageLimits.count)
    invalid(`Attach up to ${launchImageLimits.count} images per message.`);

  const files = images.map(decodeImage);
  if (files.reduce((sum, file) => sum + file.data.length, 0) > launchImageLimits.bytes)
    invalid('Keep images under 16 MB in total.');
  if (!files.length && !references)
    return { prompt: task + pasted, imagePaths: [], discard: async () => {} };

  // A launch owns its images and snapshots. Only images can be served by readAttachment.
  const root = path.resolve(home, 'attachments');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(root, 'launch-'));
  const discard = () => rm(dir, { recursive: true, force: true });
  const imagePaths: string[] = [];
  try {
    const snapshots: { file: string; json: string }[] = [];
    const instruction = references
      ? resolveLaunchContext(task, references.mentions, references.entries, (json) => {
          const file = path.join(dir, `reference-${snapshots.length + 1}.json`);
          snapshots.push({ file, json });
          return file;
        })
      : task;
    for (const { file, json } of snapshots)
      await writeFile(file, json, { mode: 0o600, flag: 'wx' });
    for (const { data, ext } of files) {
      const file = path.join(dir, `image-${imagePaths.length + 1}.${ext}`);
      await writeFile(file, data, { mode: 0o600, flag: 'wx' });
      imagePaths.push(file);
    }
    if (!snapshots.length && !files.length) await discard();
    return { prompt: withImagePaths(instruction + pasted, imagePaths), imagePaths, discard };
  } catch (error) {
    await discard();
    throw error;
  }
}

const imageTypes: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

// Names must match what prepareLaunch writes, so a request can never leave the attachments folder.
export async function readAttachment(home: string, dir: string, file: string) {
  const ext = /^launch-[A-Za-z0-9]{6}$/.test(dir) ? /^image-\d{1,2}\.(png|jpeg|webp)$/.exec(file)?.[1] : undefined;
  if (!ext) return;
  try {
    return { data: await readFile(path.join(home, 'attachments', dir, file)), type: imageTypes[ext] };
  } catch {
    return;
  }
}

// A supervisor may rewrite the task before passing it to another agent.
export function withImagePaths(instruction: string, imagePaths: string[] = []) {
  if (imagePaths.every(file => instruction.includes(file))) return instruction;
  return instruction + '\n\n' + launchPromptBlocks.images + imagePaths.join('\n');
}

// Mentions resolve like a launch. The catalog is only loaded when the message selected some.
export function prepareFollowUp(
  home: string,
  body: { text?: string; images?: unknown; texts?: unknown; mentions?: unknown },
  catalog: () => ReturnType<typeof launchReferences> = () => []
) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const request = text.replace(/@\[[^[\]\n]*\]/g, '').trim();
  const pasted = Array.isArray(body?.texts) && body.texts.length > 0;
  if (!request && !pasted && !(Array.isArray(body?.images) && body.images.length)) {
    invalid('Add a message or paste an image.');
  }
  const fallback = pasted ? 'Use the pasted text below.' : 'Describe the attached images.';
  const references = body.mentions != null || text.includes('@[')
    ? { mentions: body.mentions, entries: body.mentions ? catalog() : [] }
    : undefined;
  return prepareLaunch(home, request ? text : `${text} ${fallback}`.trim(), body.images, body.texts, references);
}
