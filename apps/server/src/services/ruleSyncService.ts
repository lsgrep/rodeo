import fs from 'node:fs';
import path from 'node:path';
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

    const repoRoot = fs.existsSync(rule.targetRepo) ? rule.targetRepo : this.db.defaultRepoPath;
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
      const fullPath = path.join(repoRoot, relTarget);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });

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

      fs.writeFileSync(fullPath, existing, 'utf8');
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
