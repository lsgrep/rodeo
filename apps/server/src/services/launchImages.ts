import { checkVideoHeader, claimVideo, uploadedVideo } from './videoUploads.js';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveLaunchContext, type launchReferences } from './launchReferences.js';
import { launchImageLimits, launchPromptBlocks, launchTextLimits } from '@rodeo/protocol';

// Allow for base64 expansion plus the original text request budget, only on attachment endpoints.
export const launchBodyLimit = 1024 * 1024 + Math.ceil(launchImageLimits.bytes * 4 / 3);

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function decodeAttachment(url: unknown) {
  if (typeof url !== 'string') {
    if (!url || typeof url !== 'object' || !('name' in url) || !('base64' in url))
      invalid('Expected a file attachment.');
    const { name, base64 } = url;
    if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' ||
        /[/\\\p{Cc}]/u.test(name) || Buffer.byteLength(name) > 255)
      invalid('Invalid attachment name.');
    if (typeof base64 !== 'string' || !base64) invalid('Expected a non-empty file.');
    const data = Buffer.from(base64, 'base64');
    if (data.toString('base64') !== base64) invalid('Invalid file data.');
    // Paths are included verbatim on separate lines in the agent's prompt.
    return { data, name: name.replace(/[^\p{L}\p{M}\p{N} ._+-]/gu, '_') };
  }
  const prefix = /^data:(?:image\/(png|jpeg|webp)|video\/(mp4|quicktime));base64,/.exec(url);
  if (!prefix) invalid('Attach a PNG, JPEG, WebP, MP4 or MOV file.');
  const encoded = url.slice(prefix[0].length);
  const data = Buffer.from(encoded, 'base64');
  if (prefix[2]) {
    const mov = prefix[2] === 'quicktime';
    if (data.toString('base64') !== encoded) invalid('Invalid video data.');
    checkVideoHeader(data, mov);
    return { data, ext: mov ? 'mov' : 'mp4' };
  }
  const ext = prefix[1];
  const matches = ext === 'png'
    ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : ext === 'jpeg'
      ? data.subarray(0, 3).toString('hex') === 'ffd8ff'
      : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
  if (!matches || data.toString('base64') !== encoded) invalid('Invalid image data.');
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
    invalid(`Attach up to ${launchImageLimits.count} files per message.`);

  const files = images.map(item => typeof item === 'string' && item.startsWith('video-upload:')
    ? uploadedVideo(home, item) : decodeAttachment(item));
  if (files.reduce((sum, file) => sum + ('data' in file ? file.data.length : 0), 0) > launchImageLimits.bytes)
    invalid('Keep attachments under 16 MB in total.');
  if (!files.length && !references)
    return { prompt: task + pasted, imagePaths: [], attachmentDir: undefined, discard: async () => {} };

  // A launch owns its files and snapshots. Only validated media can be served by readAttachment.
  const root = path.resolve(home, 'attachments');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(root, 'launch-'));
  const discard = () => rm(dir, { recursive: true, force: true });
  const imagePaths: string[] = [];
  const videoPaths: string[] = [];
  const filePaths: string[] = [];
  try {
    const snapshots: { file: string; json: string }[] = [];
    const instruction = references
      ? resolveLaunchContext(task, references.mentions, references.entries, (json) => {
          const file = path.join(dir, `reference-${snapshots.length + 1}.json`);
          snapshots.push({ file, json });
          return file;
        })
      : task;
    // A durable queue entry references these files as soon as preparation returns.
    for (const { file, json } of snapshots)
      await writeFile(file, json, { mode: 0o600, flag: 'wx', flush: true });
    for (const media of files) {
      if ('name' in media && media.name) {
        // Separate directories preserve duplicate names and keep arbitrary files
        // out of the media preview endpoint's namespace.
        const folder = path.join(dir, 'file-' + (filePaths.length + 1));
        await mkdir(folder, { mode: 0o700 });
        const file = path.join(folder, media.name);
        await writeFile(file, media.data, { mode: 0o600, flag: 'wx', flush: true });
        filePaths.push(file);
        continue;
      }
      const { ext } = media;
      const video = ext === 'mov' || ext === 'mp4';
      const paths = video ? videoPaths : imagePaths;
      const file = path.join(dir, `${video ? 'video' : 'image'}-${paths.length + 1}.${ext}`);
      if ('source' in media) await claimVideo(media.source, file);
      else await writeFile(file, media.data, { mode: 0o600, flag: 'wx', flush: true });
      paths.push(file);
    }
    if (!snapshots.length && !files.length) await discard();
    // Only still images can be sent as native image inputs to providers.
    const otherPaths = [...videoPaths, ...filePaths];
    const prompt = otherPaths.length
      ? instruction + pasted + '\n\n' + launchPromptBlocks.media + [...imagePaths, ...otherPaths].join('\n')
      : withImagePaths(instruction + pasted, imagePaths);
    return { prompt, imagePaths, filePaths: otherPaths, attachmentDir: path.basename(dir), discard };
  } catch (error) {
    await discard();
    throw error;
  }
}

export async function discardQueuedAttachments(home: string, dir?: string) {
  if (dir && /^launch-[A-Za-z0-9]{6}$/.test(dir))
    await rm(path.join(home, 'attachments', dir), { recursive: true, force: true });
}

const mediaTypes: Record<string, string> = {
  png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime',
};

// Names must match what prepareLaunch writes, so a request can never leave the attachments folder.
export async function readAttachment(home: string, dir: string, file: string) {
  if (!/^launch-[A-Za-z0-9]{6}$/.test(dir)) return;
  const ext = /^image-\d{1,2}\.(png|jpeg|webp)$/.exec(file)?.[1] ?? /^video-\d{1,2}\.(mp4|mov)$/.exec(file)?.[1];
  if (!ext) return;
  try {
    // Chunked video uploads have no fixed size cap. Stream previews directly to the client.
    const handle = await open(path.join(home, 'attachments', dir, file), 'r');
    return { data: handle.createReadStream(), type: mediaTypes[ext] };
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
    invalid('Add a message or attach a file.');
  }
  const video = Array.isArray(body.images) && body.images.some(url => typeof url === 'string' && (url.startsWith('data:video/') || url.startsWith('video-upload:')));
  const files = Array.isArray(body.images) && body.images.some(item => typeof item !== 'string');
  const fallback = pasted ? 'Use the pasted text below.' : files ? 'Describe the attached files.' :
    video ? 'Describe the attached media.' : 'Describe the attached images.';
  const references = body.mentions != null || text.includes('@[')
    ? { mentions: body.mentions, entries: body.mentions ? catalog() : [] }
    : undefined;
  return prepareLaunch(home, request ? text : `${text} ${fallback}`.trim(), body.images, body.texts, references);
}
