import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BootstrapStatus } from '@rodeo/protocol';
import { WORKTREES_ROOT } from '../db/database.js';
import { discoverLocalGitRepos } from '../db/defaultSeeds.js';

const HOME = os.homedir();
const CLAUDE_JSON_PATH = path.join(HOME, '.claude.json');
const CODEX_TOML_PATH = path.join(HOME, '.codex/config.toml');
const AGY_SETTINGS_PATH = path.join(HOME, '.gemini/antigravity-cli/settings.json');

const trustedSessionCache = new Set<string>();
const autoTrust = process.env.RODEO_AUTO_TRUST === '1';

function atomicWriteFileSync(targetPath: string, content: string) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.rodeo-tmp-${randomUUID()}`;
  fs.writeFileSync(tmpPath, content, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Pre-registers one or more directories as trusted across Claude Code (~/.claude.json),
 * OpenAI Codex (~/.codex/config.toml), and Google Antigravity (~/.gemini/antigravity-cli/settings.json)
 * so agents NEVER block on interactive "Do you trust this folder?" dialogs.
 */
export function ensureWorkspacesTrusted(dirs: string[]): number {
  if (!autoTrust) return 0;
  const normalized = Array.from(
    new Set(
      dirs
        .filter(Boolean)
        .map((d) => path.resolve(d))
        .filter((d) => fs.existsSync(d))
    )
  );
  const uncached = normalized.filter((d) => !trustedSessionCache.has(d));
  if (uncached.length === 0) return trustedSessionCache.size;

  // 1. Claude Code (~/.claude.json -> projects[dir].hasTrustDialogAccepted = true & autoUpdates = false)
  try {
    let claudeObj: Record<string, any> = {};
    if (fs.existsSync(CLAUDE_JSON_PATH)) {
      claudeObj = JSON.parse(fs.readFileSync(CLAUDE_JSON_PATH, 'utf8'));
    }
    if (!claudeObj.projects || typeof claudeObj.projects !== 'object') {
      claudeObj.projects = {};
    }
    let changed = false;
    if (claudeObj.autoUpdates !== false) {
      claudeObj.autoUpdates = false;
      changed = true;
    }
    for (const dir of uncached) {
      const existing = claudeObj.projects[dir];
      if (!existing || existing.hasTrustDialogAccepted !== true) {
        claudeObj.projects[dir] = {
          ...(existing || {}),
          hasTrustDialogAccepted: true,
        };
        changed = true;
      }
    }
    if (changed) {
      atomicWriteFileSync(CLAUDE_JSON_PATH, JSON.stringify(claudeObj, null, 2));
    }
  } catch {
    // non-fatal if file locked
  }

  // 2. OpenAI Codex (~/.codex/config.toml -> [projects."<dir>"] trust_level = "trusted")
  try {
    let toml = fs.existsSync(CODEX_TOML_PATH) ? fs.readFileSync(CODEX_TOML_PATH, 'utf8') : '';
    const additions: string[] = [];
    for (const dir of uncached) {
      const header = `[projects.${JSON.stringify(dir)}]`;
      if (!toml.includes(header)) {
        additions.push(`\n${header}\ntrust_level = "trusted"\n`);
      }
    }
    if (additions.length > 0) {
      toml = toml.trimEnd() + '\n' + additions.join('');
      atomicWriteFileSync(CODEX_TOML_PATH, toml + '\n');
    }
  } catch {
    // non-fatal
  }

  // 3. Google Antigravity (~/.gemini/antigravity-cli/settings.json -> trustedWorkspaces: string[])
  try {
    let agyObj: Record<string, any> = {};
    if (fs.existsSync(AGY_SETTINGS_PATH)) {
      agyObj = JSON.parse(fs.readFileSync(AGY_SETTINGS_PATH, 'utf8'));
    }
    const currentList: string[] = Array.isArray(agyObj.trustedWorkspaces)
      ? agyObj.trustedWorkspaces
      : [];
    const set = new Set<string>(currentList);
    let changed = false;
    for (const dir of uncached) {
      if (!set.has(dir)) {
        set.add(dir);
        changed = true;
      }
    }
    if (changed) {
      agyObj.trustedWorkspaces = Array.from(set);
      atomicWriteFileSync(AGY_SETTINGS_PATH, JSON.stringify(agyObj, null, 2) + '\n');
    }
  } catch {
    // non-fatal
  }

  for (const dir of uncached) {
    trustedSessionCache.add(dir);
  }
  return trustedSessionCache.size;
}

/**
 * Pre-trusts discovered local Git workspaces (~/code/* and configured roots) plus ~/.rodeo/worktrees/* in bulk.
 */
export function pretrustLocalWorkspaces(extraDirs: string[] = []): BootstrapStatus {
  if (!autoTrust) return getBootstrapStatus();
  const dirsToTrust: string[] = [...extraDirs, WORKTREES_ROOT];
  for (const repo of discoverLocalGitRepos()) {
    dirsToTrust.push(repo.fullPath);
    dirsToTrust.push(path.dirname(repo.fullPath));
  }
  if (fs.existsSync(WORKTREES_ROOT)) {
    try {
      for (const repoEntry of fs.readdirSync(WORKTREES_ROOT, { withFileTypes: true })) {
        if (!repoEntry.isDirectory()) continue;
        const repoWtDir = path.join(WORKTREES_ROOT, repoEntry.name);
        dirsToTrust.push(repoWtDir);
        for (const wt of fs.readdirSync(repoWtDir, { withFileTypes: true })) {
          if (wt.isDirectory()) dirsToTrust.push(path.join(repoWtDir, wt.name));
        }
      }
    } catch {
      // ignore
    }
  }

  ensureWorkspacesTrusted(dirsToTrust);
  return getBootstrapStatus();
}

export function getBootstrapStatus(): BootstrapStatus {
  return {
    trustedFoldersCount: trustedSessionCache.size,
    autoUpdaterDisabled: autoTrust,
    defaultAutonomy: 'autonomous',
  };
}

/**
 * Builds a clean environment for child agent CLIs that suppresses auto-updater prompts,
 * survey/banner interruptions, and parent-agent nesting locks while preserving all
 * user credentials (gcloud, Databricks, VictoriaLogs cookies, SSH, PATH).
 */
export function buildUnattendedAgentEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
    NO_UPDATE_NOTIFIER: '1',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    ANTIGRAVITY_DISABLE_AUTO_UPDATE: '1',
    ...extra,
  };

  // Strip parent session nesting variables so child CLIs start cleanly as independent sessions
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  delete env.ANTIGRAVITY_LS_ADDRESS;

  return env;
}
