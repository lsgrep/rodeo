import type { AgentDefaults } from '@rodeo/protocol';
import fs from 'node:fs';
import path from 'node:path';
import type { RsiBlueprint } from '@rodeo/protocol';
import { z } from 'zod';
import { previewAgent } from '../services/previewAgent.js';
import { safeLine, safeSourceContents } from '../services/upgradeContext.js';

const field = z.string().trim().min(1).max(32000);
const draft = z.object({
  tag: field,
  description: field,
  blueprint: z.object({
    objective: field,
    groundTruthHarvest: field,
    traceForensics: field,
    mutationRules: field,
    fitnessGates: field,
    promotionGate: field,
    focusPresets: z.array(z.object({ label: field, focusText: z.string() })).optional(),
  }),
});

/**
 * Inspects a target repository's top-level layout (README, AGENTS.md, CLAUDE.md, package.json, tests)
 * and drafts a GitHub-native 6-pillar structured `RsiBlueprint`.
 */
export async function draftStructuredRsiBlueprint(params: {
  settings: AgentDefaults;
  title: string;
  targetRepo: string;
  objectiveHint: string;
}): Promise<{ tag: string; description: string; blueprint: RsiBlueprint; warning?: string }> {
  const repoDir = fs.existsSync(params.targetRepo) ? path.resolve(params.targetRepo) : process.cwd();
  let topEntries: string[] = [];
  try {
    topEntries = fs
      .readdirSync(repoDir)
      .filter((n) => !n.startsWith('.') && safeLine(n))
      .slice(0, 40);
  } catch {
    // ignore
  }

  let docSnippet = '';
  for (const cand of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'package.json']) {
    const contents = await safeSourceContents(repoDir, cand);
    if (contents) {
      docSnippet +=
        `\n--- ${cand} ---\n` + contents.split(/\r?\n/).filter(safeLine).join('\n').slice(0, 1800);
    }
  }

  const prompt = [
    `You are the Rodeo Routine Architect. Design a concrete, GitHub-native 6-pillar Recursive Self-Improvement (RSI) Blueprint for the following repository.`,
    `Title: ${params.title}`,
    `Target Repository: ${repoDir}`,
    `Objective or metric: ${params.objectiveHint || params.title}`,
    `Repository Top-Level Entries: ${topEntries.join(', ')}`,
    docSnippet ? `Repository Excerpts:\n${docSnippet}` : '',
    `Output strictly ONE JSON object (no markdown fences) matching this exact schema:`,
    `{`,
    `  "tag": "Short 3-6 word badge summarizing metric + harvest + gate",`,
    `  "description": "1-sentence summary of what this routine measures, diagnoses, mutates, verifies, and proposes.",`,
    `  "blueprint": {`,
    `    "objective": "Concrete primary metric, target direction, and non-regression constraints.",`,
    `    "groundTruthHarvest": "Exact CLI commands, analytics/GSC/GA queries, or test fixtures to measure current baseline and rank the top gap.",`,
    `    "traceForensics": "How to inspect logs, traces, eval fixtures, and local code paths (1 hop upstream/downstream) to attribute root cause.",`,
    `    "mutationRules": "Isolated git worktree branch rules, editable modules, modular boundaries, and anti-overfitting guardrails.",`,
    `    "fitnessGates": "Mandatory pass/fail verification commands: unit/contract tests, offline eval fixtures, and zero-regression checks.",`,
    `    "promotionGate": "Never auto-merge or auto-deploy. Push branch, open Draft GitHub PR (gh pr create --draft), and emit Before/After RSI Scorecard + RODEO_METRIC line.",`,
    `    "focusPresets": [`,
    `      { "label": "Full Default Cycle", "focusText": "" },`,
    `      { "label": "Focused Cohort", "focusText": "1-sentence focus override..." }`,
    `    ]`,
    `  }`,
    `}`,
    `IMPORTANT: Do NOT call any tools, do NOT read files, and do NOT run commands. Output the JSON immediately.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const agent = previewAgent(params.settings);
  let warning: string;
  try {
    const result = draft.safeParse(await agent.complete(prompt));
    if (result.success) return result.data;
    warning = agent.name + ' returned an incomplete blueprint.';
  } catch (error) {
    warning =
      error instanceof Error && 'statusCode' in error
        ? error.message
        : agent.name + ' could not draft the blueprint.';
  }

  return {
    warning: warning + ' Showing the built-in template.',
    tag: 'Closed-Loop Metric · GitHub Draft PR Gate',
    description: params.objectiveHint || `Closed-loop improvement cycle on ${path.basename(repoDir)}`,
    blueprint: {
      objective: `Improve ${params.objectiveHint || params.title} in ${repoDir} with measurable gain on the target metric and zero regressions on existing tests.`,
      groundTruthHarvest:
        '1. Measure current baseline over a fixed UTC window or eval fixture suite and compare with prior routine run metrics.\n2. Rank the top 1–2 highest-leverage failure cohorts or conversion opportunities.',
      traceForensics:
        '1. Correlate selected cases against local source files, logs, and unit/eval fixtures.\n2. Trace 1 hop upstream and downstream before proposing changes.',
      mutationRules:
        '1. Work on an isolated `rodeo/<slug>` branch in a dedicated Git worktree.\n2. Keep changes minimal and generalizable; add regression tests covering the target cohort.',
      fitnessGates:
        '1. Project typecheck, lint, and unit/contract test suites must pass 100%.\n2. Target metric or fixture pass-rate must improve with zero regressions on control checks.',
      promotionGate:
        'Never auto-merge or auto-deploy. Push the branch, open a Draft GitHub PR (`gh pr create --draft`), and output a Before/After Scorecard ending with `RODEO_METRIC: <value> | SUMMARY: <outcome>`.',
      focusPresets: [{ label: 'Full Default Cycle', focusText: '' }],
    },
  };
}
