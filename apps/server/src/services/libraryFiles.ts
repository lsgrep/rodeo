import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { LearnedRule } from '@rodeo/protocol';

export function conflict(message = 'Files changed. Refresh the Library and review again.'): never {
  throw Object.assign(Error(message), { statusCode: 409 });
}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export interface LocalFile {
  text: string;
  mode: number;
}

export function readLocal(file: string): LocalFile | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024)
    conflict('Expected a regular text file up to 512 KiB without links.');
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  );
  try {
    const actual = fs.fstatSync(fd);
    if (
      actual.ino !== stat.ino ||
      actual.dev !== stat.dev ||
      actual.nlink !== 1 ||
      actual.size !== stat.size
    )
      conflict();
    const data = Buffer.alloc(stat.size);
    if (fs.readSync(fd, data) !== data.length) conflict();
    const text = data.toString();
    if (text.includes('\0') || !Buffer.from(text).equals(data))
      conflict('Only UTF-8 text files can be shared.');
    return { text, mode: stat.mode & 0o777 };
  } finally {
    fs.closeSync(fd);
  }
}

export function writeNew(file: string, value: LocalFile) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, value.text);
    fs.fchmodSync(fd, value.mode);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// All instruction writers use the same synchronous compare-and-replace path.
// A newly created destination must never replace a file created after preview.
export function replaceRule(file: string, before: LocalFile | null, after: LocalFile | null) {
  const tmp = path.join(path.dirname(file), '.rodeo-' + randomUUID());
  try {
    if (after) writeNew(tmp, after);
    if (digest(readLocal(file)) !== digest(before)) conflict();
    if (!after) fs.unlinkSync(file);
    else if (!before) fs.linkSync(tmp, file);
    else fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function ruleChange(rule: Pick<LearnedRule, 'id' | 'title' | 'ruleContent'>, existing: string) {
  if (!/^[\w.-]{1,180}$/.test(rule.id) || /<!--\s*rodeo:/i.test(rule.title + rule.ruleContent))
    conflict('Invalid rule markers.');
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const start = '<!-- rodeo:rule:' + rule.id + ':start -->';
  const end = '<!-- rodeo:rule:' + rule.id + ':end -->';
  const block = [start, '### [Rodeo Learned Rule] ' + rule.title, rule.ruleContent.trim(), end]
    .join('\n')
    .replace(/\r?\n/g, eol);
  const seen = validateMarkers(existing);
  if (seen.has(rule.id)) {
    if (!existing.includes(block))
      conflict('A different version of this rule already exists. Review it locally.');
    return '';
  }
  return (existing && !existing.endsWith('\n') ? eol : '') + (existing ? eol : '') + block + eol;
}

export type Snapshot = Array<LocalFile & { name: string }>;
const segment = /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,99}$/u;

// Check every component, including dangling links. Never resolve a folder through a symlink.
export function skillDirectory(root: string, relative: string, createParents = false) {
  if (
    !/^\.(agents|claude|codex)\/skills\/[^/]+$/.test(relative) ||
    !segment.test(relative.split('/')[2])
  )
    conflict('Unsupported skill name.');
  let dir = root;
  for (const part of relative.split('/')) {
    dir = path.join(dir, part);
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) conflict('Skill paths must be directories without links.');
    if (!stat && createParents && dir !== path.join(root, relative)) fs.mkdirSync(dir, { mode: 0o700 });
  }
  return dir;
}

export function snapshot(dir: string): Snapshot {
  const files: Snapshot = [];
  let bytes = 0,
    count = 0;
  function visit(folder: string, prefix: string, depth: number) {
    const handle = fs.opendirSync(folder);
    try {
      let entry;
      let empty = true;
      while ((entry = handle.readSync())) {
        empty = false;
        if (
          ++count > 100 ||
          depth > 8 ||
          !segment.test(entry.name) ||
          entry.name.endsWith('.') ||
          entry.name.endsWith(' ')
        )
          conflict('Unsupported skill layout. Check hidden files, names, depth and file count.');
        const file = path.join(folder, entry.name);
        const name = prefix + entry.name;
        if (fs.lstatSync(file).isDirectory()) visit(file, name + '/', depth + 1);
        else {
          const value = readLocal(file);
          if (!value) conflict();
          bytes += Buffer.byteLength(value.text);
          if (bytes > 1024 * 1024) conflict('Skill exceeds 1 MiB.');
          files.push({ name, text: value.text, mode: value.mode });
        }
      }
      if (empty) conflict('Empty skill directories cannot be shared.');
    } finally {
      handle.closeSync();
    }
  }
  visit(dir, '', 0);
  if (!files.some((f) => f.name === 'SKILL.md')) conflict('Missing SKILL.md.');
  return files.sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function installSkill(root: string, destination: string, files: Snapshot) {
  const dir = skillDirectory(root, destination, true);
  const stage = fs.mkdtempSync(path.join(path.dirname(dir), '.rodeo-'));
  try {
    for (const file of files) {
      const target = path.join(stage, file.name);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeNew(target, file);
    }
    if (digest(snapshot(stage)) !== digest(files) || fs.lstatSync(dir, { throwIfNoEntry: false }))
      conflict();
    fs.renameSync(stage, dir);
  } catch (error) {
    fs.rmSync(stage, { force: true, recursive: true });
    throw error;
  }
}

export function removeSkill(dir: string, expected: string) {
  if (digest(snapshot(dir)) !== expected) conflict();
  const stage = dir + '.rodeo-' + randomUUID();
  fs.renameSync(dir, stage);
  try {
    if (digest(snapshot(stage)) !== expected) conflict();
  } catch (error) {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.renameSync(stage, dir);
    throw error;
  }
  fs.rmSync(stage, { recursive: true });
}

export function validateMarkers(existing: string) {
  let open = '';
  const seen = new Set<string>();
  for (const line of existing.split(/\r?\n/)) {
    if (!line.includes('<!-- rodeo:rule:')) continue;
    const match = /^<!-- rodeo:rule:([\w.-]+):(start|end) -->$/.exec(line);
    if (!match) conflict('Review ambiguous rule markers before sharing.');
    const [, id, kind] = match;
    if (kind === 'start') {
      if (open || seen.has(id)) conflict('Duplicate or nested rule markers.');
      open = id;
      seen.add(id);
    } else {
      if (open !== id) conflict('Mismatched rule markers.');
      open = '';
    }
  }
  if (open) conflict('Unclosed rule marker.');
  return seen;
}
