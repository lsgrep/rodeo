import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { QueuedSoloMessage } from '@rodeo/protocol';

export interface FollowUp {
  prompt: string;
  imagePaths: string[];
  filePaths?: string[];
  attachmentDir?: string;
}

export class SoloQueue {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solo_queue (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL REFERENCES solo_sessions(id) ON DELETE CASCADE,
        preview TEXT NOT NULL,
        payload TEXT NOT NULL,
        phase TEXT NOT NULL DEFAULT 'pending',
        user_id TEXT,
        reply_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_solo_queue ON solo_queue(session_id, seq);
      DROP TRIGGER IF EXISTS consume_solo_message;
    `);
    if (!db.prepare('PRAGMA table_info(solo_queue)').all().some(row => row.name === 'phase')) {
      db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE solo_queue ADD COLUMN phase TEXT NOT NULL DEFAULT 'pending';
        ALTER TABLE solo_queue ADD COLUMN user_id TEXT;
        ALTER TABLE solo_queue ADD COLUMN reply_id TEXT;
        COMMIT;
      `);
    }

    // Only the cold session host opens the DB. Before dispatch, any transcript
    // rows are provisional. After dispatch the detached agent may still be working.
    db.exec(`
      BEGIN IMMEDIATE;
      DELETE FROM messages WHERE id IN (
        SELECT user_id FROM solo_queue WHERE phase = 'starting'
        UNION ALL SELECT reply_id FROM solo_queue WHERE phase = 'starting'
      );
      UPDATE messages SET text = 'Session host stopped. Check the worktree before retrying.'
        WHERE id IN (SELECT reply_id FROM solo_queue WHERE phase = 'running')
        AND text IN ('…', 'Running tools…');
      UPDATE solo_queue SET
        phase = CASE WHEN phase = 'starting' AND user_id = id THEN 'pending' ELSE 'interrupted' END,
        user_id = NULL, reply_id = NULL
        WHERE phase IN ('starting', 'running');
      COMMIT;
    `);
  }

  add(sessionId: string, preview: string, message: FollowUp) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO solo_queue(id, session_id, preview, payload) VALUES (?, ?, ?, ?)')
      .run(id, sessionId, preview, JSON.stringify(message));
    return id;
  }

  has(sessionId: string) {
    return !!this.db.prepare('SELECT 1 FROM solo_queue WHERE session_id = ? LIMIT 1').get(sessionId);
  }

  list(sessionId: string): QueuedSoloMessage[] {
    return this.db.prepare(`SELECT id, preview, phase FROM solo_queue
      WHERE session_id = ? AND phase IN ('pending', 'interrupted') ORDER BY seq`)
      .all(sessionId).map(row => ({
        id: String(row.id), text: String(row.preview),
        ...(row.phase === 'interrupted' && { interrupted: true }),
      }));
  }

  first(sessionId: string): (FollowUp & { id: string; interrupted: boolean }) | undefined {
    const row = this.db.prepare('SELECT id, payload, phase FROM solo_queue WHERE session_id = ? ORDER BY seq LIMIT 1')
      .get(sessionId);
    if (row && (row.phase === 'pending' || row.phase === 'interrupted'))
      return { ...JSON.parse(String(row.payload)), id: String(row.id), interrupted: row.phase === 'interrupted' };
  }

  claim(sessionId: string, id: string, retry: boolean) {
    // An explicit retry is a new attempt. Keep the prior turn and any partial reply.
    const userId = retry ? randomUUID() : id;
    const replyId = randomUUID();
    const claimed = this.db.prepare(`UPDATE solo_queue SET phase = 'starting', user_id = ?, reply_id = ?
      WHERE session_id = ? AND id = ? AND phase = ?`)
      .run(userId, replyId, sessionId, id, retry ? 'interrupted' : 'pending');
    if (!claimed.changes) throw Object.assign(Error('This message is no longer queued.'), { statusCode: 409 });
    return { userId, replyId };
  }

  dispatch(id: string, replyId: string) {
    const sent = this.db.prepare("UPDATE solo_queue SET phase = 'running' WHERE id = ? AND reply_id = ? AND phase = 'starting'")
      .run(id, replyId);
    if (!sent.changes) throw Error('Lost the queued message before dispatch.');
  }

  // Streaming updates never consume a message. Only commit its removal together
  // with a terminal reply, including explicit cancellation and reported errors.
  finish(id: string, replyId: string, saveReply: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      saveReply();
      this.db.prepare('DELETE FROM solo_queue WHERE id = ? AND reply_id = ?').run(id, replyId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  remove(sessionId: string, id: string): FollowUp | undefined {
    const row = this.db.prepare(`DELETE FROM solo_queue WHERE session_id = ? AND id = ?
      AND phase IN ('pending', 'interrupted') RETURNING payload, phase`).get(sessionId, id);
    if (!row) return;
    const message: FollowUp = JSON.parse(String(row.payload));
    // A previous attempt may still be reading attachments, and they are now in its transcript.
    if (row.phase === 'interrupted') delete message.attachmentDir;
    return message;
  }
}
