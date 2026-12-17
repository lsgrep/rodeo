import fs from 'node:fs';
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
    const markerStart = `<!-- rodeo:rule:${rule.id}:start -->`;
    const markerEnd = `<!-- rodeo:rule:${rule.id}:end -->`;
    const block = [
      markerStart,
      `### [Rodeo Learned Rule] ${rule.title}`,
      rule.ruleContent.trim(),
      markerEnd,
    ].join('\n');

    const writtenFiles: string[] = [];

    for (const relTarget of rule.targets) {
      const fullPath = rulePath(repoRoot, relTarget);

      let existing = '';
      if (fs.existsSync(fullPath)) {
        existing = fs.readFileSync(fullPath, 'utf8');
      } else {
        existing = `# Shared Agent Instructions (${relTarget})\n\nManaged and synchronized across Claude Code, Codex, and Antigravity by Rodeo.\n`;
      }

      if (existing.includes(markerStart) && existing.includes(markerEnd)) {
        const regex = new RegExp(`${markerStart}[\\s\\S]*?${markerEnd}`, 'm');
        existing = existing.replace(regex, block);
      } else {
        existing = existing.trimEnd() + '\n\n' + block + '\n';
      }

      const fd = fs.openSync(fullPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
      try {
        if (fs.fstatSync(fd).nlink !== 1) throw Error('Unsafe rule file');
        fs.ftruncateSync(fd);
        fs.writeFileSync(fd, existing);
      } finally { fs.closeSync(fd); }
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
      this.db.versions.archive({kind:'rule',id:rule.id},rule);
      this.db.upsertRule({ ...rule, status: 'dismissed' });
    });
    this.broadcast({ type: 'state.updated' });
  }
}
