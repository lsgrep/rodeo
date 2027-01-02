import { readLocal, replaceRule, ruleChange } from './libraryFiles.js';
import { rulePath, workspaceRoot } from './workspaceAccess.js';
import type { LearnedRule, ServerWsMessage } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

export class RuleSyncService {
  constructor(
    private db: RodeoDb,
    private broadcast: (msg: ServerWsMessage) => void
  ) {}

  public syncRuleToFiles(ruleId: string): { rule: LearnedRule; writtenFiles: string[] } {
    const rule = this.db.getRule(ruleId);
    if (!rule) throw new Error('Rule not found');

    const repoRoot = workspaceRoot(this.db, rule.targetRepo);
    if (!repoRoot) throw Error('Choose a registered repository');
    const writtenFiles: string[] = [];
    const changes = rule.targets.map((relTarget) => {
      const fullPath = rulePath(repoRoot, relTarget);
      const before = readLocal(fullPath);
      const text =
        before?.text ??
        `# Shared Agent Instructions (${relTarget})\n\nManaged and synchronized across Claude Code, Codex, and Antigravity by Rodeo.\n`;
      return { fullPath, before, text, addition: ruleChange(rule, text) };
    });
    for (const { fullPath, before, text, addition } of changes) {
      if (addition)
        replaceRule(fullPath, before, { text: text + addition, mode: before?.mode ?? 0o600 });
      writtenFiles.push(fullPath);
    }

    const updated: LearnedRule = {
      ...rule,
      status: 'synced',
      syncedAt: new Date().toISOString(),
    };
    this.db.upsertRule(updated);
    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: `Synced "${rule.title}" to ${rule.targets.join(', ')}`,
      level: 'success',
    });

    return { rule: updated, writtenFiles };
  }

  public dismissRule(ruleId: string) {
    const rule = this.db.getRule(ruleId);
    if (!rule) throw new Error('Rule not found');
    this.db.versions.commit(`Dismissed rule · ${rule.title}`, () => {
      this.db.versions.archive({ kind: 'rule', id: rule.id }, rule);
      this.db.upsertRule({ ...rule, status: 'dismissed' });
    });
    this.broadcast({ type: 'state.updated' });
  }
}
