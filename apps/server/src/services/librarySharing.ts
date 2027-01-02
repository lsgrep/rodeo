import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  LibraryChoice,
  LibraryItem,
  LibraryPreview,
  MemoryRef,
  MemoryPromotion,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import {
  conflict,
  digest,
  readLocal,
  replaceRule,
  ruleChange,
  validateMarkers,
  skillDirectory,
  snapshot,
  installSkill,
  removeSkill,
  type LocalFile,
  type Snapshot,
} from './libraryFiles.js';

export type Location = { root: string; repo: string; projectId: string };
type Backup =
  | { kind: 'rule'; addition: string; before: LocalFile | null | boolean }
  | { kind: 'skill'; files: Snapshot };
type RecordData = {
  memory?: MemoryRef;
  label: string;
  destination: string;
  backup: Backup;
  undoId?: string;
  before: string;
  after: string;
};
type Action = {
  promotion?: MemoryPromotion;
  choice: LibraryChoice;
  ruleId?: string;
  source?: string;
  undoId?: string;
};
type Plan = { action: Action; location: Location; revision: string; expires: number };

function identity(location: Location) {
  const stat = fs.statSync(location.root);
  return digest([location, stat.dev, stat.ino]);
}

export class LibrarySharing {
  private plans = new Map<string, Plan>();
  constructor(private db: RodeoDb) {
    // Private recovery journal. Only identifiers and labels leave the host during inspection.
    db.db.exec(`CREATE TABLE IF NOT EXISTS library_operations (
      id TEXT PRIMARY KEY, target TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL
    )`);
  }

  private records(target: string) {
    return this.db.db
      .prepare(
        "SELECT id,body,state FROM library_operations WHERE target=? AND state IN ('active','pending') ORDER BY rowid DESC"
      )
      .all(target)
      .map((row) => ({
        id: String(row.id),
        state: row.state,
        data: JSON.parse(String(row.body)) as RecordData,
      }));
  }

  private finish(id: string, data: RecordData) {
    const { undoId } = data;
    if (undoId) {
      this.db.db
        .prepare("UPDATE library_operations SET state='done',body='{}' WHERE id IN (?,?)")
        .run(id, undoId);
    } else {
      // After verification undo only needs the exact block and whether the file existed.
      // Do not retain the surrounding instructions in the active journal.
      if (data.backup.kind === 'rule') data.backup.before = Boolean(data.backup.before);
      this.db.db
        .prepare("UPDATE library_operations SET state='active',body=? WHERE id=?")
        .run(JSON.stringify(data), id);
    }
  }

  // Reconcile a crash between the private journal write and the filesystem change.
  // An ambiguous state keeps its backup and never triggers an automatic file write.
  private recover(location: Location, warnings: string[]) {
    const blocked = new Set<string>();
    for (const { id, state, data } of this.records(identity(location))) {
      if (state !== 'pending') continue;
      let actual: string | undefined;
      try {
        if (data.backup.kind === 'skill') {
          const dir = skillDirectory(location.root, data.destination);
          actual = digest(fs.lstatSync(dir, { throwIfNoEntry: false }) ? snapshot(dir) : null);
        } else actual = digest(readLocal(path.join(location.root, data.destination)));
      } catch {
        /* Inaccessible or modified. Keep recovery available. */
      }
      if (actual === data.after) this.finish(id, data);
      else if (actual === data.before)
        this.db.db.prepare('DELETE FROM library_operations WHERE id=?').run(id);
      else {
        blocked.add(data.destination);
        warnings.push('Interrupted change requires local review · ' + data.destination);
      }
    }
    return blocked;
  }

  private approved(location: Location, ref: MemoryRef) {
    const current = this.db.memories.current(
      { role: 'owner', projectId: location.projectId, scope: ref.scope },
      ref.id
    );
    return current?.version === ref.version && current.review === 'approved' && !current.archived;
  }

  promote(location: Location, promotion: MemoryPromotion) {
    const destination = promotion.provider === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
    // The repository marker is unrelated to the private memory or its source run.
    return this.preview(location, {
      choice: { id: randomUUID(), label: promotion.title, destination, undo: false },
      promotion,
    });
  }

  actions(location: Location, items: LibraryItem[], warnings: string[] = []) {
    const target = identity(location);
    const actions: Action[] = [];
    const blocked = this.recover(location, warnings);
    const active = this.records(target).filter((r) => r.state === 'active');
    for (const { id, data } of active) {
      actions.push({
        choice: {
          id,
          label: data.label,
          destination: data.destination,
          undo: true,
          linkedMemory: data.memory && {
            ...data.memory,
            needsReview: !this.approved(location, data.memory),
          },
        },
        undoId: id,
      });
    }
    for (const rule of this.db.listRules()) {
      if (rule.targetRepo !== location.repo) continue;
      for (const destination of ['CLAUDE.md', 'AGENTS.md'] as const) {
        if (!rule.targets.includes(destination)) continue;
        if (
          active.some(
            ({ data }) =>
              data.destination === destination &&
              data.backup.kind === 'rule' &&
              data.backup.addition.includes('<!-- rodeo:rule:' + rule.id + ':start -->')
          )
        )
          continue;
        const id = digest([target, rule.id, destination]);
        actions.push({ choice: { id, label: rule.title, destination, undo: false }, ruleId: rule.id });
      }
    }
    for (const item of items) {
      if (item.kind !== 'Skills' || item.scope !== 'Checkout' || item.status !== 'Found') continue;
      const source = path.posix.dirname(item.source);
      const destination = (item.agent === 'Codex' ? '.claude' : '.agents') + '/skills/' + item.name;
      if (
        items.some(
          (i) =>
            i.scope === 'Checkout' &&
            i.kind === 'Skills' &&
            i.name === item.name &&
            i.agent !== item.agent
        )
      )
        continue;
      const id = digest([target, source, destination]);
      actions.push({ choice: { id, label: source, destination, undo: false }, source });
    }
    return actions.filter((a) => !blocked.has(a.choice.destination));
  }

  private prepare(location: Location, action: Action) {
    const { choice, source, ruleId, undoId } = action;
    const target = identity(location);
    const { destination } = choice;
    const file = path.join(location.root, destination);
    const record = undoId ? this.records(target).find((r) => r.id === undoId)?.data : undefined;
    if (undoId && !record) conflict();
    const backup = record?.backup;
    if (source || backup?.kind === 'skill') {
      const dir = skillDirectory(location.root, destination);
      if (source && fs.lstatSync(dir, { throwIfNoEntry: false }))
        conflict('A folder already exists at this destination.');
      const files = snapshot(source ? skillDirectory(location.root, source) : dir);
      if (backup?.kind === 'skill' && digest(files) !== digest(backup.files))
        conflict('The installed skill has local changes. Nothing was removed.');
      const saved: Backup = { kind: 'skill', files };
      return {
        target,
        files,
        saved,
        before: digest(source ? null : files),
        after: digest(source ? files : null),
        revision: digest([target, choice, files]),
        write: () =>
          source ? installSkill(location.root, destination, files) : removeSkill(dir, digest(files)),
      };
    }

    const before = readLocal(file);
    const text = before?.text ?? '';
    let addition: string, after: LocalFile | null;
    if (backup?.kind === 'rule') {
      validateMarkers(text);
      addition = backup.addition;
      const start = text.indexOf(addition);
      if (start < 0 || text.lastIndexOf(addition) !== start)
        conflict('The managed rule was changed or removed. Review the file locally.');
      const remaining = text.slice(0, start) + text.slice(start + addition.length);
      after = !remaining && !backup.before ? null : { text: remaining, mode: before!.mode };
    } else {
      if (action.promotion) {
        const { memory, title, text: ruleContent } = action.promotion;
        if (!this.approved(location, memory))
          conflict('Memory changed or is unavailable. Refresh and review the approved version.');
        if (
          this.records(target).some(
            ({ data }) => data.destination === destination && data.memory?.id === memory.id
          )
        )
          conflict('This memory already has an instruction here. Review or undo it in Share first.');
        addition = ruleChange({ id: choice.id, title, ruleContent }, text);
      } else {
        const rule = this.db.getRule(ruleId!);
        if (!rule || rule.targetRepo !== location.repo || !rule.targets.some((t) => t === destination))
          conflict();
        addition = ruleChange(rule, text);
      }
      if (!addition) conflict('This rule already exists. Rodeo will leave it in place.');
      after = { text: text + addition, mode: before?.mode ?? 0o600 };
      if (Buffer.byteLength(after.text) > 512 * 1024) conflict('Instruction file would exceed 512 KiB.');
    }
    const saved: Backup = { kind: 'rule', before, addition };
    const files = [{ name: destination, text: addition, mode: after?.mode ?? 0 }];
    return {
      target,
      files,
      saved,
      before: digest(before),
      after: digest(after),
      revision: digest([target, choice, before, after]),
      write: () => replaceRule(file, before, after),
    };
  }

  preview(location: Location, action: Action): LibraryPreview {
    const { revision, files } = this.prepare(location, action);
    for (const [id, plan] of this.plans) if (plan.expires < Date.now()) this.plans.delete(id);
    if (this.plans.size >= 128) this.plans.delete(this.plans.keys().next().value!);
    const planId = randomUUID();
    this.plans.set(planId, { action, location, revision, expires: Date.now() + 300000 });
    if (action.promotion) setTimeout(() => this.plans.delete(planId), 300000).unref();
    return {
      ...action.choice,
      planId,
      checkout: path.basename(location.root),
      files: files.map(({ name, text, mode }) => ({ name, text, executable: !!(mode & 0o111) })),
    };
  }

  apply(location: Location, id: string) {
    const target = identity(location);
    const sql = this.db.db;
    const blocked = this.recover(location, []);
    const prior = sql
      .prepare('SELECT state FROM library_operations WHERE id=? AND target=?')
      .get(id, target);
    if (prior?.state === 'active' || prior?.state === 'done') return { ok: true };
    const plan = this.plans.get(id);
    if (!plan || plan.expires < Date.now() || digest(plan.location) !== digest(location))
      conflict('Preview expired or checkout changed. Preview again.');
    if (blocked.has(plan.action.choice.destination)) conflict();
    const operation = this.prepare(location, plan.action);
    if (operation.revision !== plan.revision) conflict();
    const { choice, undoId } = plan.action;
    const data: RecordData = {
      label: choice.label,
      destination: choice.destination,
      backup: operation.saved,
      memory: plan.action.promotion?.memory,
      undoId,
      before: operation.before,
      after: operation.after,
    };
    sql
      .prepare("INSERT INTO library_operations VALUES (?,?,'pending',?)")
      .run(id, target, JSON.stringify(data));
    this.plans.delete(id);
    operation.write();
    if (
      data.backup.kind === 'rule' &&
      digest(readLocal(path.join(location.root, choice.destination))) !== operation.after
    )
      conflict('Instruction file changed during the write. Review the checkout.');
    this.finish(id, data);
    return { ok: true };
  }
}
