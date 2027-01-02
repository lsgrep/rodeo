export type MemoryCaptureMode = 'review' | 'automatic' | 'off';

export interface MemoryFields {
  text: string;
  kind: string;
  collection?: string;
  pinned: boolean;
  archived: boolean;
  review: 'pending' | 'approved';
  // Other words a task might use for the same subject, in any language. Only recall reads them.
  cues?: string;
}

export interface MemorySource {
  runId?: string;
  commit?: string;
}

export interface MemoryRevision extends MemoryFields {
  id: string;
  version: number;
  projectId: string | null;
  scope: 'project' | 'personal';
  author: 'owner' | 'agent';
  createdAt: string;
  updatedAt: string;
  source?: MemorySource & { projectId: string };
  // A learned change to an approved memory, waiting for the owner in review mode.
  proposes?: { id: string; version: number; archive?: boolean };
}

export type MemoryRef = Pick<MemoryRevision, 'id' | 'version' | 'scope'>;

export interface MemoryLearnResult {
  processed: number;
  added: number;
  updated: number;
  archived: number;
}

const common = new Set(
  (
    'the and that this these those for from with have has had are was were you your our can could would should please how when then into use used using also just more than about ' +
    'not only all any some most other such been being does did done here there where which while what who why their them they onto over under after before between through during without within against because might must shall will make made get got set add new now still'
  ).split(' ')
);

function stemWord(word: string): string {
  if (word.length < 5 || !/^[a-z]+$/.test(word)) return word;
  const rules: [RegExp, string][] = [
    [/ies$/, 'y'],
    [/ments?$/, ''],
    [/ations?$/, ''],
    [/ings?$/, ''],
    [/ed$/, ''],
    [/ers?$/, ''],
    [/ly$/, ''],
    [/es$/, ''],
    [/s$/, ''],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(word)) {
      const next = word.replace(pattern, replacement);
      if (next.length >= 3) return next;
    }
  }
  return word;
}

// Two-letter words that carry meaning in a task. Other short words are noise.
const short = new Set('ui ux ci cd db pr qa js ts ai ml vm'.split(' '));
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Hangul}]+/gu;

export const memoryTerms = (text: string) => {
  const out = new Set<string>();
  const lower = text.normalize('NFC').toLowerCase();
  // These scripts put no spaces between words, or attach endings to them. Match on letter pairs.
  for (const run of lower.match(unspaced) ?? []) {
    const letters = [...run];
    for (let i = 0; i < letters.length - 1; i++) out.add(letters[i] + letters[i + 1]);
  }
  for (const word of lower.replace(unspaced, ' ').match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
    if (common.has(word) || (word.length < 3 && !short.has(word))) continue;
    out.add(word);
    const root = stemWord(word);
    if (root !== word && !common.has(root)) out.add(root);
  }
  return out;
};

export const entryTerms = (memory: MemoryFields) =>
  memoryTerms([memory.collection, memory.text, memory.cues].filter(Boolean).join(' '));

export const memoryLimit = 12;
export const memoryBudget = 6000;
export const memoryCost = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c').length + 150;

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

// Reciprocal Rank Fusion merging lexical (BM25) and semantic (embedding) ranks.
export function rrfScore(lexicalRank?: number, semanticRank?: number, k = 60): number {
  return (lexicalRank ? 1 / (k + lexicalRank) : 0) + (semanticRank ? 1.2 / (k + semanticRank) : 0);
}

// BM25 lexical scoring over in-memory items (mirrors SQLite FTS5 bm25 ranking).
export function recallMemories(items: MemoryRevision[], task: string) {
  const terms = memoryTerms(task);
  const active = items.filter((m) => !m.archived && m.review === 'approved');
  const docs = active.map((memory) => ({ memory, tokens: entryTerms(memory) }));
  const n = docs.length;
  const avgLen = n > 0 ? docs.reduce((sum, d) => sum + d.tokens.size, 0) / n : 1;
  const df = new Map<string, number>();
  for (const term of terms) {
    let count = 0;
    for (const d of docs) if (d.tokens.has(term)) count++;
    df.set(term, count);
  }
  const k1 = 1.2;
  const b = 0.75;
  const minScore = n >= 10 && terms.size >= 2 ? 1.2 : 0;

  const candidates = docs
    .map(({ memory, tokens }) => {
      let score = 0;
      let matchedTerms = 0;
      const dl = tokens.size || 1;
      for (const term of terms) {
        if (!tokens.has(term)) continue;
        matchedTerms++;
        const freq = df.get(term) ?? 0;
        const idf = Math.max(1e-6, Math.log((n - freq + 0.5) / (freq + 0.5)));
        score += (idf * (k1 + 1)) / (1 + k1 * (1 - b + (b * dl) / avgLen));
      }
      const strongCoverage = terms.size > 0 && matchedTerms >= Math.max(2, Math.ceil(terms.size * 0.6));
      return { memory, score, matched: score > 0 && (score >= minScore || strongCoverage) };
    })
    .sort(
      (a, b) =>
        Number(b.memory.pinned) - Number(a.memory.pinned) ||
        b.score - a.score ||
        b.memory.updatedAt.localeCompare(a.memory.updatedAt) ||
        a.memory.id.localeCompare(b.memory.id, 'en')
    );
  let remaining = memoryBudget;
  let count = 0;
  return candidates.map(({ memory, matched }) => {
    const cost = memoryCost(memory.text);
    const reason =
      !memory.pinned && !matched
        ? 'No matching terms'
        : cost > remaining || count >= memoryLimit
          ? 'Context limit'
          : undefined;
    if (!reason) {
      remaining -= cost;
      count++;
    }
    return { memory, reason };
  });
}
