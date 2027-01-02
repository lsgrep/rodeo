import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MemoryFields } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

export const DEFAULT_EMBEDDING_MODEL = 'Xenova/multilingual-e5-small';

export interface MemoryEmbedder {
  readonly model: string;
  readonly ready: boolean;
  warmup(cacheDir?: string): Promise<boolean>;
  embedQuery(text: string, opts?: { waitForLoad?: boolean; timeoutMs?: number }): Promise<Float32Array | null>;
  embedPassage(entry: Pick<MemoryFields, 'collection' | 'text' | 'cues'>): Promise<Float32Array | null>;
}

type Extractor = (
  text: string,
  options: { pooling: 'mean'; normalize: true }
) => Promise<{ data: Float32Array }>;

function isDisabled(): boolean {
  const flag = process.env.RODEO_MEMORY_EMBEDDER?.trim().toLowerCase();
  if (flag === 'off' || flag === '0' || flag === 'false') return true;
  if (flag === 'local' || flag === 'on' || flag === '1' || flag === 'true') return false;
  // Avoid triggering network model downloads during unit tests unless opted in.
  return (
    process.env.NODE_ENV === 'test' ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.execArgv.includes('--test') ||
    process.argv.some((a) => a.endsWith('.test.ts') || a.endsWith('.test.js'))
  );
}

export function passageText(entry: Pick<MemoryFields, 'collection' | 'text' | 'cues'>): string {
  const body = [entry.collection, entry.text, entry.cues].filter(Boolean).join(' ').trim();
  return 'passage: ' + body.slice(0, 1500);
}

export function queryText(task: string): string {
  return 'query: ' + task.trim().slice(0, 1500);
}

class LocalOnnxEmbedder implements MemoryEmbedder {
  readonly model = DEFAULT_EMBEDDING_MODEL;
  private extractor: Extractor | null = null;
  private loading: Promise<Extractor | null> | null = null;
  private failedAt = 0;

  get ready(): boolean {
    return this.extractor !== null;
  }

  private async load(cacheDir?: string): Promise<Extractor | null> {
    if (isDisabled()) return null;
    if (this.extractor) return this.extractor;
    // Back off 5 minutes after a load failure (e.g. offline first boot).
    if (this.failedAt && Date.now() - this.failedAt < 5 * 60_000) return null;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const { pipeline, env } = await import('@huggingface/transformers');
        const dir = process.env.RODEO_MODELS_DIR || cacheDir;
        if (dir) {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          env.cacheDir = dir;
        }
        const pipe = (await pipeline('feature-extraction', this.model, {
          dtype: 'q8',
        })) as unknown as Extractor;
        this.extractor = pipe;
        this.failedAt = 0;
        return pipe;
      } catch {
        this.failedAt = Date.now();
        return null;
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  async warmup(cacheDir?: string): Promise<boolean> {
    const ext = await this.load(cacheDir);
    return ext !== null;
  }

  async embedQuery(
    text: string,
    opts: { waitForLoad?: boolean; timeoutMs?: number } = {}
  ): Promise<Float32Array | null> {
    if (!text.trim() || isDisabled()) return null;
    // Never block launch hot paths on a cold model download unless explicitly requested.
    if (!this.extractor && !opts.waitForLoad) {
      void this.load();
      return null;
    }
    const timeoutMs = opts.timeoutMs ?? 1500;
    const run = async () => {
      const ext = await this.load();
      if (!ext) return null;
      const out = await ext(queryText(text), { pooling: 'mean', normalize: true });
      return new Float32Array(out.data);
    };
    try {
      return await Promise.race([
        run(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref()),
      ]);
    } catch {
      return null;
    }
  }

  async embedPassage(entry: Pick<MemoryFields, 'collection' | 'text' | 'cues'>): Promise<Float32Array | null> {
    if (isDisabled()) return null;
    try {
      const ext = await this.load();
      if (!ext) return null;
      const out = await ext(passageText(entry), { pooling: 'mean', normalize: true });
      return new Float32Array(out.data);
    } catch {
      return null;
    }
  }
}

const defaultEmbedder = new LocalOnnxEmbedder();
let activeEmbedder: MemoryEmbedder = defaultEmbedder;

export function getMemoryEmbedder(): MemoryEmbedder {
  return activeEmbedder;
}

export function setMemoryEmbedder(embedder: MemoryEmbedder | null) {
  activeEmbedder = embedder ?? defaultEmbedder;
}

export function modelsDirForDb(db: RodeoDb): string {
  return join(dirname(db.dbPath), 'models');
}

const syncing = new WeakSet<RodeoDb>();

export async function syncMissingEmbeddings(db: RodeoDb, limit = 64): Promise<number> {
  const embedder = getMemoryEmbedder();
  if (syncing.has(db)) return 0;
  syncing.add(db);
  try {
    const ok = await embedder.warmup(modelsDirForDb(db));
    if (!ok) return 0;
    const missing = db.memories.missingEmbeddings(embedder.model, limit);
    let embedded = 0;
    for (const entry of missing) {
      const vec = await embedder.embedPassage(entry);
      if (!vec) break;
      db.memories.saveEmbedding(entry.id, entry.version, entry.projectId ?? '', embedder.model, vec);
      embedded++;
    }
    return embedded;
  } catch {
    // Database may close while background embedding sync is in flight.
    return 0;
  } finally {
    syncing.delete(db);
  }
}
