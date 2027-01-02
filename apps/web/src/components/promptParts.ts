import { launchPromptBlocks, memoryFileLine, referenceNames, type MemoryRevision, type ReferenceInspection, type ReferenceKind } from '@rodeo/protocol';

export interface PromptReference {
  token: string;
  kind: ReferenceKind;
  title: string;
  context: string;
  id?: string;
  inspect?: ReferenceInspection;
  truncated: boolean;
  // Older launches could cut a JSON record mid-field.
  details: unknown;
}

export interface PromptParts {
  request: string;
  references: PromptReference[];
  texts: string[];
  images: string[];
  memories?: Pick<MemoryRevision, 'scope' | 'version' | 'text' | 'author'>[];
}

const kinds = new Map(Object.entries(referenceNames).map(([kind, name]) => [name as string, kind as ReferenceKind]));

export function parseMentionToken(token: string) {
  const inner = token.slice(2, -1);
  const cut = inner.indexOf(' · ');
  const kind = cut > 0 ? kinds.get(inner.slice(0, cut)) : undefined;
  return kind && { kind, title: inner.slice(cut + 3) };
}

function splitImages(text: string) {
  const block = text.lastIndexOf(launchPromptBlocks.media) > text.lastIndexOf(launchPromptBlocks.images)
    ? launchPromptBlocks.media : launchPromptBlocks.images;
  const at = text.lastIndexOf('\n\n' + block);
  if (at < 0) return;
  const images = text.slice(at + 2 + block.length).split('\n');
  if (images.every((line) => line.startsWith('/'))) return { rest: text.slice(0, at), images };
}

// Each fence is longer than any backtick run inside it, so the closing fence is unambiguous.
function splitTexts(text: string) {
  const at = text.indexOf('\n\n' + launchPromptBlocks.pastedText(1) + '\n');
  if (at < 0) return;
  const block = /\n\n\[Pasted text \d+\]\n(`{3,})\n([\s\S]*?)\n\1(?=\n\n\[Pasted text \d+\]\n|$)/y;
  block.lastIndex = at;
  const texts: string[] = [];
  for (let match; (match = block.exec(text)); ) {
    texts.push(match[2]);
    if (block.lastIndex === text.length) return { rest: text.slice(0, at), texts };
  }
}

function parseReference(line: string): PromptReference | undefined {
  let record: {
    reference?: unknown;
    kind?: unknown;
    id?: unknown;
    context?: unknown;
    details?: unknown;
    inspect?: ReferenceInspection;
    truncated?: unknown;
  } | undefined;
  try {
    record = JSON.parse(line);
  } catch {
    record = undefined;
  }
  const token = typeof record?.reference === 'string' ? record.reference : /^\{"reference":"(@\[[^"\]]*\])"/.exec(line)?.[1];
  const mention = token && parseMentionToken(token);
  if (!mention) return;
  const context = typeof record?.context === 'string' ? record.context : (/"context":"([^"\\]*)"/.exec(line)?.[1] ?? '');
  const inspect = record?.inspect;
  return {
    token, ...mention, context,
    id: typeof record?.id === 'string' && (!record.kind || record.kind === mention.kind) ? record.id : undefined,
    inspect: typeof inspect?.path === 'string' && typeof inspect.contents === 'string' ? inspect : undefined,
    truncated: record ? record.truncated === true : line.endsWith('…'),
    details: record ? record.details : line,
  };
}

function splitReferences(text: string) {
  const at = text.indexOf('\n\n' + launchPromptBlocks.references);
  if (at < 0) return;
  let block = text.slice(at + 2 + launchPromptBlocks.references.length);
  if (block.startsWith(launchPromptBlocks.inspection)) block = block.slice(launchPromptBlocks.inspection.length);
  // Native CLI transcripts can have additional instructions after the reference block.
  const end = block.indexOf('\n\n');
  const references = (end < 0 ? block : block.slice(0, end)).split('\n').map(parseReference);
  if (references.every((reference) => reference !== undefined))
    return { rest: text.slice(0, at) + (end < 0 ? '' : block.slice(end)), references };
}

function splitMemories(text: string) {
  const start = '\n\n' + launchPromptBlocks.memory + '\n<rodeo-memory>\n';
  const end = '\n</rodeo-memory>';
  const at = text.lastIndexOf(start);
  if (at < 0 || !text.endsWith(end)) return;
  try {
    const rows = JSON.parse(text.slice(at + start.length, -end.length));
    if (Array.isArray(rows) && rows.length && rows.every(row => typeof row?.text === 'string'
      && typeof row.id === 'string' && Number.isInteger(row.version)
      && (row.scope === 'personal' || row.scope === 'project')
      && (row.author === 'agent' || row.author === 'owner')))
      return { rest: text.slice(0, at), rows };
  } catch { /* Leave malformed lookalikes visible in the request. */ }
}

// Native Codex history includes the tooling rule after the attachments. Unpack in reverse order.
export function promptParts(text: string): PromptParts {
  const { codexToolingSuffix } = launchPromptBlocks;
  if (text.endsWith(codexToolingSuffix)) text = text.slice(0, -codexToolingSuffix.length);
  const hint = '\n\n' + launchPromptBlocks.memoryHint;
  if (text.endsWith(hint)) text = text.slice(0, -hint.length);
  const memories = splitMemories(text);
  if (memories) text = memories.rest;
  text = text.replace(memoryFileLine, '');
  const images = splitImages(text);
  const texts = splitTexts(images?.rest ?? text);
  const references = splitReferences(texts?.rest ?? images?.rest ?? text);
  return {
    request: references?.rest ?? texts?.rest ?? images?.rest ?? text,
    references: references?.references ?? [],
    texts: texts?.texts ?? [],
    images: images?.images ?? [],
    ...(memories && { memories: memories.rows }),
  };
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName: string; hProperties: Record<string, string> };
}

function mentionNodes(value: string): MdNode[] {
  const nodes: MdNode[] = [];
  let last = 0;
  for (const match of value.matchAll(/@\[[^[\]\n]*\]/g)) {
    const mention = parseMentionToken(match[0]);
    if (!mention) continue;
    if (match.index > last) nodes.push({ type: 'text', value: value.slice(last, match.index) });
    nodes.push({
      type: 'mention',
      data: { hName: 'mark', hProperties: { dataKind: mention.kind, title: match[0] } },
      children: [{ type: 'text', value: mention.title }],
    });
    last = match.index + match[0].length;
  }
  if (last < value.length) nodes.push({ type: 'text', value: value.slice(last) });
  return nodes;
}

function splitMentions(node: MdNode) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return mentionNodes(child.value ?? '');
    splitMentions(child);
    return [child];
  });
}

// Remark plugin: @[Kind · Title] in prose renders as <mark data-kind>. Code spans and blocks keep the literal token.
export function remarkMentions() {
  return (tree: MdNode) => splitMentions(tree);
}
