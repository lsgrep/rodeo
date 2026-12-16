import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Playbook,
  ProviderId,
  TaskCategory,
  TaskMasterIntakeResponse,
  TaskMasterRoutePlan,
  TaskWeight,
  WorkspaceMode,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { discoverLocalGitRepos } from '../db/defaultSeeds.js';
import type { HistoricalSearchIndexer } from '../discovery/historicalIndexer.js';
import type { SwarmOrchestrator } from './swarmOrchestrator.js';
import { runHeadlessAgentTurn } from '../adapters/cliRunner.js';

interface ExtractedSignals {
  gitlabMr?: { url: string; projectSlug: string; mrIid: string; matchedLocalRepo?: string };
  githubPr?: { url: string; repoName: string; prNum: string; matchedLocalRepo?: string };
  gitlabPipelineOrCommit?: string;
  jiraKeys: string[];
  mentionedLocalRepos: string[];
  allLocalRepos: { name: string; fullPath: string }[];
}

function listLocalRepos(defaultRepo: string): { name: string; fullPath: string }[] {
  return discoverLocalGitRepos(defaultRepo);
}

function matchRepoByName(
  slug: string,
  repos: { name: string; fullPath: string }[]
): string | undefined {
  const lower = slug.toLowerCase();
  const exact = repos.find((r) => r.name.toLowerCase() === lower);
  if (exact) return exact.fullPath;
  const partial = repos.find(
    (r) => lower.includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(lower)
  );
  return partial?.fullPath;
}

export function extractSignals(rawText: string, defaultRepo: string): ExtractedSignals {
  const allLocalRepos = listLocalRepos(defaultRepo);

  // 1. GitLab Merge Request URL: https://gitlab.../group/project/-/merge_requests/570
  let gitlabMr: ExtractedSignals['gitlabMr'];
  const glMrMatch = rawText.match(
    /(https?:\/\/[^\s/]+\/([^\s]+?)\/-\/merge_requests\/(\d+)[^\s]*)/i
  );
  if (glMrMatch) {
    const projectPath = glMrMatch[2];
    const projectSlug = projectPath.split('/').pop() || projectPath;
    gitlabMr = {
      url: glMrMatch[1],
      projectSlug,
      mrIid: glMrMatch[3],
      matchedLocalRepo: matchRepoByName(projectSlug, allLocalRepos),
    };
  }

  // 2. GitHub PR URL: https://github.com/org/repo/pull/123
  let githubPr: ExtractedSignals['githubPr'];
  const ghPrMatch = rawText.match(/(https?:\/\/github\.com\/[^/\s]+\/([^/\s]+)\/pull\/(\d+)[^\s]*)/i);
  if (ghPrMatch) {
    githubPr = {
      url: ghPrMatch[1],
      repoName: ghPrMatch[2],
      prNum: ghPrMatch[3],
      matchedLocalRepo: matchRepoByName(ghPrMatch[2], allLocalRepos),
    };
  }

  // 3. GitLab Pipeline / Commit / Blob URL
  const glOtherMatch = rawText.match(
    /(https?:\/\/[^\s/]+\/([^\s]+?)\/-\/(?:pipelines|commit|blob|issues)\/[^\s]+)/i
  );
  const gitlabPipelineOrCommit = glOtherMatch ? glOtherMatch[1] : undefined;

  // 4. Issue / Jira ticket keys (PROJ-1234, ENG-123, OPS-456, etc.)
  const jiraKeys = Array.from(
    new Set(
      Array.from(rawText.matchAll(/\b([A-Z]{2,6}-\d{1,6})\b/g)).map((m) => m[1].toUpperCase())
    )
  );

  // 5. Local repo names mentioned directly in text
  const lowerText = rawText.toLowerCase();
  const mentionedLocalRepos = allLocalRepos
    .filter((r) => r.name.length >= 3 && lowerText.includes(r.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)
    .map((r) => r.fullPath);

  if (!mentionedLocalRepos.length && glOtherMatch) {
    const slug = glOtherMatch[2].split('/').pop() || '';
    const m = matchRepoByName(slug, allLocalRepos);
    if (m) mentionedLocalRepos.push(m);
  }

  return {
    gitlabMr,
    githubPr,
    gitlabPipelineOrCommit,
    jiraKeys,
    mentionedLocalRepos,
    allLocalRepos,
  };
}

export class TaskMasterService {
  constructor(
    private db: RodeoDb,
    private indexer: HistoricalSearchIndexer,
    private orchestrator: SwarmOrchestrator
  ) {}

  /**
   * Analyzes any raw, messy, or vague user input (Slack message, GitLab MR link, Jira ticket,
   * error snippet, or rough idea) and returns a concrete routing plan.
   */
  public async analyzeRequest(
    rawInput: string,
    preferredProvider: ProviderId = this.db.versions.agents().provider
  ): Promise<TaskMasterRoutePlan> {
    const trimmed = rawInput.trim();
    const signals = extractSignals(trimmed, this.db.defaultRepoPath);
    const playbooks = this.db.listPlaybooks();

    // Find top related historical/live sessions using FTS5 keywords
    const searchKeywords = [
      signals.gitlabMr?.projectSlug,
      signals.gitlabMr ? `MR ${signals.gitlabMr.mrIid}` : '',
      ...signals.jiraKeys,
      trimmed
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4)
        .slice(0, 5)
        .join(' '),
    ]
      .filter(Boolean)
      .join(' ')
      .trim();

    const relatedHits = searchKeywords
      ? this.indexer
          .search({ query: searchKeywords, hideInternal: true, limit: 4 })
          .filter((h) => h.kind === 'solo' || h.kind === 'swarm')
      : [];

    const relatedSessions = relatedHits.map((h) => ({
      id: h.id,
      title: h.title,
      provider: h.provider,
    }));

    const repoCatalog = signals.allLocalRepos
      .slice(0, 45)
      .map((r) => `- ${r.name} (${r.fullPath})`)
      .join('\n');

    const playbookCatalog = playbooks
      .map(
        (p) =>
          `- id="${p.id}" | title="${p.title}" | defaultRepo="${p.defaultRepoPath || ''}" | workspace="${p.workspaceMode || 'in-place'}" | desc="${p.description.slice(0, 140)}"`
      )
      .join('\n');

    const relatedSummary =
      relatedSessions.length > 0
        ? relatedSessions.map((s) => `- id="${s.id}" (${s.provider || 'swarm'}): "${s.title}"`).join('\n')
        : '(none)';

    const detectedSummary = JSON.stringify(
      {
        gitlabMr: signals.gitlabMr,
        githubPr: signals.githubPr,
        gitlabUrl: signals.gitlabPipelineOrCommit,
        jiraKeys: signals.jiraKeys,
        mentionedLocalRepos: signals.mentionedLocalRepos,
      },
      null,
      2
    );

    const prompt = [
      `You are the 🧠 Task Master — the intelligent intake router for Rodeo (an AI agent orchestration hub managing Claude Code, OpenAI Codex, and Google Antigravity across local Git repositories).`,
      `The user just pasted a raw input (could be a vague Slack message, a GitLab MR URL, a Jira ticket, an incident ping, or a rough idea).`,
      `RAW USER INPUT:\n"""\n${trimmed}\n"""`,
      `AUTO-EXTRACTED SIGNALS:\n${detectedSummary}`,
      `AVAILABLE LOCAL REPOSITORIES ON DISK:\n${repoCatalog}`,
      `AVAILABLE PLAYBOOKS:\n${playbookCatalog}`,
      `RELATED RECENT SESSIONS:\n${relatedSummary}`,
      `Your job: Classify the request, make a sharp judgment call on TASK WEIGHT (whether a single Solo agent is faster/better vs when a multi-agent Swarm/Playbook is truly warranted), pick the best target repository from AVAILABLE LOCAL REPOSITORIES, and rewrite the raw input into a crisp, self-contained mission brief.`,
      `Output strictly ONE JSON object (no markdown fences) with this exact schema:`,
      `{`,
      `  "category": "code_review" | "incident_or_debug" | "fraud_or_ato_hunt" | "feature_or_bugfix" | "oncall_or_ops" | "doc_or_proposal" | "quick_question",`,
      `  "categoryLabel": "Short human badge, e.g. 'GitLab MR Code Review' or 'ATO / Key Leak Hunt' or 'Feature Implementation'",`,
      `  "weight": "light" | "standard" | "heavy",`,
      `  "confidence": "high" | "needs_clarification",`,
      `  "title": "Clean concise task title (max 60 chars)",`,
      `  "reasoning": "1-sentence explanation of your judgment call (especially WHY you chose a fast Solo agent vs a multi-agent Swarm/Playbook, and which repo).",`,
      `  "executionKind": "solo" | "playbook" | "swarm" | "continue_session",`,
      `  "playbookId": "pb-... (ONLY when weight == 'heavy' and executionKind == 'playbook')",`,
      `  "soloProvider": "claude" | "codex" | "agy" (required when executionKind == 'solo')",`,
      `  "customMembers": [{"provider": "claude"|"codex"|"agy", "role": "...", "instruction": "..."}] (ONLY when weight == 'heavy' and executionKind == 'swarm'),`,
      `  "continueSessionId": "id from RELATED RECENT SESSIONS only when user explicitly asks to continue/update that exact work",`,
      `  "targetRepoPath": "/Users/... exact fullPath from AVAILABLE LOCAL REPOSITORIES",`,
      `  "workspaceMode": "in-place" | "worktree",`,
      `  "synthesizedObjective": "Clear, actionable mission prompt preserving all URLs, IDs, timestamps, and Slack details from the raw input.",`,
      `  "clarificationQuestion": "Only if confidence == 'needs_clarification': 1 short question",`,
      `  "clarificationChoices": [{"label": "Option button text", "hint": "Additional steer appended on click", "repoPath": "/Users/..."}]`,
      `}`,
      `CRITICAL JUDGMENT CALL — SOLO AGENT vs SWARM / PLAYBOOK (DO NOT OVER-ENGINEER!):`,
      `- Swarms & Playbooks spawn 3 separate CLI processes plus a Supervisor. That is TOO HEAVY for 85%+ of daily tasks! Default to executionKind="solo" ("light" or "standard" weight) whenever ONE capable agent can finish the job directly.`,
      `- Use executionKind="solo" (weight="light" or "standard") for:`,
      `  1. Normal Code / MR / PR Reviews: Reviewing a GitLab MR or GitHub PR diff -> weight="standard", executionKind="solo", soloProvider="${preferredProvider}", workspaceMode="in-place". Include the exact MR/PR URL and tell the agent to inspect via \`glab mr view\` / \`gh pr view\` / local git. ONLY use a cross-review playbook if the user explicitly asks for "cross-model", "blind dual review", "swarm review", or flags a massive high-risk production migration.`,
      `  2. Focused Security / Fraud / Anomaly Hunts: Checking a Slack ping about suspicious API activity, leaked credentials, ASN/IP spikes, or updating an investigation report -> weight="standard", executionKind="solo", soloProvider="${preferredProvider}", workspaceMode="in-place". ONLY escalate to a multi-agent playbook/swarm if the user asks for a multi-workstream campaign or explicitly asks for a playbook/swarm.`,
      `  3. Single-Service Debug / Log Check / DAG Error / Feature or Bugfix: Investigating one error, checking logs/metrics, drafting a ticket/spec, or fixing a scoped bug in one repo -> executionKind="solo", soloProvider="${preferredProvider}". Use workspaceMode="worktree" ONLY when modifying code for a feature/bugfix; use "in-place" for read-only reviews, hunts, and investigations.`,
      `CRITICAL PROVIDER SELECTION RULE:`,
      `- Use "${preferredProvider}" for solo tasks unless the user names another agent.`,
      `- In synthesizedObjective, explicitly remind the agent to use CLI tools/skills (gh, glab, git, log/metric/SQL CLIs) and NEVER computer-use or browser GUI.`,
      `- Reserve weight="heavy" (executionKind="playbook" or "swarm") STRICTLY for genuinely multi-stage / multi-agent campaigns:`,
      `  a) User explicitly mentions "swarm", "playbook", "multi-agent", "cross-review", "blind review", or "weekly oncall digest" / "estate sweep".`,
      `  b) Cross-system root-cause + patch campaign spanning multiple services/pipelines simultaneously.`,
      `  c) End-to-end multi-stage architecture + implementation + independent verification of a large complex feature across subsystems (executionKind="swarm").`,
      `- Default confidence to "high" whenever a reasonable repo & action can be inferred! Only set confidence="needs_clarification" (with 2-3 concrete clarificationChoices) when the prompt is so vague (e.g. "fix the timeout") that guessing the repo would likely be wrong.`,
      `IMPORTANT: Do NOT call any tools, do NOT read files, and do NOT run shell commands. Route purely from the signals and catalogs above and output the JSON immediately.`,
    ].join('\n\n');

    try {
      const res = await runHeadlessAgentTurn({
        provider: 'agy',
        settings: this.db.versions.agents().agy,
        cwd: this.db.defaultRepoPath,
        prompt,
        autonomyMode: 'autonomous',
        effort: 'low',
      });

      const jsonMatch = res.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return this.normalizePlan(
          parsed,
          trimmed,
          signals,
          playbooks,
          relatedSessions,
          preferredProvider
        );
      }
    } catch {
      // Fall back to deterministic heuristic router below
    }

    return this.deterministicFallback(
      trimmed,
      signals,
      playbooks,
      relatedSessions,
      preferredProvider
    );
  }

  private normalizePlan(
    parsed: Record<string, any>,
    rawInput: string,
    signals: ExtractedSignals,
    playbooks: Playbook[],
    relatedSessions: TaskMasterRoutePlan['relatedSessions'],
    preferredProvider: ProviderId = this.db.versions.agents().provider
  ): TaskMasterRoutePlan {
    const validRepoSet = new Set(signals.allLocalRepos.map((r) => r.fullPath));
    let targetRepoPath = String(parsed.targetRepoPath || '');
    if (!validRepoSet.has(targetRepoPath)) {
      const bySlug = targetRepoPath ? matchRepoByName(path.basename(targetRepoPath), signals.allLocalRepos) : undefined;
      targetRepoPath =
        bySlug ||
        signals.gitlabMr?.matchedLocalRepo ||
        signals.githubPr?.matchedLocalRepo ||
        signals.mentionedLocalRepos[0] ||
        this.db.defaultRepoPath;
    }

    let executionKind: TaskMasterRoutePlan['executionKind'] =
      ['playbook', 'swarm', 'solo', 'continue_session'].includes(parsed.executionKind)
        ? parsed.executionKind
        : 'solo';

    let playbookId: string | undefined = parsed.playbookId ? String(parsed.playbookId) : undefined;
    if (executionKind === 'playbook') {
      const pb = playbooks.find((p) => p.id === playbookId);
      if (!pb) {
        executionKind = 'swarm';
        playbookId = undefined;
      } else if (!signals.gitlabMr && !signals.mentionedLocalRepos.length && pb.defaultRepoPath) {
        targetRepoPath = pb.defaultRepoPath;
      }
    }

    const category: TaskCategory = [
      'code_review',
      'incident_or_debug',
      'fraud_or_ato_hunt',
      'feature_or_bugfix',
      'oncall_or_ops',
      'doc_or_proposal',
      'quick_question',
    ].includes(parsed.category)
      ? parsed.category
      : 'quick_question';

    let weight: TaskWeight = ['light', 'standard', 'heavy'].includes(parsed.weight)
      ? parsed.weight
      : executionKind === 'playbook' || executionKind === 'swarm'
        ? 'heavy'
        : 'standard';

    // Guardrail: If Task Master judged weight as light/standard, enforce solo agent instead of heavy 3-agent swarm!
    if (weight !== 'heavy' && (executionKind === 'swarm' || executionKind === 'playbook')) {
      executionKind = 'solo';
      playbookId = undefined;
    }
    if (executionKind === 'swarm' || executionKind === 'playbook') {
      weight = 'heavy';
    }

    const chosenSoloProvider: ProviderId = /\b@?codex\b/i.test(rawInput)
      ? 'codex'
      : /\b@?(agy|antigravity)\b/i.test(rawInput)
        ? 'agy'
        : /\b@?claude\b/i.test(rawInput) ? 'claude' : preferredProvider;

    const workspaceMode: WorkspaceMode =
      parsed.workspaceMode === 'worktree' ? 'worktree' : 'in-place';

    return {
      category,
      categoryLabel: String(parsed.categoryLabel || category.replace(/_/g, ' ').toUpperCase()),
      weight,
      confidence: parsed.confidence === 'needs_clarification' ? 'needs_clarification' : 'high',
      title: String(parsed.title || rawInput.slice(0, 56)).slice(0, 72),
      reasoning: String(
        parsed.reasoning || `Routed to ${path.basename(targetRepoPath)} (${executionKind}).`
      ),
      executionKind,
      playbookId,
      soloProvider: chosenSoloProvider,
      customMembers: Array.isArray(parsed.customMembers) ? parsed.customMembers : undefined,
      continueSessionId: parsed.continueSessionId ? String(parsed.continueSessionId) : undefined,
      targetRepoPath,
      workspaceMode,
      synthesizedObjective: String(parsed.synthesizedObjective || rawInput),
      relatedSessions,
      clarificationQuestion: parsed.clarificationQuestion
        ? String(parsed.clarificationQuestion)
        : undefined,
      clarificationChoices: Array.isArray(parsed.clarificationChoices)
        ? parsed.clarificationChoices
        : undefined,
    };
  }

  private deterministicFallback(
    rawInput: string,
    signals: ExtractedSignals,
    playbooks: Playbook[],
    relatedSessions: TaskMasterRoutePlan['relatedSessions'],
    preferredProvider: ProviderId = this.db.versions.agents().provider
  ): TaskMasterRoutePlan {
    const lower = rawInput.toLowerCase();

    const wantsHeavySwarm =
      /\b(swarm|playbook|cross[- ]?model|blind review|dual review|multi[- ]?agent|weekly digest|estate sweep)\b/.test(
        lower
      );

    if (signals.gitlabMr || signals.githubPr || /\bmr\b|\bmerge request\b|\bcode review\b|\breview pr\b/.test(lower)) {
      const repo =
        signals.gitlabMr?.matchedLocalRepo ||
        signals.githubPr?.matchedLocalRepo ||
        signals.mentionedLocalRepos[0] ||
        this.db.defaultRepoPath;
      const crossReviewPb = playbooks.find((p) =>
        /cross[-_ ]?review/i.test(`${p.id} ${p.title}`)
      );
      const mrLabel = signals.gitlabMr
        ? `MR !${signals.gitlabMr.mrIid} (${signals.gitlabMr.projectSlug})`
        : signals.githubPr
          ? `PR #${signals.githubPr.prNum}`
          : 'Code Review';
      if (wantsHeavySwarm) {
        return {
          category: 'code_review',
          categoryLabel: 'Cross-Model MR Review',
          weight: 'heavy',
          confidence: 'high',
          title: `Cross-Review ${mrLabel}`,
          reasoning: `Explicit multi-agent / cross-model review requested for ${path.basename(repo)} — launching blind dual-reviewer playbook.`,
          executionKind: crossReviewPb ? 'playbook' : 'swarm',
          playbookId: crossReviewPb?.id,
          targetRepoPath: repo,
          workspaceMode: 'in-place',
          synthesizedObjective: rawInput,
          relatedSessions,
        };
      }
      return {
        category: 'code_review',
        categoryLabel: 'MR Code Review',
        weight: 'standard',
        confidence: 'high',
        title: `Review ${mrLabel}`,
        reasoning: `Single MR code review does not need a 3-agent swarm — spawning a dedicated ${preferredProvider.toUpperCase()} reviewer in ${path.basename(repo)} (in-place).`,
        executionKind: 'solo',
        soloProvider: preferredProvider,
        targetRepoPath: repo,
        workspaceMode: 'in-place',
        synthesizedObjective: rawInput,
        relatedSessions,
      };
    }

    if (/ato|api key|stolen key|card.?test|fraud|compromise|victim/.test(lower)) {
      const fraudRepo =
        signals.mentionedLocalRepos[0] ||
        matchRepoByName('fraud-detection', signals.allLocalRepos) ||
        this.db.defaultRepoPath;
      const fraudPb = playbooks.find((p) => /ato|fraud/i.test(`${p.id} ${p.title}`));
      if (wantsHeavySwarm && fraudPb) {
        return {
          category: 'fraud_or_ato_hunt',
          categoryLabel: 'Multi-Stage Security Campaign',
          weight: 'heavy',
          confidence: 'high',
          title: `Security Campaign: ${rawInput.slice(0, 44)}`,
          reasoning: 'Multi-agent security campaign requested — launching multi-stage playbook.',
          executionKind: 'playbook',
          playbookId: fraudPb.id,
          targetRepoPath: fraudRepo,
          workspaceMode: 'in-place',
          synthesizedObjective: rawInput,
          relatedSessions,
        };
      }
      return {
        category: 'fraud_or_ato_hunt',
        categoryLabel: 'Security / Anomaly Hunt',
        weight: 'standard',
        confidence: 'high',
        title: `Investigation: ${rawInput.slice(0, 48)}`,
        reasoning: `Focused investigation is fastest with a single ${preferredProvider.toUpperCase()} agent using local CLI skills in ${path.basename(fraudRepo)}.`,
        executionKind: 'solo',
        soloProvider: preferredProvider,
        targetRepoPath: fraudRepo,
        workspaceMode: 'in-place',
        synthesizedObjective: rawInput,
        relatedSessions,
      };
    }

    const repo = signals.mentionedLocalRepos[0] || this.db.defaultRepoPath;
    return {
      category: 'quick_question',
      categoryLabel: 'Focused Agent Task',
      weight: 'light',
      confidence: 'high',
      title: rawInput.slice(0, 58),
      reasoning: `Scoped task — spawning a single ${preferredProvider.toUpperCase()} agent in ${path.basename(repo)} instead of a heavy swarm.`,
      executionKind: 'solo',
      soloProvider: preferredProvider,
      targetRepoPath: repo,
      workspaceMode: 'in-place',
      synthesizedObjective: rawInput,
      relatedSessions,
    };
  }

  /**
   * Executes a TaskMasterRoutePlan immediately (or after user confirms/picks a clarification option).
   */
  public async executePlan(plan: TaskMasterRoutePlan): Promise<{
    targetKind: 'swarm' | 'solo';
    targetId: string;
  }> {
    if (plan.executionKind === 'continue_session' && plan.continueSessionId) {
      const existingSwarm = this.db.getSwarm(plan.continueSessionId);
      if (existingSwarm) {
        await this.orchestrator.sendMessageToSwarm(
          existingSwarm.id,
          'supervisor',
          plan.synthesizedObjective
        );
        return { targetKind: 'swarm', targetId: existingSwarm.id };
      }
      const existingSolo = this.db.getSolo(plan.continueSessionId, false);
      if (existingSolo) {
        void this.orchestrator.sendSoloTurn(existingSolo.id, plan.synthesizedObjective, true);
        return { targetKind: 'solo', targetId: existingSolo.id };
      }
    }

    if (plan.executionKind === 'playbook' && plan.playbookId) {
      const pb = this.db.getPlaybook(plan.playbookId);
      if (pb) {
        const swarm = await this.orchestrator.dispatchSwarm({
          title: plan.title || `Playbook: ${pb.title}`,
          objective: `${plan.synthesizedObjective}\n\n---\nPlaybook Context (${pb.title}): ${pb.description}`,
          repoPath: plan.targetRepoPath || pb.defaultRepoPath || this.db.defaultRepoPath,
          pattern: 'playbook',
          workspaceMode: plan.workspaceMode || pb.workspaceMode || 'in-place',
          autonomyMode: 'autonomous',
          members: pb.steps.map((s) => ({
            provider: s.provider,
            role: s.role,
            instruction: `${s.instruction}\n\nSpecific Task Context:\n${plan.synthesizedObjective}`,
          })),
        });
        return { targetKind: 'swarm', targetId: swarm.id };
      }
    }

    if (plan.executionKind === 'swarm') {
      const swarm = await this.orchestrator.dispatchSwarm({
        title: plan.title,
        objective: plan.synthesizedObjective,
        repoPath: plan.targetRepoPath,
        pattern: 'collaborative',
        workspaceMode: plan.workspaceMode,
        autonomyMode: 'autonomous',
        members: plan.customMembers,
      });
      return { targetKind: 'swarm', targetId: swarm.id };
    }

    // Solo execution
    const solo = await this.orchestrator.dispatchSolo({
      provider: plan.soloProvider || this.db.versions.agents().provider,
      title: plan.title,
      prompt: plan.synthesizedObjective,
      repoPath: plan.targetRepoPath,
      useWorktree: plan.workspaceMode === 'worktree',
      autonomyMode: 'autonomous',
    });
    return { targetKind: 'solo', targetId: solo.id };
  }

  public async handleIntake(params: {
    rawInput: string;
    autoDispatch?: boolean;
    preferredProvider?: ProviderId;
  }): Promise<TaskMasterIntakeResponse> {
    const plan = await this.analyzeRequest(
      params.rawInput,
      params.preferredProvider || this.db.versions.agents().provider
    );
    const shouldDispatch =
      params.autoDispatch !== false && plan.confidence === 'high';

    if (!shouldDispatch) {
      return { plan, dispatched: false };
    }

    const launched = await this.executePlan(plan);
    return {
      plan,
      dispatched: true,
      targetKind: launched.targetKind,
      targetId: launched.targetId,
    };
  }
}
