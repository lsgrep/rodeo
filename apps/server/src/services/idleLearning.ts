import type { FastifyInstance } from 'fastify';
import type { RodeoDb } from '../db/database.js';
import { processIdleMemoryAsync } from './memoryCapture.js';
import { syncMissingEmbeddings } from './memoryEmbeddings.js';
import { safeLine } from './upgradeContext.js';

const hour = 3600_000;

// Count distinct sessions, so retry loops cannot manufacture a favorite.
export function learnCommands(db: RodeoDb, now = Date.now()) {
  const rows = db.db
    .prepare(
      `
    SELECT r.project_id, r.id, m.text FROM messages m
    JOIN runs r ON r.session_id=m.target_id
    JOIN solo_sessions s ON s.id=m.target_id
    JOIN projects p ON p.id=r.project_id
    WHERE m.author='You' AND r.origin='quick_launch' AND r.routine_id IS NULL
      AND r.session_kind='solo' AND s.internal_subrun=0 AND s.lease_mode='idle' AND r.status IN ('completed','ready','idle')
      AND (r.repo_path=p.primary_repo OR r.repo_path IN (SELECT value FROM json_each(p.repos_json)))
      AND m.created_at >= ? AND r.updated_at <= ? AND length(m.text) BETWEEN 3 AND 80
    ORDER BY m.rowid DESC LIMIT 5000
  `
    )
    .all(new Date(now - 90 * 24 * hour).toISOString(), new Date(now - 600_000).toISOString());
  const projects = new Map<string, Map<string, { text: string; runs: Set<string> }>>();
  for (const row of rows) {
    const text = String(row.text)
      .trim()
      .replace(/[.!?]+$/, '')
      .replace(/ +/g, ' ');
    if (
      !safeLine(text) ||
      !/^\p{L}[\p{L} ,’'&-]{2,79}$/u.test(text) ||
      /password|passphrase|secret|credential|bearer|token|private key|api key|authorization|\p{L}{25}/iu.test(
        text
      )
    )
      continue;
    const project = String(row.project_id);
    if (!projects.has(project)) projects.set(project, new Map());
    const phrases = projects.get(project)!;
    // Group short requests by wording, but keep extra actions and targets.
    // Prefer an observed short phrase over a variant with a pronoun.
    const key = text
      .toLowerCase()
      .replace(/\s*&\s*| and /g, ' & ')
      .replace(/^([a-z]+) (?:it|this|that)(?= & |$)/, '$1');
    if (!phrases.has(key)) phrases.set(key, { text, runs: new Set() });
    const phrase = phrases.get(key)!;
    if (text.length < phrase.text.length) phrase.text = text;
    phrase.runs.add(String(row.id));
  }
  const result = new Map<string, string[]>();
  for (const [project, phrases] of projects) {
    // Only infer a missing conjunction when users also wrote the explicit pair.
    for (const [key, phrase] of phrases) {
      if (!/^[a-z]+ & [a-z]+$/.test(key)) continue;
      const shorthand = key.replace(' & ', ' ');
      const alias = phrases.get(shorthand);
      if (!alias) continue;
      for (const id of alias.runs) phrase.runs.add(id);
      phrases.delete(shorthand);
    }
    result.set(
      project,
      [...phrases.values()]
        .filter((p) => p.runs.size >= 3)
        .sort((a, b) => b.runs.size - a.runs.size)
        .slice(0, 8)
        .map((p) => p.text)
    );
  }
  return result;
}

export function registerIdleLearning(app: FastifyInstance, db: RodeoDb) {
  let commands = new Map<string, string[]>();
  let refreshAt = 0;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        await processIdleMemoryAsync(db);
        if (Date.now() >= refreshAt) {
          commands = learnCommands(db);
          refreshAt = Date.now() + hour;
        }
        await syncMissingEmbeddings(db, 64);
      } catch {
        db.activity.record('Runs', 'Background learning failed', 'warning');
      } finally {
        running = false;
      }
    })();
  };
  app.get<{ Params: { id: string } }>('/api/sessions/:id/commands', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const run = db.getRun(req.params.id);
    return run ? (commands.get(run.projectId) ?? []) : [];
  });
  let stop = () => {};
  app.addHook('onReady', async () => {
    const initial = setImmediate(tick);
    const timer = setInterval(tick, 2 * 60_000).unref();
    stop = () => {
      clearImmediate(initial);
      clearInterval(timer);
    };
  });
  app.addHook('onClose', async () => stop());
}
