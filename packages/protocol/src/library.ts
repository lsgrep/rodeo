import type { MemoryRef } from './memory.js';
import type { Project } from './index.js';

// Inspection and launch must resolve multi-repo prompts identically.
export function launchRepository(
  proj: Project,
  instruction: string,
  basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? ''
) {
  let repoPath = proj.primaryRepo;
  // Smart sub-repo matching for multi-repo projects (e.g., mentioning "extension" or "overlay2" inside Overlay)
  if (proj.repos.length > 1) {
    const lower = instruction.replace(/@\[[^\]]*\]/g, '').toLowerCase();
    for (const candidateRepo of proj.repos) {
      const base = basename(candidateRepo).toLowerCase();
      if (
        lower.includes(base) ||
        (base === 'overlay2' && /\b(extension|chrome|mv3|service worker)\b/.test(lower)) ||
        (base.includes('cli') && /\bcli\b/.test(lower))
      ) {
        repoPath = candidateRepo;
        break;
      }
    }
  }

  return repoPath;
}

export type LibraryItem = {
  kind: 'Instructions' | 'Skills' | 'MCP servers';
  name: string;
  scope: 'Host' | 'Checkout';
  source: string;
  agent: 'Claude Code' | 'Codex';
  status: 'Found' | 'Configured' | 'Disabled' | 'Cached' | 'Unknown';
};
export interface LibraryReport {
  scannedAt: string;
  choices?: LibraryChoice[];
  mcp?: ProjectMcpReport;
  items: LibraryItem[];
  warnings: string[];
  trees: { id: string; label: string }[];
  memory: { scope: 'personal' | 'project'; approved: number; pending: number }[];
}

export interface MemoryPromotion {
  memory: MemoryRef;
  provider: 'claude' | 'codex';
  title: string;
  text: string;
}

export interface LibraryChoice {
  linkedMemory?: MemoryRef & { needsReview: boolean };
  id: string;
  label: string;
  destination: string;
  undo: boolean;
}
export interface LibraryPreview extends LibraryChoice {
  planId: string;
  checkout: string;
  files: { name: string; text: string; executable: boolean }[];
}

export interface ProjectMcpServer {
  id: string;
  provider: 'codex' | 'claude';
  port: number;
}
export interface ProjectMcpReport {
  revision: string;
  project: string;
  servers: ProjectMcpServer[];
  running: (ProjectMcpServer & { sessionId: string; title: string })[];
}
export type ProjectMcpChange = { add: Pick<ProjectMcpServer, 'provider' | 'port'> } | { remove: string };
