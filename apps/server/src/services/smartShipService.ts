import { detectCredentialBlockReason } from '../git/credentialFiles.js';
import { workspaceRoot } from './workspaceAccess.js';
import { exec, execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  RunRecord,
  ServerWsMessage,
  SmartShipFileCandidate,
  SmartShipPreview,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { GitService } from '../git/gitService.js';

export { detectCredentialBlockReason };

function runGitSync(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

function draftDeterministicCommitMessage(
  branch: string,
  candidates: SmartShipFileCandidate[]
): string {
  const allowed = candidates.filter((c) => !c.blockedReason);
  if (allowed.length === 0) return 'chore: update workspace';

  let prefix = 'chore';
  if (/^fix[/-]|ci-fix/i.test(branch)) prefix = 'fix';
  else if (/^feat[/-]/i.test(branch)) prefix = 'feat';
  else if (allowed.every((f) => /\.(md|mdx)$/i.test(f.path))) prefix = 'docs';
  else if (allowed.every((f) => /test|spec/i.test(f.path))) prefix = 'test';
  else prefix = 'update';

  const scopes = Array.from(
    new Set(
      allowed
        .map((f) => {
          const parts = f.path.split('/');
          if (parts[0] === 'apps' || parts[0] === 'packages' || parts[0] === 'src') {
            return parts[1]?.replace(/\.[^.]+$/, '');
          }
          return parts[0]?.replace(/\.[^.]+$/, '');
        })
        .filter(Boolean)
    )
  );
  const scopePart = scopes[0] && scopes.length <= 2 ? `(${scopes[0]})` : '';
  const names = allowed.slice(0, 2).map((f) => path.basename(f.path));
  const more = allowed.length > 2 ? ` (+${allowed.length - 2} more)` : '';
  return `${prefix}${scopePart}: update ${names.join(', ')}${more}`;
}

export class SmartShipService {
  constructor(
    private db: RodeoDb,
    private git: GitService,
    private broadcast: (msg: ServerWsMessage) => void
  ) {}

  public previewCommitAndPush(projectId: string, repoOverride?: string): SmartShipPreview {
    const project = this.db.getProject(projectId);
    const repoPath = path.resolve(repoOverride || project?.primaryRepo || this.db.defaultRepoPath);

    if (!workspaceRoot(this.db, repoPath, true)) throw Error('Choose a registered repository.');
    const diff = this.git.getDiffSummary(repoPath, 'main', true);
    const files: SmartShipFileCandidate[] = diff.files.map((f) => {
      const blockedReason = detectCredentialBlockReason(repoPath, f.path);
      return {
        path: f.path,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        blockedReason,
        defaultChecked: !blockedReason,
      };
    });

    return {
      projectId,
      repoPath,
      branch: diff.branch,
      cleanTree: files.filter((f) => !f.blockedReason).length === 0,
      files,
      suggestedCommitMessage: draftDeterministicCommitMessage(diff.branch, files),
    };
  }

  public async executeCommitAndPush(params: {
    projectId: string;
    repoPath?: string;
    files: string[];
    commitMessage: string;
    push?: boolean;
    inboxId?: string;
  }): Promise<{ ok: boolean; output: string; run: RunRecord }> {
    const preview = this.previewCommitAndPush(params.projectId, params.repoPath);
    const repoPath = preview.repoPath;
    const allowed = new Set(preview.files.filter(f => !f.blockedReason).map(f => f.path));
    const safeFiles = params.files.filter(f => allowed.has(f));
    if (safeFiles.length !== params.files.length) throw Error('Review the selected files again.');
    const staged = runGitSync(repoPath, ['diff', '--cached', '--name-only', '-z']);
    if (staged.split('\0').some(f => f && !safeFiles.includes(f))) throw Error('Unstage unselected files first.');

    if (safeFiles.length === 0) {
      throw new Error('No safe files selected to commit.');
    }
    const msg = params.commitMessage.trim() || preview.suggestedCommitMessage;

    const logs: string[] = [];
    runGitSync(repoPath, ['--literal-pathspecs', 'add', '--', ...safeFiles]);
    logs.push(`$ git add -- ${safeFiles.join(' ')}`);

    const commitOut = runGitSync(repoPath, ['commit', '-m', msg]);
    logs.push(`$ git commit -m ${JSON.stringify(msg)}\n${commitOut}`);

    const count = `${safeFiles.length} file${safeFiles.length === 1 ? '' : 's'}`;
    const record = (status: RunRecord['status'], diffStat: string, outcomeSummary: string): RunRecord => {
      const now = new Date().toISOString();
      return {
        id: `run-ship-${crypto.randomUUID().slice(0, 8)}`,
        projectId: params.projectId,
        sessionKind: 'ship',
        provider: 'shell',
        origin: 'ship_command',
        originLabel: 'Zero-AI Ship · Commit & Push',
        title: msg,
        instruction: logs.join('\n\n'),
        status,
        repoPath,
        branchName: preview.branch,
        diffStat,
        outcomeSummary,
        createdAt: now,
        updatedAt: now,
      };
    };

    if (params.push !== false) {
      try {
        const pushOut = await new Promise<string>((resolve, reject) => {
          execFile(
            'git', ['push', '-u', '--', 'origin', preview.branch],
            { cwd: repoPath, timeout: 45_000 },
            (err, stdout, stderr) => {
              const combined = `${stdout}\n${stderr}`.trim();
              if (err) reject(new Error(combined || err.message));
              else resolve(combined || 'Pushed to origin');
            }
          );
        });
        logs.push(`$ git push -u origin ${preview.branch}\n${pushOut}`);
      } catch (error) {
        // The commit already exists and its files no longer appear as changes.
        // Keep a record, and leave the Inbox item open until the push succeeds.
        const reason = error instanceof Error ? error.message : String(error);
        logs.push(`$ git push -u origin ${preview.branch}\n${reason}`);
        const summary = `Committed on ${preview.branch}, but the push failed. The commit is saved locally.`;
        this.db.upsertRun(record('error', `${count} committed, not pushed`, summary));
        this.broadcast({ type: 'state.updated' });
        throw new Error(`${summary} Fix the cause, then run git push in ${repoPath}.\n${reason}`);
      }
    }

    const run = record(
      'merged',
      `${count} pushed`,
      `Committed ${count} on ${preview.branch}${params.push !== false ? ' and pushed to origin' : ''} (0 AI tokens).`
    );
    this.db.upsertRun(run);

    if (params.inboxId) {
      this.db.resolveInboxItem(params.inboxId, 'resolved');
    }

    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: `Pushed ${safeFiles.length} file${safeFiles.length === 1 ? '' : 's'} on ${preview.branch} (0 tokens)`,
      level: 'success',
    });

    return { ok: true, output: logs.join('\n\n'), run };
  }

  public async executeProjectCommand(params: {
    projectId: string;
    commandId: string;
    inboxId?: string;
  }): Promise<{ ok: boolean; output: string; run: RunRecord }> {
    const project = this.db.getProject(params.projectId);
    if (!project) throw new Error('Project not found');
    const cmdDef = project.shipCommands.find((c) => c.id === params.commandId);
    if (!cmdDef) throw new Error(`Ship command "${params.commandId}" not found`);

    const cwd = path.resolve(cmdDef.cwd || project.primaryRepo);
    if (cmdDef.requireCleanTree) {
      const preview = this.previewCommitAndPush(project.id, cwd);
      if (!preview.cleanTree) {
        throw new Error('Working tree has uncommitted modifications. Commit & Push first.');
      }
    }

    const result = await new Promise<{ ok: boolean; output: string }>((resolve) => {
      exec(cmdDef.command, { cwd, timeout: 120_000 }, (err, stdout, stderr) => {
        const combined = `${stdout}\n${stderr}`.trim().slice(0, 6000) || '(exit 0)';
        resolve({ ok: !err, output: combined });
      });
    });

    const now = new Date().toISOString();
    const run: RunRecord = {
      id: `run-ship-${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      sessionKind: 'ship',
      provider: 'shell',
      origin: 'ship_command',
      originLabel: `Zero-AI Ship · ${cmdDef.label}`,
      title: `${project.name}: ${cmdDef.label}`,
      instruction: `$ cd ${cwd}\n$ ${cmdDef.command}\n\n${result.output}`,
      status: result.ok ? 'ready' : 'error',
      repoPath: cwd,
      branchName: this.git.getCurrentBranch(cwd),
      diffStat: result.ok ? 'Exit 0' : 'Failed',
      outcomeSummary: result.ok
        ? `Executed "${cmdDef.label}" in ${path.basename(cwd)} (0 AI tokens).`
        : `Command "${cmdDef.label}" exited with error: ${result.output.slice(0, 140)}`,
      createdAt: now,
      updatedAt: now,
    };
    this.db.upsertRun(run);

    if (params.inboxId && result.ok) {
      this.db.resolveInboxItem(params.inboxId, 'resolved');
    }

    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: result.ok
        ? `${project.name}: "${cmdDef.label}" succeeded (0 tokens)`
        : `${project.name}: "${cmdDef.label}" failed`,
      level: result.ok ? 'success' : 'warn',
    });

    return { ok: result.ok, output: result.output, run };
  }
}
