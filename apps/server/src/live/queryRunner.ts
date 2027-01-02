import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { CatalogSnapshot } from './catalog.js';

export interface CatalogQueryResult {
  columns: string[];
  rows: (string | number | boolean | null)[][];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
}

const FORBIDDEN_KEYWORDS = new Set([
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'VACUUM',
  'REINDEX',
  'LOAD_EXTENSION',
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'REPLACE',
  'SAVEPOINT',
  'RELEASE',
  'ROLLBACK',
  'BEGIN',
  'COMMIT',
  'ANALYZE',
]);

/**
 * Strip SQL comments, string literals, and quoted/bracketed identifiers to inspect structural tokens safely.
 */
function stripCommentsAndStrings(sql: string): {
  strippedForKeywords: string;
  semicolonCount: number;
  trailingAfterSemicolon: boolean;
} {
  let out = '';
  let i = 0;
  let semicolonCount = 0;
  let seenSemicolon = false;
  let trailingAfterSemicolon = false;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    // Single-quoted string literal, double-quoted identifier, or backtick-quoted identifier
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      if (seenSemicolon) trailingAfterSemicolon = true;
      i++;
      while (i < len) {
        if (sql[i] === quote && sql[i + 1] === quote) {
          i += 2;
        } else if (sql[i] === quote) {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += ' ';
      continue;
    }
    // SQLite bracketed identifier [...]
    if (ch === '[') {
      if (seenSemicolon) trailingAfterSemicolon = true;
      i++;
      while (i < len && sql[i] !== ']') {
        i++;
      }
      if (i < len) i++;
      out += ' ';
      continue;
    }
    if (ch === ';') {
      semicolonCount++;
      seenSemicolon = true;
      out += ' ';
      i++;
      continue;
    }
    if (seenSemicolon && !/\s/.test(ch)) {
      trailingAfterSemicolon = true;
    }
    out += ch;
    i++;
  }

  return { strippedForKeywords: out, semicolonCount, trailingAfterSemicolon };
}

export function validateReadOnlySql(
  rawSql: string
): { ok: true; sql: string } | { ok: false; error: string } {
  const trimmed = rawSql.trim();
  if (!trimmed) return { ok: false, error: 'SQL query is empty.' };
  if (trimmed.length > 8192) return { ok: false, error: 'SQL query is too long.' };

  const { strippedForKeywords, semicolonCount, trailingAfterSemicolon } =
    stripCommentsAndStrings(trimmed);

  if (semicolonCount > 1 || trailingAfterSemicolon) {
    return { ok: false, error: 'Only a single SQL statement is allowed.' };
  }

  const tokens = strippedForKeywords
    .trim()
    .split(/[^A-Za-z0-9_]+/)
    .filter(Boolean)
    .map((t) => t.toUpperCase());

  if (tokens.length === 0) {
    return { ok: false, error: 'SQL query is empty.' };
  }

  if (tokens[0] !== 'SELECT' && tokens[0] !== 'WITH') {
    return { ok: false, error: 'Only read-only SELECT or WITH queries are allowed.' };
  }

  for (const token of tokens) {
    if (FORBIDDEN_KEYWORDS.has(token)) {
      return { ok: false, error: `Forbidden SQL keyword: ${token}.` };
    }
  }

  const cleaned = trimmed.endsWith(';') ? trimmed.slice(0, -1).trim() : trimmed;
  return { ok: true, sql: cleaned };
}

const PERSISTENT_WORKER_SCRIPT = `
const { DatabaseSync } = require('node:sqlite');
const readline = require('node:readline');

let db = null;
let loadedDigest = null;

function hydrate(catalog) {
  if (db) {
    try { db.close(); } catch {}
  }
  db = new DatabaseSync(':memory:', { allowExtension: false });
  for (const table of catalog.tables) {
    const colDefs = table.columns.map((c) => '"' + c.name + '" ' + c.type).join(', ');
    db.exec('CREATE TABLE "' + table.name + '" (' + colDefs + ');');
    if (table.rows.length > 0) {
      const placeholders = table.columns.map(() => '?').join(', ');
      const insert = db.prepare('INSERT INTO "' + table.name + '" VALUES (' + placeholders + ')');
      db.exec('BEGIN');
      for (const row of table.rows) {
        insert.run(...row);
      }
      db.exec('COMMIT');
    }
  }
  loadedDigest = catalog.digest || null;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let reqId = 0;
  try {
    const msg = JSON.parse(line);
    reqId = msg.id || 0;
    if (msg.catalog) {
      hydrate(msg.catalog);
    }
    if (!db) {
      process.stdout.write(JSON.stringify({ id: reqId, ok: false, error: 'Catalog not hydrated.' }) + '\\n');
      return;
    }
    const stmt = db.prepare(msg.sql);
    const iter = stmt.iterate();
    let columns = [];
    const rows = [];
    let truncated = false;
    let approxBytes = 64;

    for (const record of iter) {
      if (columns.length === 0) {
        columns = Object.keys(record);
      }
      if (rows.length >= msg.maxRows) {
        truncated = true;
        break;
      }
      const row = columns.map((col) => {
        const v = record[col];
        if (v === undefined || v === null) return null;
        if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
        return String(v);
      });
      const rowBytes = Buffer.byteLength(JSON.stringify(row), 'utf8') + 2;
      if (approxBytes + rowBytes > msg.maxBytes && rows.length > 0) {
        truncated = true;
        break;
      }
      approxBytes += rowBytes;
      rows.push(row);
    }

    process.stdout.write(JSON.stringify({
      id: reqId,
      ok: true,
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      digest: loadedDigest,
    }) + '\\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({
      id: reqId,
      ok: false,
      error: err && err.message ? err.message : String(err),
    }) + '\\n');
  }
});
`;

class WarmCatalogWorker {
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private loadedDigest: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;
  private pendingLineHandler: ((line: string) => void) | null = null;
  private pendingExitHandler: ((reason: string) => void) | null = null;
  private stdoutBuf = '';
  private maxStdoutBuf = 256 * 1024;

  private ensureProcess(): ChildProcessByStdio<Writable, Readable, Readable> {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    this.loadedDigest = null;
    this.stdoutBuf = '';
    const child = spawn(process.execPath, ['--no-warnings', '-e', PERSISTENT_WORKER_SCRIPT], {
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.unref();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.stdoutBuf += chunk;
      if (this.stdoutBuf.length > this.maxStdoutBuf) {
        const fail = this.pendingExitHandler;
        this.killNow();
        fail?.('Query output exceeded safety limit.');
        return;
      }
      let nl = this.stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = this.stdoutBuf.slice(0, nl);
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        this.pendingLineHandler?.(line);
        nl = this.stdoutBuf.indexOf('\n');
      }
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (this.child !== child) return;
      if (stderr.length < 4096) stderr += chunk;
    });

    child.on('error', (err) => {
      if (this.child !== child) return;
      const fail = this.pendingExitHandler;
      this.child = null;
      this.loadedDigest = null;
      fail?.(err.message);
    });

    child.on('close', () => {
      if (this.child !== child) return;
      const fail = this.pendingExitHandler;
      this.child = null;
      this.loadedDigest = null;
      fail?.(stderr.trim() || 'Query worker exited without a valid result.');
    });

    this.child = child;
    return child;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.killNow();
    }, 15_000);
    this.idleTimer.unref();
  }

  killNow(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.pendingLineHandler = null;
    this.pendingExitHandler = null;
    this.loadedDigest = null;
    this.stdoutBuf = '';
    if (this.child) {
      try {
        this.child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child.
      }
      this.child = null;
    }
  }

  execute(
    catalog: CatalogSnapshot,
    sql: string,
    opts: { timeoutMs: number; maxRows: number; maxBytes: number }
  ): Promise<CatalogQueryResult> {
    const task = this.queue.then(
      () => this.executeSerial(catalog, sql, opts),
      () => this.executeSerial(catalog, sql, opts)
    );
    this.queue = task.catch(() => undefined);
    return task;
  }

  private executeSerial(
    catalog: CatalogSnapshot,
    sql: string,
    opts: { timeoutMs: number; maxRows: number; maxBytes: number }
  ): Promise<CatalogQueryResult> {
    const startedAt = Date.now();
    const child = this.ensureProcess();
    const reqId = this.nextId++;
    this.maxStdoutBuf = Math.max(opts.maxBytes * 4, 64 * 1024);
    const needsHydrate = !catalog.digest || this.loadedDigest !== catalog.digest;

    child.ref();
    return new Promise<CatalogQueryResult>((resolve, reject) => {
      let settled = false;
      const finish = () => {
        this.pendingLineHandler = null;
        this.pendingExitHandler = null;
        if (this.child) this.child.unref();
        this.resetIdleTimer();
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.killNow();
        reject(new Error(`Query timed out after ${opts.timeoutMs}ms.`));
      }, opts.timeoutMs);

      this.pendingLineHandler = (line: string) => {
        if (settled) return;
        try {
          const parsed = JSON.parse(line) as
            | {
                id: number;
                ok: true;
                columns: string[];
                rows: (string | number | boolean | null)[][];
                rowCount: number;
                truncated: boolean;
                digest?: string | null;
              }
            | { id: number; ok: false; error: string };
          if (parsed.id !== reqId) return;
          settled = true;
          clearTimeout(timer);
          if (needsHydrate && parsed.ok) {
            this.loadedDigest = catalog.digest || null;
          }
          finish();
          if (!parsed.ok) {
            reject(new Error(parsed.error || 'SQL query failed.'));
            return;
          }
          resolve({
            columns: parsed.columns,
            rows: parsed.rows,
            rowCount: parsed.rowCount,
            truncated: parsed.truncated,
            durationMs: Date.now() - startedAt,
          });
        } catch {
          settled = true;
          clearTimeout(timer);
          this.killNow();
          reject(new Error('Query worker returned malformed output.'));
        }
      };

      this.pendingExitHandler = (reason: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        finish();
        reject(new Error(reason));
      };

      const payload = JSON.stringify({
        id: reqId,
        catalog: needsHydrate ? catalog : undefined,
        sql,
        maxRows: opts.maxRows,
        maxBytes: opts.maxBytes,
      });
      child.stdin.write(payload + '\n');
    });
  }
}

const sharedWarmWorker = new WarmCatalogWorker();

export function shutdownWarmCatalogWorker(): void {
  sharedWarmWorker.killNow();
}

export async function runCatalogQuery(
  catalog: CatalogSnapshot,
  rawSql: string,
  opts?: { timeoutMs?: number; maxRows?: number; maxBytes?: number }
): Promise<CatalogQueryResult> {
  const validated = validateReadOnlySql(rawSql);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  return sharedWarmWorker.execute(catalog, validated.sql, {
    timeoutMs: opts?.timeoutMs ?? 2000,
    maxRows: opts?.maxRows ?? 200,
    maxBytes: opts?.maxBytes ?? 32 * 1024,
  });
}
