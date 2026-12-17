import { migrateGoalGraph } from '../src/services/goalGraph.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { migrateResults } from '../src/services/goalResults.js';
import { migrateGoalActions } from '../src/services/goalActions.js';
import { canCheckProblem, goalProblems, splitGoalItems } from '@rodeo/protocol';
import { BrowserWorkflow } from '../src/services/browserWorkflow.js';
import type { SessionRunner } from '../src/services/investigationSession.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planPass } from '../src/services/investigationSupervisor.js';
import { investigateAutomatically } from '../src/services/automaticInvestigation.js';
import { carryReadings, recentMisses } from '../src/services/investigationMemory.js';
import { actionSchema, advanceActions, interruptActions } from '../src/services/findingActions.js';
import {
  actionBusy,
  actionProgress,
  investigationKnowledge,
  initialAgents,
  reviewProviders,
  goalWorkflows,
  firstPrinciples,
  goalRoute,
  type SupervisorPass,
} from '@rodeo/protocol';
import {
  eventInventory,
  audienceResult,
  audienceWindow,
  reportEvidence,
  gaFilter,
} from '../src/services/investigationEvidence.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { registerProblemRoutes } from '../src/problemRoutes.js';
import { GitService } from '../src/git/gitService.js';
import type { RodeoDb } from '../src/db/database.js';
import type { WorkRecord, ExecutionPlan } from '@rodeo/protocol';

const design = (name: string) => ({
  name,
  hypothesis: 'The first action is hard to find',
  experience: 'Offer a first move',
  risk: 'Too much noise',
  test: 'Watch a visit',
  stopIf: 'Already easy',
  sources: ['E1'],
  steps: [{ title: 'Make a draft', deliverable: 'First move' }],
  checks: ['Loads without a login', 'After rollout users repeat'],
});
const review = {
  reads: [],
  recommendation: 'combine',
  synthesis: design('Merged'),
  rationale: 'Different strengths',
  objection: 'Small sample',
  unknown: 'Do they return?',
  nextStep: 'Watch two people',
  changed: 'Keep the first move',
};

async function fixture(t: TestContext, repo?: string, worktreePath?: string, session?: SessionRunner) {
  const sql = new DatabaseSync(':memory:');
  const app = Fastify();
  t.after(async () => {
    await app.close();
    sql.close();
  });
  const projects = ['alpha', 'beta'].map((id) => ({
    id,
    kind: 'project',
    values: { name: id, primaryRepo: repo ?? '/missing-' + id, repos: [] as string[], dataSources: [] },
  }));
  const solo = {
    id: 'implementation',
    status: 'ready',
    messages: [{ provider: 'codex', text: 'Implemented the prototype in counts.ts.' }],
  };
  const goal = {
    id: 'goal-test',
    title: 'Understand usage',
    projectId: 'alpha',
    status: 'active',
    ledger: [],
    checklist: [],
  };
  const db = {
    listGoals: () => [goal],
    getGoal: (id: string) => (id === goal.id ? goal : undefined),
    buildGoalLedgerPromptContext: () => goal.title,
    getSolo: (id: string) => (id === solo.id ? solo : undefined),
    getRun: () => ({ id: 'test-run' }),
    db: sql,
    versions: {
      agents: () => ({ ...initialAgents, provider: 'codex' }),
      read: () => new Map(projects.map((p) => ['project:' + p.id, p])),
    },
    getProject: (id: string) => projects.find((p) => p.id === id)?.values,
    listSavedChecks: () =>
      projects.map((p) => ({
        projectId: p.id,
        id: 'check-' + p.id,
        reportSources: ['ga4'],
        title: 'Usage',
        entries: [
          {
            id: p.id,
            seriesId: 'check-' + p.id,
            status: 'ok',
            rawOutput: 'private command',
            report: {
              startDate: '2026-01-01',
              endDate: '2026-01-07',
              totals: { sessions: 0 },
              daily: { '2026-01-07': { visitors: 40 }, '2026-01-06': { visitors: 26 } },
              notices: ['Partial data'],
            },
          },
        ],
      })),
  } as unknown as RodeoDb;
  const reviewQueue: object[] = [];
  const extraLeads: object[] = [];
  const discoveries: object[] = [];
  let postgres = false;
  const readLog: string[] = [];
  const calls: string[] = [];
  const planners: string[] = [];
  const verifiers: string[] = [];
  const routes: object[] = [];
  const checks: object[] = [];
  const priorities: string[] = [];
  let runs = 0,
    broken = '',
    bad = false;
  let nextCompletion: Promise<void> | undefined;
  const complete = (name: string) => async (prompt: string) => {
    calls.push(prompt);
    const gate = nextCompletion;
    nextCompletion = undefined;
    await (gate ?? delay(8));
    if (prompt.startsWith('Choose the next move for this goal')) {
      const { choices, progress } = JSON.parse(
        prompt.split('\n').find((line) => line.startsWith('{"goal":'))!
      );
      const estimates = (pick: number) => ({
        effort: 'One short check',
        alternatives: choices
          .filter((c: { pick: number }) => c.pick !== pick)
          .slice(0, 6)
          .map((c: { pick: number }) => ({
            pick: c.pick,
            impact: 'Unknown lift',
            effort: 'Several days',
            tradeoff: 'Slower feedback',
          })),
      });
      const wanted = priorities.shift();
      if (wanted) {
        const option = choices.find((c: { kind: string }) => c.kind === wanted);
        return {
          ...estimates(wanted === 'stop' ? 0 : option?.pick),
          pick: wanted === 'stop' ? 0 : (option?.pick ?? 999),
          reason: wanted === 'stop' ? 'Wait for launch data.' : 'Chosen ' + wanted,
          impact: 'Test the largest gap.',
        };
      }
      const choice =
        choices.find(
          (c: { kind: string; why: string }) => c.kind === 'suggestion' && c.why.startsWith('sketch')
        ) ?? choices[0];
      const stop = progress.some((text: string) => /Creating a goal action|Retrying action plan/.test(text));
      return {
        ...estimates(stop ? 0 : choice.pick),
        pick: stop ? 0 : choice.pick,
        reason: stop ? progress.at(-1) : 'Best available next step',
        impact: 'Small reversible test',
      };
    }
    if (prompt.startsWith('Find the highest-value'))
      return (
        discoveries.shift() ?? {
          diagnosis: {
            objective: 'measure',
            workingModel: null,
            regime: 'bottleneck',
            summary: 'Return visits cap overall active usage.',
            limitingFactor: '7-day repeat visit conversion',
            ruledOut: 'Cosmetic header tweaks',
          },
          suggestions: [
            {
              driver: 'Returning visitors',
              ceiling: '100% of repeat user sessions',
              title: 'Check return visits',
              kind: 'measure',
              source: 'S1',
              brief: 'Measure visits over the last seven days.',
              why: 'Learn if people return regularly.',
              disproof: 'Nobody returned this week.',
            },
            ...extraLeads.map((lead) => ({
              driver: 'New visitors',
              ceiling: 'Up to 40% of acquisition volume',
              ...lead,
            })),
          ],
        }
      );
    if (prompt.startsWith('Turn the finding')) {
      if (broken === 'planner') throw Object.assign(new Error('Planning interrupted'), { statusCode: 502 });
      const { sources, result, relatedFindings } = JSON.parse(
        prompt.split('\n').find((line) => line.startsWith('{"goal":'))!
      );
      const kinds =
        result.verified || prompt.includes('strongest opportunity')
          ? ['design', 'implement', 'evaluate', 'release', 'observe']
          : ['acquire', 'investigate', 'design'];
      return {
        rationale: 'Selected mechanisms sized against repeat-visit ceiling and available repositories.',
        alternatives: Array.from(
          { length: Number(/Return exactly (\d+) ranked/.exec(prompt)?.[1] ?? 3) },
          (_, i) => ({
            name: 'Path ' + i,
            impact: i === 0 ? 'outcome' : 'measurement',
            mechanism: 'Alternative ' + i,
            ceiling: 'Moves up to ' + (30 - i * 5) + '% of target gap',
            test: 'Try ' + i,
            medium:
              prompt.includes('Use only materials.') || (!prompt.includes('Use only software.') && i > 0)
                ? 'materials'
                : 'software',
          })
        ),
        supporting: [...Object.keys(relatedFindings ?? {}).slice(0, 2), 'invalid'],
        actions: kinds.map((kind, i) => ({
          read: null,
          kind,
          id: kind,
          title: kind,
          instruction: 'Test ' + kind,
          criterion: 'Confirm ' + kind,
          dependsOn: i ? [kinds[i - 1]] : [],
          evidence: [sources[0].id],
        })),
      };
    }
    if (prompt.startsWith('Choose the next step')) {
      planners.push(name);
      const request = prompt.split('\n').find((line) => line.startsWith('{"requestedStep":'));
      const requested = request && !bad ? JSON.parse(request).requestedStep : undefined;
      return {
        strategy: {
          criteria: 'Count visits',
          alternatives: [{ statement: 'Visits are measured', test: 'Check sessions' }],
        },
        kind: 'measure',
        question: 'How many sessions?',
        reason: 'Need a baseline',
        action: 'refresh',
        argument: 'S1',
        claim: 'Twelve sessions',
        stopIf: 'No coverage',
        branches: 0,
        ...requested,
        ...routes.shift(),
      };
    }
    if (prompt.startsWith('Verify a claim')) {
      verifiers.push(name);
      const response = checks.shift() as { advances?: boolean } | undefined;
      const citations = (response as { citations?: string[] })?.citations ?? [bad ? 'S1' : 'R1'];
      return {
        reconciliation: { status: 'aligned', detail: 'Counts agree', sources: citations },
        verdict: 'supported',
        conclusion: 'Twelve sessions',
        limit: 'Seven days',
        next: 'Observe visits',
        assessment: {
          answer: 'Twelve sessions',
          gap: 'Seven days',
          next: 'Observe visits',
          impact: response?.advances === false ? 'unchanged' : 'supports',
          needs: 'analytics',
        },
        answersProblem: !prompt.includes('partial only'),
        citations: [bad ? 'S1' : 'R1'],
        ...response,
      };
    }
    if (prompt.startsWith('Independently critique this result')) {
      const { criteria } = JSON.parse(prompt.split('\n').at(-1)!);
      return {
        summary: 'Prototype verified',
        checks: criteria.map(() => ({
          status: 'pass',
          evidence: 'Checked the implementation diff and command result',
        })),
        nextStep: '',
      };
    }
    if (prompt.startsWith('Assess evidence'))
      return {
        text: 'Session count changed',
        rationale: 'Compare equal windows',
        uncertainty: 'Unknown cohort',
      };
    if (broken === 'quota' && name !== 'two' && prompt.startsWith('Independently challenge'))
      throw Object.assign(new Error('Quota exhausted'), { statusCode: 429 });
    if (broken === name) throw Error('untrusted detail');
    if (prompt.includes('Propose and compare small reversible changes')) {
      if (prompt.startsWith('Independently challenge'))
        return { ...review, recommendation: 'A', synthesis: null, ...reviewQueue.shift() };
      return {
        ...design(name),
        checks: [...design(name).checks, 'git diff --check'],
        sources: ['S1'],
        alternative: 'Path 0',
        draft:
          prompt.includes('"medium":"materials"') && !prompt.includes('"medium":"software"')
            ? 'An example community announcement.'
            : null,
      };
    }
    if (prompt.startsWith('Independently challenge') && prompt.includes('"C":{'))
      return { ...review, recommendation: 'C' };
    if (prompt.startsWith('Independently challenge'))
      return prompt.includes('"B":{')
        ? { ...review, ...reviewQueue.shift() }
        : { ...review, recommendation: 'investigate', synthesis: null };
    return bad ? { ...design(name), sources: ['E999'] } : design(name);
  };
  const git = new GitService();
  if (worktreePath && repo)
    git.provisionWorktree = () => {
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'prototype', worktreePath, 'HEAD'], { cwd: repo });
      return { worktreePath, repoPath: repo, branchName: 'prototype', baseBranch: 'main', isolated: true };
    };
  let sessions = 12;
  const store = registerProblemRoutes(
    app,
    db,
    git,
    {
      dispatchSolo: async (params) => {
        runs++;
        if (params.isolatedPrototype) {
          assert.equal(params.autonomyMode, 'autonomous');
          assert.equal(params.provider, 'codex');
          assert.equal(params.preparedWorktree?.isolated, true);
        }
        if (worktreePath) {
          assert.equal(params.preparedWorktree?.worktreePath, worktreePath);
          const line = broken === 'whitespace' ? 'export const visits = 12;   ' : 'export const visits = 12;';
          writeFileSync(join(worktreePath, 'counts.ts'), line + '\n');
          return solo as import('@rodeo/protocol').SoloSession;
        }
        throw Error('unexpected dispatch');
      },
    },
    () => {},
    {
      session,
      reports: {
        discover: async () => ({
          analytics: false,
          browser: projects[0].values.dataSources.includes('Search Console (alpha.example)'),
          search: true,
          attribution: true,
          accounts: true,
          postgres,
        }),
        read: async (_config, action, argument) => {
          readLog.push(action + ' ' + argument);
          if (action === 'postgres' && broken === 'postgres')
            throw Object.assign(new Error('PostgreSQL read unavailable.'), { statusCode: 422 });
          return {
            id: 'R1',
            kind: 'report',
            label: action,
            text: argument ? 'Collected for ' + argument : 'Accounts 12',
          };
        },
      },
      claude: complete('one'),
      codex: complete('two'),
      agy: complete('three'),
      refreshReport: async (series) => ({
        id: sessions === 12 ? 'new' : 'reading-' + sessions,
        seriesId: series.id,
        summary: 'report',
        status: 'ok',
        createdAt: new Date().toISOString(),
        report: {
          startDate: '2026-01-08',
          endDate: '2026-01-14',
          totals: { sessions },
          daily: {},
          notices: [],
        },
      }),
    }
  );
  const create = async (projectId = 'alpha') =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/investigations',
        payload: { projectId, prompt: 'Improve visits' },
      })
    ).json() as WorkRecord;
  const get = async (id: string) => (await app.inject('/api/investigations/' + id)).json() as WorkRecord;
  const send = async (i: WorkRecord, a: object, code = 200) => {
    const res = await app.inject({
      url: '/api/investigations/' + i.id,
      method: 'POST',
      payload: { revision: i.revision, ...a },
    });
    assert.equal(res.statusCode, code, res.body);
    return res.json() as WorkRecord;
  };
  async function done(i: WorkRecord) {
    for (let n = 0; n < 100; n++) {
      const item = await get(i.id);
      if (
        !actionBusy(item.actionPlans?.at(-1)) &&
        item.passes?.at(-1)?.status !== 'running' &&
        item.rounds.at(-1)?.status !== 'running' &&
        item.clueRuns?.at(-1)?.status !== 'running'
      )
        return item;
      await delay(10);
    }
    throw Error('timed out');
  }
  return {
    projects,
    goal,
    holdNextCompletion() {
      let resume!: () => void;
      nextCompletion = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return async () => {
        resume();
        // Drain the provider and loop continuations before polling the next revision.
        await new Promise<void>((resolve) => setImmediate(resolve));
      };
    },
    setSessions: (count: number) => {
      sessions = count;
    },
    app,
    store,
    sql,
    create,
    get,
    send,
    done,
    calls,
    planners,
    reviewQueue,
    extraLeads,
    priorities,
    discoveries,
    readLog,
    enablePostgres: () => {
      postgres = true;
    },
    verifiers,
    routes,
    checks,
    runs: () => runs,
    break: (name: string) => {
      broken = name;
    },
    bad: () => {
      bad = true;
    },
  };
}
const add = { action: 'add', kind: 'observation', text: 'The visitor paused', source: 'Interview 1' };
const start = { action: 'investigate', team: 'pair', focus: 'Look for alternatives' };
const decide = { action: 'decide', choice: 'combine', reason: 'Keep both insights' };
test('Project-scoped observations, independent design, review, decision and atomic handoff', async (t) => {
  const f = await fixture(t);
  const empty = await f.create();
  await f.send(empty, { action: 'report', entryId: 'beta' }, 404);
  const i = await f.send(empty, { action: 'report', entryId: 'alpha' });
  await f.send(empty, add, 409);
  assert.match(i.findings[0].text, /sessions 0.*\nPartial data/);
  await f.send(i, { action: 'report', entryId: 'alpha' }, 409);
  const draft = await f.send(i, { ...add, kind: 'constraint' });
  const active = await f.send(draft, start);
  assert.equal(active.rounds[0].status, 'running');
  await f.send(active, start, 409);
  const ready = await f.done(active);
  assert.equal(ready.rounds[0].status, 'ready');
  assert.equal(ready.rounds[0].proposals.length, 2);
  assert.equal(f.calls.length, 3);
  assert.ok(
    f.calls.every(
      (c) => c.includes('The visitor paused') && c.includes('sessions 0') && !c.includes('private command')
    )
  );
  assert.ok(f.calls.slice(0, 2).every((c) => !c.includes('Offer a first move')));
  assert.doesNotMatch(f.calls[2], /"author":/);
  assert.equal(f.store.list()[0].investigation, 'Review');
  await f.send(ready, { action: 'handoff' }, 409);
  const decided = await f.send(ready, decide);
  await f.send(decided, decide, 409);
  const linked = await f.send(decided, { action: 'handoff' });
  await f.send(linked, { action: 'handoff' }, 409);
  const id = linked.rounds[0].decision?.planId;
  const plan = (await f.app.inject('/api/problems/' + id)).json() as ExecutionPlan;
  assert.equal(plan.title, 'Merged');
  // Standalone work has no downstream observation action to take over this check.
  assert.ok(plan.plan.criteria.includes('After rollout users repeat'));
  assert.match(plan.prompt, /The visitor paused/);
  assert.equal(plan.origin?.id, empty.id);
  assert.equal(f.runs(), 0);
  const updated = await f.send(linked, { action: 'retire', id: 'E1' });
  await f.send(updated, decide, 409);
  assert.equal(f.store.list()[0].investigation, 'New evidence');
  const old = await f.app.inject({
    url: '/api/problems/' + id,
    method: 'POST',
    payload: { action: 'start', provider: 'codex', approach: 0, direction: '', revision: 1 },
  });
  assert.equal(old.statusCode, 409);
  assert.match(old.body, /investigation moved on/);
  assert.equal(f.runs(), 0);
});
test('History is retained across rounds and project decisions never cross projects', async (t) => {
  const f = await fixture(t);
  const i = await f.send(await f.create(), add);
  const first = await f.send(await f.done(await f.send(i, start)), { ...decide, choice: 'reject' });
  await f.send(first, { action: 'handoff' }, 409);
  const sibling = await f.done(await f.send(await f.send(await f.create(), add), start));
  assert.match(sibling.rounds[0].memory.join(' '), /Keep both insights/);
  const other = await f.done(await f.send(await f.send(await f.create('beta'), add), start));
  assert.deepEqual(other.rounds[0].memory, []);
  const next = await f.done(await f.send(first, { ...start, team: 'codex' }));
  assert.equal(next.rounds.length, 2);
  assert.equal(next.rounds[0].decision?.choice, 'reject');
  assert.match(next.rounds[1].memory.join(' '), /Owner reject/);
  await f.send(next, { ...decide, choice: 'B' }, 400);
  await f.send(next, { ...decide, choice: 'combine' }, 400);
  assert.equal(next.rounds[1].review?.recommendation, 'investigate');
});
test('Partial results survive provider failure, invalid citations and interrupted rounds', async (t) => {
  const f = await fixture(t);
  f.break('one');
  const item = await f.done(await f.send(await f.send(await f.create(), add), start));
  assert.equal(item.rounds[0].review?.reviewer, 'codex');
  assert.equal(item.rounds[0].proposals.length, 1);
  assert.doesNotMatch(JSON.stringify(item), /untrusted detail/);
  f.bad();
  const stopped = await f.done(await f.send(item, start));
  assert.equal(stopped.rounds[1].status, 'failed');
  assert.equal(stopped.rounds[1].proposals.length, 0);
  assert.equal(stopped.rounds[0].status, 'ready');
  await f.send(stopped, decide, 409);
  f.sql
    .prepare("UPDATE investigations SET body=json_set(body,'$.rounds[1].status','running') WHERE id=?")
    .run(item.id);
  const interrupted = await f.get(item.id);
  assert.equal(interrupted.rounds[1].status, 'failed');
  assert.match(interrupted.rounds[1].activity.at(-1)!.title, /restart/);
});

test('In-flight inputs are queued, stage directions are scoped and reruns preserve their source', async (t) => {
  const f = await fixture(t);
  const first = await f.send(await f.send(await f.create(), add), start);
  const directed = await f.send(first, {
    action: 'direction',
    target: 'codex',
    text: 'Explore offline only',
  });
  const ready = await f.done(directed);
  assert.equal(ready.rounds[0].status, 'ready');
  assert.deepEqual(ready.rounds[0].directions, []);
  assert.ok(f.calls.every((p) => !p.includes('Explore offline only')));
  await f.send(ready, decide, 409);
  const rerun = (step: string, round = 1) => ({ ...start, rerun: { round, step } });
  await f.send(ready, rerun('review'), 409);
  await f.send(ready, rerun('claude'), 409);
  await f.send(ready, rerun('codex', 33), 404);
  const second = await f.done(await f.send(ready, rerun('codex')));
  assert.deepEqual(second.rounds[0], ready.rounds[0]);
  assert.equal(f.calls.length, 5);
  assert.match(f.calls[3], /Explore offline only/);
  assert.doesNotMatch(f.calls[4], /Explore offline only/);
  assert.equal(second.rounds[1].proposals.find((p) => p.author === 'claude')?.reusedFrom, 1);
  const extra = await f.send(second, { ...add, text: 'Another perspective' });
  const reviewNote = await f.send(extra, {
    action: 'direction',
    target: 'review',
    text: 'Check accessibility',
  });
  const third = await f.done(await f.send(reviewNote, rerun('review', 2)));
  assert.equal(f.calls.length, 6);
  assert.match(f.calls[5], /Check accessibility/);
  assert.match(f.calls[5], /Another perspective/);
  assert.deepEqual(
    third.rounds[2].proposals.map((p) => p.strategy),
    second.rounds[1].proposals.map((p) => p.strategy)
  );
  assert.deepEqual(third.rounds[2].evidence, ['E1', 'E3']);
  assert.deepEqual(third.rounds.slice(0, 2), second.rounds);
  const retired = await f.send(third, { action: 'retire', id: 'E1' });
  await f.send(retired, rerun('review', 3), 409);
  assert.deepEqual(retired.rounds[0], ready.rounds[0]);
});
test('A failed rerun cannot promote the unchanged branch into a new recommendation', async (t) => {
  const f = await fixture(t);
  const ready = await f.done(await f.send(await f.send(await f.create(), add), start));
  f.break('one');
  const retry = await f.done(await f.send(ready, { ...start, rerun: { round: 1, step: 'claude' } }));
  assert.deepEqual(retry.rounds[0], ready.rounds[0]);
  assert.equal(retry.rounds[1].status, 'failed');
  assert.equal(retry.rounds[1].review, undefined);
  assert.equal(retry.rounds[1].proposals[0].author, 'codex');
  assert.match(retry.rounds[1].activity.at(-1)!.title, /No new proposal/);
  const failure = retry.rounds[1].activity.find((e) => e.key === 'proposal-failure/claude');
  assert.equal(failure?.provider, 'claude');
  assert.match(failure!.detail!, /without reporting a reason/);
  assert.doesNotMatch(JSON.stringify(retry), /untrusted detail/);
});
test('Three independent proposals, selectable reviewer, C handoff and review-only replay', async (t) => {
  const f = await fixture(t);
  const item = await f.send(await f.send(await f.create(), add), {
    action: 'direction',
    target: 'agy',
    text: 'Explore language pairs',
  });
  for (const team of [[], ['agy', 'agy'], ['unknown']]) await f.send(item, { ...start, team }, 400);
  const ready = await f.done(
    await f.send(item, { ...start, team: ['claude', 'codex', 'agy'], reviewer: 'agy' })
  );
  const run = ready.rounds[0];
  assert.equal(run.proposals.length, 3);
  assert.equal(run.review?.reviewer, 'agy');
  assert.equal(run.review?.recommendation, 'C');
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls.filter((p) => p.includes('Explore language pairs')).length, 1);
  assert.doesNotMatch(f.calls[3], /"author":/);
  const decided = await f.send(ready, { ...decide, choice: 'C' });
  const plan = await f.send(decided, { action: 'handoff' });
  const planId = plan.rounds[0].decision!.planId;
  assert.equal((await f.app.inject('/api/problems/' + planId)).json().title, run.proposals[2].strategy.name);
  const rerun = await f.done(
    await f.send(plan, { ...start, rerun: { round: 1, step: 'review' }, reviewer: 'codex' })
  );
  assert.equal(f.calls.length, 5);
  assert.equal(rerun.rounds[1].review?.reviewer, 'codex');
  assert.deepEqual(
    rerun.rounds[1].proposals.map((p) => p.author),
    run.proposals.map((p) => p.author)
  );
  assert.deepEqual(rerun.rounds[0], plan.rounds[0]);
  const branch = await f.done(
    await f.send(rerun, { ...start, rerun: { round: 1, step: 'agy' }, reviewer: 'claude' })
  );
  assert.equal(f.calls.length, 7);
  assert.equal(branch.rounds[2].proposals.filter((p) => p.reusedFrom === 1).length, 2);
  assert.equal(branch.rounds[2].proposals.find((p) => !p.reusedFrom)?.author, 'agy');
});
test('Antigravity can propose alone or review without proposing', async (t) => {
  const f = await fixture(t);
  const item = await f.send(await f.create(), add);
  const solo = await f.done(await f.send(item, { ...start, team: ['agy'], reviewer: 'codex' }));
  assert.equal(solo.rounds[0].proposals[0].author, 'agy');
  assert.equal(solo.rounds[0].review?.reviewer, 'codex');
  await f.send(solo, { ...decide, choice: 'C' }, 400);
  const reviewOnly = await f.done(
    await f.send(solo, { ...start, team: ['claude', 'codex'], reviewer: 'agy' })
  );
  assert.equal(reviewOnly.rounds[1].review?.reviewer, 'agy');
  assert.equal(reviewOnly.rounds[1].proposals.length, 2);
  assert.equal(f.calls.length, 5);
});

test('standalone assessment uses dated project totals, preserves notes and requires acceptance', async (t) => {
  const f = await fixture(t);
  const initial = await f.send(await f.create(), add);
  const assess = {
    action: 'runClue',
    mode: 'evaluate',
    findingId: 'E1',
    provider: 'agy',
    focus: 'Revisit interviews',
    seriesId: 'check-alpha',
  };
  await f.send(initial, { ...assess, seriesId: 'check-beta' }, 404);
  const ready = await f.done(await f.send(initial, assess));
  const job = ready.clueRuns![0];
  assert.equal(job.status, 'ready');
  assert.equal(job.report?.text, 'sessions 12');
  assert.equal(ready.basis, initial.basis);
  assert.deepEqual(ready.findings, initial.findings);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0], /The visitor paused/);
  assert.match(f.calls[0], /sessions 12/);
  assert.doesNotMatch(f.calls[0], /private command/);
  const accept = { action: 'useClue', runId: job.id, replace: false };
  await f.send(ready, { ...accept, replace: true }, 409);
  const next = await f.send(ready, accept);
  assert.equal(next.findings[1].kind, 'analysis');
  assert.match(next.findings[1].text, /Unknown cohort/);
  assert.deepEqual(next.findings[0], initial.findings[0]);
  assert.equal(next.rounds.length, 0);
  await f.send(next, accept, 409);
  const again = await f.done(await f.send(next, { ...assess, mode: 'generate', findingId: 'E2' }));
  const revised = await f.send(again, { ...accept, runId: again.clueRuns![1].id, replace: true });
  assert.ok(revised.findings[1].retiredAt);
  assert.equal(revised.findings[2].replaces, 'E2');
  assert.equal(revised.clueRuns!.length, 2);
});

test('refreshing a linked report is agent-free and preserves historical snapshots', async (t) => {
  const f = await fixture(t);
  const initial = await f.send(await f.create(), { action: 'report', entryId: 'alpha' });
  const prior = await f.done(await f.send(initial, start));
  const count = f.calls.length;
  const ready = await f.done(
    await f.send(prior, { action: 'runClue', mode: 'refresh', findingId: 'E1', focus: '' })
  );
  const job = ready.clueRuns![0];
  assert.equal(job.status, 'ready');
  assert.equal(f.calls.length, count);
  assert.equal(ready.basis, prior.basis);
  const next = await f.send(ready, { action: 'useClue', runId: job.id, replace: true });
  assert.deepEqual(next.rounds, prior.rounds);
  assert.ok(next.findings[0].retiredAt);
  assert.match(next.findings[0].text, /sessions 0\nPartial data/);
  assert.equal(next.findings[1].text, 'sessions 12');
  assert.equal(next.findings[1].entryId, 'new');
  assert.equal(next.findings[1].seriesId, 'check-alpha');
  await f.send(next, decide, 409);
});

test('an independent clue draft is invalidated by a newer input', async (t) => {
  const f = await fixture(t);
  const ready = await f.done(
    await f.send(await f.create(), {
      action: 'runClue',
      mode: 'generate',
      provider: 'codex',
      focus: 'First visit',
    })
  );
  assert.equal(ready.clueRuns![0].status, 'ready');
  const revised = await f.send(ready, add);
  await f.send(revised, { action: 'useClue', runId: ready.clueRuns![0].id, replace: false }, 409);
});

test('a proposal can run alone followed by a separate review without regenerating', async (t) => {
  const f = await fixture(t);
  const initial = await f.send(await f.create(), add);
  const drafted = await f.done(await f.send(initial, { ...start, team: ['agy'], proposalsOnly: true }));
  assert.equal(f.calls.length, 1);
  assert.equal(drafted.rounds[0].status, 'ready');
  assert.equal(drafted.rounds[0].review, undefined);
  await f.send(drafted, decide, 409);
  const reviewed = await f.done(
    await f.send(drafted, { ...start, rerun: { round: 1, step: 'review' }, reviewer: 'codex' })
  );
  assert.equal(f.calls.length, 2);
  assert.equal(reviewed.rounds[1].review?.reviewer, 'codex');
  assert.deepEqual(reviewed.rounds[0], drafted.rounds[0]);
  assert.deepEqual(reviewed.rounds[1].proposals, [{ ...drafted.rounds[0].proposals[0], reusedFrom: 1 }]);
});

test('Trash protects active steps, keeps linked plans readable and restores the original investigation history', async (t) => {
  const f = await fixture(t);
  const working = await f.send(await f.send(await f.create(), add), start);
  const url = '/api/investigations/' + working.id;
  const remove = (revision: number) => f.app.inject({ method: 'DELETE', url: url + '?revision=' + revision });
  assert.equal((await remove(working.revision)).statusCode, 409);
  const decided = await f.send(await f.done(working), decide);
  const linked = await f.send(decided, { action: 'handoff' });
  const planUrl = '/api/problems/' + linked.rounds[0].decision?.planId;
  const plan = async () => (await f.app.inject(planUrl)).json() as ExecutionPlan;
  assert.equal((await remove(decided.revision)).statusCode, 409);
  assert.equal((await remove(linked.revision)).statusCode, 200);
  assert.equal((await f.app.inject(url)).statusCode, 404);
  assert.equal(f.store.list().length, 1);
  assert.equal((await plan()).originSuperseded, true);
  const deleted = f.store.trash()[0];
  assert.equal(deleted.collection, 'investigations');
  assert.equal(deleted.id, working.id);
  assert.equal(
    (await f.app.inject({ method: 'POST', url: url + '/restore?revision=' + deleted.revision })).statusCode,
    200
  );
  assert.deepEqual(await f.get(working.id), { ...linked, revision: linked.revision + 2 });
  assert.equal((await plan()).originSuperseded, false);
  assert.deepEqual(f.store.trash(), []);
});

const ask = { action: 'supervise', focus: 'Check the definition' };
test('Supervisor uses the default, scopes report reads, and separates evidence, verification, answer and impact', async (t) => {
  const f = await fixture(t);
  const job = await f.done(await f.send(await f.create(), ask));
  const p = job.passes![0],
    passId = p.id;
  assert.equal(p.provider, 'codex');
  assert.equal(p.route?.action, 'refresh');
  assert.equal(p.sources.length, 1);
  assert.equal(p.sources[0].seriesId, 'check-alpha');
  assert.doesNotMatch(f.calls[0], /check-beta|private command/);
  assert.equal(p.observation, undefined);
  assert.equal(f.store.list()[0].investigation, 'Next step');
  const verify = { action: 'verify', passId, provider: 'claude' };
  const record = { action: 'recordEvidence', passId, resolved: true, note: 'Baseline confirmed' };
  await f.send(job, verify, 409);
  const read = await f.done(await f.send(job, { action: 'collect', passId, seriesId: 'check-beta' }));
  assert.equal(read.passes![0].observation?.seriesId, 'check-alpha');
  assert.match(read.passes![0].observation!.text, /sessions 12/);
  await f.send(read, { action: 'collect', passId }, 409);
  await f.send(read, record, 409);
  await f.send(read, { ...verify, provider: 'codex' }, 409);
  const verified = await f.done(await f.send(read, verify));
  assert.equal(verified.passes![0].verification?.verdict, 'supported');
  assert.doesNotMatch(f.calls.at(-1)!, /Need a baseline|codex/i);
  const answered = await f.send(verified, record);
  assert.equal(f.store.list()[0].investigation, 'Answered');
  assert.ok(f.store.list()[0].acceptedAt);
  assert.ok(!f.store.list()[0].effect);
  assert.equal(answered.basis, 1);
  await f.send(answered, record, 409);
  const another = await f.done(await f.send(await f.create(), ask));
  assert.match(another.passes![0].memory.join(' '), /Baseline confirmed/);
  const changed = await f.send(answered, add);
  assert.equal(f.store.list().find((p) => p.id === changed.id)?.acceptedAt, undefined);
  const rerun = await f.done(await f.send(changed, ask));
  assert.equal(rerun.passes!.length, 2);
  assert.match(rerun.passes![1].sources.find((s) => s.id === 'R-E1')!.text, /sessions 12/);
  assert.deepEqual(rerun.passes![0], answered.passes![0]);
  await f.send(rerun, { action: 'collect', passId }, 409);
  assert.equal(f.runs(), 0);
});

test('Changed inputs, incomplete answers and invalid citations cannot close a problem', async (t) => {
  const f = await fixture(t);
  const old = await f.done(await f.send(await f.create(), ask));
  const changed = await f.send(old, { ...add, text: 'partial only' });
  await f.send(changed, { action: 'collect', passId: old.passes![0].id }, 409);
  const fresh = await f.done(await f.send(changed, ask));
  const passId = fresh.passes!.at(-1)!.id;
  const read = await f.done(await f.send(fresh, { action: 'collect', passId }));
  const verify = { action: 'verify', passId, provider: 'claude' };
  const partial = await f.done(await f.send(read, verify));
  const record = { action: 'recordEvidence', passId, resolved: true, note: 'Only part of it' };
  await f.send(partial, record, 409);
  const clue = await f.send(partial, { ...record, resolved: false });
  assert.equal(clue.findings.at(-1)?.kind, 'analysis');
  const next = await f.done(await f.send(clue, ask));
  const id = next.passes!.at(-1)!.id;
  const read2 = await f.done(await f.send(next, { action: 'collect', passId: id }));
  f.bad();
  const bad = await f.done(await f.send(read2, { ...verify, passId: id }));
  assert.equal(bad.passes!.at(-1)?.status, 'failed');
  assert.equal(bad.passes!.at(-1)?.verification, undefined);
  await f.send(bad, { ...record, passId: id }, 409);
});

test('GA4 reports use completed property dates and distinguish active from total users', () => {
  const metadata = { time_zone: 'America/Los_Angeles' };
  const at = new Date('2026-12-13T04:12:00Z');
  assert.match(audienceWindow([{ metadata }], at), /2026-11-28 through 2026-12-11 \(America\/Los_Angeles\)/);
  assert.match(
    audienceWindow({ metadata: { timeZone: 'Asia/Singapore' } }, at),
    /2026-11-29 through 2026-12-12/
  );
  assert.match(audienceWindow({}, at), /exact dates unknown/);
  const row = { dimensionValues: [{ value: '20261208' }], metricValues: [{ value: '1' }, { value: '0' }] };
  const result = audienceResult({ metadata, rows: [row] }, '/traveler');
  assert.match(result.text, /2026-12-08 · 1 total, 0 active/);
  assert.doesNotMatch(result.text, /2026-12-09 · 0/);
});

test('Snapshot definitions and GA4 daily counts keep missing days distinct from zero', () => {
  const row = { dimension_values: [{ value: '20261210' }], metric_values: [{ value: '0' }] };
  assert.match(audienceResult({ rows: [row] }, '/traveler/play').text, /2026-12-10 · 0/);
  assert.throws(() => audienceResult({ rows: [row, row] }, 'game_loaded'));
  assert.throws(() => audienceResult({ rows: [row], row_count: 2 }, 'game_loaded'));
  assert.throws(() => audienceResult({ rows: [] }, 'game_loaded'));
  assert.equal(gaFilter.safeParse('/traveler/play?email=person').success, false);
  assert.equal(gaFilter.safeParse('traveler_game_loaded').success, true);
  const text = reportEvidence({
    id: 'usage',
    seriesId: 'example',
    status: 'ok',
    createdAt: '2026-12-12',
    summary: '',
    report: {
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      daily: {},
      totals: { accounts: 827 },
      notices: [],
    },
  });
  assert.match(text, /accounts 827 · Supabase account total/);
  assert.match(text, /2026-12-07 · collected 2026-12-12/);
});

test('Adaptive planning exposes only available project options, honors selected targets and keeps collection separate', async (t) => {
  const f = await fixture(t);
  const item = await f.create();
  const options = (await f.app.inject('/api/investigations/' + item.id + '/planning')).json();
  assert.deepEqual(options.reports, [{ value: 'check-alpha', label: 'Usage' }]);
  assert.equal(options.evidence, true);
  assert.deepEqual(options.agents, ['claude', 'codex', 'agy']);
  assert.equal(f.calls.length, 0);
  await f.send(item, { ...ask, preference: { action: 'refresh', seriesId: 'check-beta' } }, 409);
  await f.send(item, { ...ask, preference: { action: 'inspect', argument: 'ls; pwd' } }, 400);
  await f.send(item, { ...ask, preference: { action: 'analytics', argument: 'event?key=foo' } }, 400);
  await f.send(item, { ...ask, preference: { action: 'explore', branches: 4 } }, 400);
  assert.equal(f.calls.length, 0);
  const chosen = await f.done(
    await f.send(item, { ...ask, preference: { action: 'inspect', argument: 'traveler_game_loaded' } })
  );
  assert.equal(chosen.passes![0].route?.action, 'inspect');
  assert.equal(chosen.passes![0].route?.argument, 'traveler_game_loaded');
  assert.equal(chosen.passes![0].observation, undefined);
  const compared = await f.done(
    await f.send(chosen, { ...ask, preference: { action: 'explore', branches: 2 } })
  );
  assert.equal(compared.passes![1].route?.branches, 2);
  assert.equal(compared.passes![1].route?.action, 'explore');
  assert.deepEqual(compared.rounds, []);
  const refreshed = await f.done(
    await f.send(compared, { ...ask, preference: { action: 'refresh', seriesId: 'check-alpha' } })
  );
  assert.equal(refreshed.passes![2].route?.argument, 'S1');
  assert.equal(refreshed.passes![2].observation, undefined);
  f.bad();
  const invalid = await f.done(await f.send(refreshed, { ...ask, preference: { action: 'inspect' } }));
  assert.equal(invalid.passes![3].status, 'failed');
  assert.equal(invalid.passes![3].route, undefined);
  assert.equal(f.runs(), 0);
});

const solve = { action: 'solve', focus: '' };
test('Automatic investigation changes course after a failed read and checks the whole answer with prior readings', async (t) => {
  const f = await fixture(t);
  f.routes.push(
    { action: 'inspect', argument: 'missing_repo' },
    { action: 'refresh' },
    { action: 'answer', argument: '', claim: 'Twelve visits over seven days' }
  );
  f.checks.push({ answersProblem: false, next: 'Check the full window' }, { citations: ['T2'] });
  const first = await f.send(await f.create(), solve);
  assert.equal(f.store.list()[0].investigation, 'Supervising');
  const item = await f.done(first);
  const [failed, partial, last] = item.passes!;
  assert.deepEqual(f.planners, ['two', 'two', 'two']);
  assert.deepEqual(f.verifiers, ['one', 'one']);
  assert.equal(failed.status, 'failed');
  assert.ok(partial.memory.some((m) => m.includes('missing_repo') && m.includes('failed')));
  assert.equal(partial.observation?.seriesId, 'check-alpha');
  assert.equal(partial.verification?.answersProblem, false);
  assert.equal(last.loop?.step, 3);
  assert.equal(last.loop?.id, failed.loop?.id);
  assert.equal(last.loop?.outcome, 'answer');
  assert.ok(last.memory.join(' ').includes('Check the full window'));
  assert.match(last.sources.find((s) => s.id === 'T2')!.text, /sessions 12/);
  assert.equal(last.verification?.provider, 'claude');
  assert.equal(item.findings.length, 0);
  assert.equal(f.runs(), 0);
  assert.equal(f.store.list()[0].acceptedAt, undefined);
  assert.equal(f.store.list()[0].investigation, 'Answer ready');
  const accepted = await f.send(item, {
    action: 'recordEvidence',
    passId: last.id,
    resolved: true,
    note: 'Confirmed',
  });
  assert.equal(accepted.findings.length, 1);
  assert.equal(f.store.list()[0].investigation, 'Answered');
});

test('Automatic design comparison produces a reviewed recommendation and leaves decisions and implementation to the owner', async (t) => {
  const f = await fixture(t);
  const item = await f.send(await f.create(), add);
  f.routes.push({ kind: 'sketch', action: 'explore', branches: 2, argument: '' });
  const result = await f.done(await f.send(item, solve));
  assert.equal(result.passes?.[0].loop?.outcome, 'review');
  assert.equal(result.rounds.length, 1);
  const round = result.rounds[0];
  assert.deepEqual(round.team, ['codex', 'claude']);
  assert.equal(round.review?.reviewer, 'agy');
  assert.equal(round.review?.recommendation, 'combine');
  assert.equal(round.decision, undefined);
  assert.equal(f.runs(), 0);
});

test('Automatic measurement treats proposal reviews as leads, then checks a real reading', async (t) => {
  const f = await fixture(t);
  f.routes.push({ action: 'explore', branches: 2, argument: '' });
  const result = await f.done(await f.send(await f.send(await f.create(), add), solve));
  assert.equal(result.passes?.[0].loop?.comparison, 1);
  assert.ok(result.passes?.[1].memory.some((m) => m.includes(review.nextStep)));
  assert.equal(result.passes?.[1].loop?.outcome, 'answer');
  assert.equal(result.passes?.[1].round, 1);
  assert.equal(f.runs(), 0);
});

test('Automatic mode stops on duplicate work, owner-only questions, changed clues and explicit stop', async (t) => {
  const f = await fixture(t);
  const item = await f.send(await f.create(), { ...add, text: 'partial only' });
  const repeated = await f.done(await f.send(item, solve));
  assert.equal(repeated.passes!.length, 4);
  assert.equal(repeated.passes!.filter((p) => p.observation).length, 1);
  assert.equal(repeated.passes!.at(-1)?.loop?.outcome, 'blocked');
  f.routes.push({ action: 'ask', argument: 'Should this include guests?' });
  const input = await f.done(await f.send(repeated, solve));
  assert.equal(input.passes!.at(-1)?.loop?.outcome, 'input');
  assert.equal(f.store.list()[0].investigation, 'Input needed');
  assert.deepEqual(input.passes!.slice(0, repeated.passes!.length), repeated.passes);
  // Interleave the edit and stop with a pending provider request deterministically.
  const finishFirst = f.holdNextCompletion();
  const first = await f.send(input, solve);
  const edited = await f.send(first, add);
  await finishFirst();
  const changed = await f.done(edited);
  assert.equal(changed.passes!.at(-1)?.loop?.outcome, 'changed');
  assert.equal(changed.passes!.at(-1)?.observation, undefined);
  const finishActive = f.holdNextCompletion();
  const active = await f.send(changed, solve);
  const stop = { action: 'stopSolve', loopId: active.passes!.at(-1)!.loop!.id };
  await f.send(active, { ...stop, loopId: 'older' }, 409);
  const stopping = await f.send(changed, stop);
  await finishActive();
  const stopped = await f.done(stopping);
  assert.equal(stopped.passes!.at(-1)?.loop?.outcome, 'stopped');
  assert.equal(stopped.passes!.at(-1)?.observation, undefined);
  await f.send(stopped, stop, 409);
  assert.equal(f.runs(), 0);
});

test('Different failed lookups exhaust alternative planners without waiting for a step count', async (t) => {
  const f = await fixture(t);
  for (let n = 0; n < 7; n++) f.routes.push({ action: 'inspect', argument: 'term' + n });
  const item = await f.done(await f.send(await f.create(), solve));
  assert.deepEqual(f.planners, ['two', 'two', 'one', 'three']);
  assert.equal(item.passes!.at(-1)?.loop?.outcome, 'blocked');
  assert.match(item.passes!.at(-1)!.loop!.reason!, /No available planner/);
});

test('A paraphrased partial answer is skipped and a different planner finds fresh evidence', async (t) => {
  const f = await fixture(t);
  f.routes.push(
    { action: 'answer', argument: '', claim: 'Guest visits are a partial baseline' },
    { action: 'answer', argument: '', claim: 'The audience baseline includes anonymous visits' },
    { action: 'refresh' }
  );
  f.checks.push({ citations: ['S1'], answersProblem: false, limit: 'Visits do not establish gameplay' });
  const result = await f.done(await f.send(await f.create(), solve));
  const [, skip, last] = result.passes!;
  assert.equal(skip.activity.at(-1)?.kind, 'warning');
  assert.equal(skip.verification, undefined);
  assert.match(last.loop!.pivot!, /Switching to Claude/);
  assert.match(f.calls.at(-2)!, /Visits do not establish gameplay/);
  assert.deepEqual(f.planners, ['two', 'two', 'one']);
  assert.deepEqual(f.verifiers, ['one', 'two']);
  assert.equal(last.loop?.outcome, 'answer');
});

function tracked(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'rodeo-progress-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(
    join(cwd, 'counts.ts'),
    Array.from({ length: 10 }, (_, i) => 'const reading' + i + ' = ' + i + ' // sample' + i).join('\n')
  );
  execFileSync('git', ['add', 'counts.ts'], { cwd });
  return cwd;
}
test('Independent checks can keep advancing beyond six steps until the original problem is answered', async (t) => {
  const f = await fixture(t, tracked(t));
  for (let i = 0; i < 8; i++) {
    f.routes.push({ action: 'inspect', argument: 'reading' + i });
    f.checks.push({ answersProblem: i === 7 });
  }
  const result = await f.done(await f.send(await f.create(), { ...solve, budgetMinutes: 30 }));
  assert.equal(result.passes!.length, 8);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
  assert.equal(result.passes!.at(-1)?.loop?.budgetMinutes, 30);
  assert.ok(result.passes!.slice(0, -1).every((p) => p.loop?.advanced));
  assert.equal(f.verifiers.length, 8);
});

test('Overlapping hits and irrelevant new hits do not reset stalled attempts', async (t) => {
  const f = await fixture(t, tracked(t));
  for (const argument of ['reading1', 'sample1', 'reading2', 'reading3', 'reading4', 'reading5']) {
    f.routes.push({ action: 'inspect', argument });
    f.checks.push({ answersProblem: false, advances: argument === 'reading1' });
  }
  const result = await f.done(await f.send(await f.create(), solve));
  const steps = result.passes!;
  assert.equal(steps[1].activity.at(-1)?.kind, 'warning');
  assert.equal(steps[1].verification, undefined);
  assert.equal(steps[2].verification?.advances, false);
  assert.equal(steps.at(-1)?.loop?.outcome, 'blocked');
  assert.equal(steps.length, 5);
});

test('Time budgets are optional and must be positive whole minutes', async (t) => {
  const f = await fixture(t);
  const item = await f.create();
  for (const budgetMinutes of [0, -1, 0.5]) await f.send(item, { ...solve, budgetMinutes }, 400);
  assert.equal(f.calls.length, 0);
});

test('A time budget lets the active action finish and prevents the next read', async (t) => {
  const f = await fixture(t);
  const item = await f.create();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const job: SupervisorPass = {
    at: new Date(now).toISOString(),
    id: 'pass',
    basis: item.basis,
    round: 0,
    provider: 'codex',
    status: 'running',
    loop: { id: 'loop', step: 1, budgetMinutes: 1 },
    stage: 'plan',
    focus: '',
    sources: [],
    memory: [],
    activity: [],
  };
  await investigateAutomatically(item, job, {
    current: () => true,
    agents: () => ['codex', 'claude'],
    checkpoint: () => {},
    perform: async (p) => {
      assert.equal(p.stage, 'plan');
      p.route = {
        action: 'inspect',
        kind: 'measure',
        argument: 'game',
        claim: 'Start',
        reason: 'Check event',
        question: 'What is tracked?',
        stopIf: 'Not present',
        branches: 0,
      };
      clock.mock.mockImplementation(() => now + 60001);
    },
    next: () => assert.fail('should not replan'),
    compare: async () => assert.fail('should not compare'),
  });
  assert.equal(job.loop?.outcome, 'budget');
  assert.equal(job.status, 'ready');
  assert.equal(job.route?.argument, 'game');
});

test('Continuing a paused investigation does not retest a known partial answer on unchanged evidence', async (t) => {
  const f = await fixture(t);
  const answer = { action: 'answer', argument: '', claim: 'Guest visits are a partial baseline' };
  f.routes.push(answer, { action: 'ask', argument: 'Should visits count?' });
  f.checks.push({ citations: ['S1'], answersProblem: false, limit: 'Visits do not establish gameplay' });
  const paused = await f.done(await f.send(await f.create(), solve));
  f.routes.push(
    { ...answer, claim: 'Anonymous traffic establishes a visits baseline' },
    { action: 'refresh' }
  );
  const result = await f.done(await f.send(paused, solve));
  assert.match(result.passes!.at(-2)!.loop!.pivot!, /Visits do not establish gameplay/);
  assert.equal(result.passes!.at(-2)!.activity.at(-1)?.kind, 'warning');
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
  assert.deepEqual(f.verifiers, ['one', 'two']);
});

test('Criteria and replies supersede an old brief without erasing readings or mutating previous plans', async (t) => {
  const f = await fixture(t);
  const item = await f.send(await f.create(), { ...add, source: 'Owner note', text: 'Include guests' });
  const result = await f.done(await f.send(item, solve));
  const updated = await f.send(result, { action: 'criteria', text: 'Count loads' });
  const revised = await f.send(updated, { action: 'criteria', text: 'Count visits' });
  assert.equal(revised.findings[2].replaces, revised.findings[1].id);
  assert.equal(investigationKnowledge(revised).result.verified, false);
  assert.deepEqual(result.passes, revised.passes);
  f.routes.push({ action: 'ask', argument: 'Which property?' }, { action: 'answer', argument: '' });
  const question = await f.done(await f.send(revised, solve));
  assert.match(f.calls.at(-1)!, /"criteria":"Count visits"/);
  assert.ok(question.passes!.at(-1)?.sources.some((s) => s.id === 'T1'));
  f.checks.push({ citations: ['T1'] });
  const continued = await f.done(await f.send(question, { ...solve, reply: 'Production only' }));
  const state = investigationKnowledge(continued);
  assert.equal(state.result.verified, true);
  assert.equal(state.contract.criteria, 'Count visits');
  assert.equal(state.contract.guidance.length, 2);
  for (const prompt of f.calls.slice(-2)) {
    assert.match(prompt, /Production only/);
    assert.match(prompt, /Include guests/);
    assert.match(prompt, /Count visits/);
  }
  await f.send(continued, { ...solve, reply: 'unexpected' }, 409);
});

test('A verified partial report remains in scope after more than sixteen repository reads', async (t) => {
  const f = await fixture(t);
  const item = await f.done(await f.send(await f.create(), solve));
  const first = item.passes![0];
  first.verification!.answersProblem = false;
  first.loop!.outcome = undefined;
  for (let i = 0; i < 22; i++) {
    item.passes!.push({
      ...first,
      id: 'inspect' + i,
      verification: undefined,
      observation: { kind: 'repository', id: 'R1', label: 'search' + i, text: 'code' + i },
    });
  }
  const sources: SupervisorPass['sources'] = [];
  carryReadings(item, sources);
  assert.ok(sources.some((s) => s.id === 'T1' && s.text.includes('sessions 12')));
  const state = investigationKnowledge(item);
  assert.equal(state.best, first);
  assert.equal(state.ledger.length, 23);
  assert.equal(state.result.verified, false);
});

test('A live-site gap pauses immediately with a concrete missing capability', async (t) => {
  const f = await fixture(t, tracked(t));
  const strategy = {
    criteria: 'Count anonymous visitors',
    alternatives: [
      { statement: 'The site sends visits', test: 'Check production' },
      { statement: 'Tags are absent', test: 'Inspect delivery' },
    ],
  };
  f.routes.push(
    { action: 'inspect', argument: 'reading1', strategy },
    {
      action: 'blocked',
      reason: 'No production evidence',
      argument: 'Observe a page view on the live site',
      strategy,
    }
  );
  f.checks.push({
    answersProblem: false,
    verdict: 'inconclusive',
    assessment: {
      answer: 'The build has tracking',
      gap: 'No production evidence',
      next: 'Observe the live site',
      needs: 'live-site',
      impact: 'narrows',
    },
  });
  const result = await f.done(await f.send(await f.create(), solve));
  const last = result.passes!.at(-1)!;
  assert.equal(last.loop?.outcome, 'blocked');
  assert.match(last.loop!.reason!, /Observe the live site/);
  assert.equal(result.passes!.length, 1);
  assert.deepEqual(f.planners, ['two']);
  const state = investigationKnowledge(result);
  assert.equal(state.hypotheses.length, 2);
  assert.equal(state.result.answer, 'The build has tracking');
  assert.equal(state.result.next, 'Observe the live site');
});

test('Read failures survive an automatic restart but expire and can be retried manually', async (t) => {
  const f = await fixture(t);
  f.routes.push(
    { action: 'inspect', argument: 'missing_repo' },
    { action: 'ask', argument: 'Which repository?' },
    { action: 'inspect', argument: 'MISSING_REPO' },
    { action: 'refresh' }
  );
  const paused = await f.done(await f.send(await f.create(), solve));
  const result = await f.done(await f.send(paused, solve));
  const skip = result.passes![2];
  assert.equal(skip.stage, 'plan');
  assert.equal(skip.activity.at(-1)!.kind, 'warning');
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
  assert.equal(
    recentMisses(result, { ...skip, at: new Date(Date.parse(skip.at) + 3600001).toISOString() }).size,
    0
  );
  const manual = await f.done(
    await f.send(result, { ...ask, preference: { action: 'inspect', argument: 'missing_repo' } })
  );
  assert.equal(manual.passes!.at(-1)?.route?.action, 'inspect');
});

test('Contradictory checks are linked to one hypothesis with both source histories', async (t) => {
  const f = await fixture(t, tracked(t));
  f.routes.push(
    { action: 'inspect', argument: 'reading1' },
    { action: 'inspect', argument: 'reading2' },
    { action: 'ask', argument: 'Which account?' }
  );
  f.checks.push(
    { answersProblem: false },
    {
      answersProblem: false,
      verdict: 'contradicted',
      assessment: {
        answer: 'Conflicting counts',
        gap: 'Unknown scope',
        next: 'Check scope',
        needs: 'owner',
        impact: 'eliminates',
      },
    }
  );
  const result = await f.done(await f.send(await f.create(), solve));
  const state = investigationKnowledge(result);
  assert.equal(state.hypotheses.length, 1);
  assert.equal(state.hypotheses[0].checks.length, 2);
  assert.equal(state.hypotheses[0].status, 'Conflicting');
  assert.equal(state.result.answer, 'Conflicting counts');
  assert.equal(state.result.verified, false);
});

test('Event discovery displays only aggregate event counts and keeps missing events unknown', () => {
  const row = (value: string) => ({
    dimensionValues: [{ value }],
    metricValues: [{ value: '4' }],
    other: 'private',
  });
  const source = eventInventory({ rows: [row('game_start'), row('private@example.com')] }, '/game');
  assert.match(source.text, /game_start · 4/);
  assert.match(source.text, /Period totals can overlap/);
  assert.doesNotMatch(source.text, /private/);
  assert.throws(() => eventInventory({ rows: [] }, '/game'), /Coverage remains unknown/);
});

test('Disconnected properties cannot run discovery and a connected planner must provide a path', async (t) => {
  const f = await fixture(t);
  const item = await f.create();
  const job: SupervisorPass = {
    id: 'test',
    at: new Date().toISOString(),
    status: 'running',
    provider: 'codex',
    basis: 0,
    round: 0,
    focus: '',
    sources: [],
    memory: [],
    activity: [],
    stage: 'plan',
    loop: { id: 'l', step: 1 },
  };
  const choose = (analytics: boolean, argument: string) =>
    planPass(
      item,
      job,
      '',
      { analytics, attribution: analytics, accounts: false, search: false },
      ['codex'],
      async (prompt) => {
        const input = JSON.parse(prompt.split('\n').find((l) => l.startsWith('{"contract":'))!);
        assert.equal(input.capabilities.includes('discover'), analytics);
        assert.equal(input.capabilities.includes('analytics'), analytics);
        assert.ok(!input.capabilities.includes('answer'));
        return {
          kind: 'measure',
          action: 'discover',
          question: 'Which events fire?',
          reason: 'Check coverage',
          claim: 'Clicks are tracked',
          argument,
          branches: 0,
          stopIf: 'No event',
          strategy: {
            criteria: 'Find visits',
            alternatives: [{ statement: 'Events are tracked', test: 'Inspect a path' }],
          },
        };
      },
      () => {}
    );
  await assert.rejects(choose(false, '/play'), /valid triage/);
  await assert.rejects(choose(true, 'clicks'), /valid triage/);
  assert.equal((await choose(true, '/play')).action, 'discover');
});

test('Discovered reports run inside the loop and retain the independent review', async (t) => {
  const f = await fixture(t);
  const options = (await f.app.inject('/api/investigations/' + (await f.create()).id + '/planning')).json();
  assert.equal(options.tools.search, true);
  for (const [action, argument] of [
    ['search', '2026-11-30 2026-12-06 /game'],
    ['accounts', ''],
    ['attribution', '2026-11-30 2026-12-06 chat_message_sent /login'],
  ]) {
    f.routes.push({ action, argument });
    const item = await f.done(await f.send(await f.create(), solve));
    const p = item.passes!.at(-1)!;
    assert.equal(p.observation?.label, action);
    assert.equal(p.loop?.outcome, 'answer');
    assert.notEqual(p.provider, p.verification?.provider);
    assert.equal(p.verification?.reconciliation?.status, 'aligned');
  }
});
test('An unresolved conflict cannot be accepted even if the reviewer also claims success', async (t) => {
  const f = await fixture(t);
  f.routes.push({ action: 'attribution', argument: '2026-11-30 2026-12-06 chat /login' });
  f.checks.push({
    verdict: 'supported',
    answersProblem: true,
    reconciliation: { status: 'conflict', detail: 'Events lack session attribution', sources: ['R1'] },
    assessment: {
      answer: 'Only event counts are known',
      needs: 'session-export',
      impact: 'narrows',
      gap: 'Attribution',
      next: 'Link events to sessions',
    },
  });
  const item = await f.done(await f.send(await f.create(), solve));
  const p = item.passes!.at(-1)!;
  assert.equal(item.passes!.length, 1);
  assert.equal(p.loop?.outcome, 'blocked');
  assert.equal(p.verification?.verdict, 'inconclusive');
  assert.equal(investigationKnowledge(item).result.verified, false);
  assert.match(p.loop!.reason!, /Events lack session attribution/);
  await f.send(item, { action: 'recordEvidence', passId: p.id, resolved: true, note: 'Accept' }, 409);
});
test('A database-only gap stops after the first review and keeps the partial measurement', async (t) => {
  const f = await fixture(t);
  f.checks.push({
    answersProblem: false,
    assessment: {
      answer: '2 active visitors',
      gap: 'Application DAU unknown',
      impact: 'narrows',
      needs: 'database',
      next: 'Count daily activity rows',
    },
  });
  const item = await f.done(await f.send(await f.create(), solve));
  assert.deepEqual(f.planners, ['two']);
  assert.equal(item.passes![0].loop?.outcome, 'blocked');
  assert.equal(investigationKnowledge(item).result.answer, '2 active visitors');
  assert.equal(investigationKnowledge(item).result.next, 'Count daily activity rows');
});

test('A later conflict supersedes an older verified total without erasing its history', async (t) => {
  const f = await fixture(t);
  const item = await f.done(await f.send(await f.create(), solve));
  assert.equal(investigationKnowledge(item).result.verified, true);
  f.routes.push({ action: 'accounts', argument: '' });
  f.checks.push({
    answersProblem: true,
    citations: ['R1', 'S1'],
    reconciliation: { status: 'conflict', detail: 'Scope differs', sources: ['R1', 'S1'] },
    assessment: {
      answer: 'The population differs',
      gap: 'Missing population filter',
      next: 'Get the filtered export',
      needs: 'external-report',
      impact: 'narrows',
    },
  });
  const next = await f.done(await f.send(item, solve));
  const state = investigationKnowledge(next);
  assert.equal(state.result.verified, false);
  assert.equal(state.result.answer, 'The population differs');
  assert.equal(state.hypotheses[0].status, 'Conflicting');
  assert.equal(next.passes!.length, 2);
  assert.equal(next.passes![1].loop?.outcome, 'blocked');
  assert.match(next.passes![1].loop!.reason!, /External report/);
});

test('Verification retry explains mismatched evidence IDs without exposing model output', async (t) => {
  const f = await fixture(t);
  f.checks.push({
    citations: ['R1', 'S1'],
    reconciliation: { status: 'aligned', detail: 'private draft', sources: ['S1'] },
  });
  const item = await f.done(await f.send(await f.create(), solve));
  assert.equal(f.verifiers.length, 2);
  assert.match(f.calls.at(-1)!, /Include the current reading R1 in reconciliation.sources/);
  assert.doesNotMatch(f.calls.at(-1)!, /private draft/);
  assert.equal(item.passes![0].loop?.outcome, 'answer');
});

const preview = { action: 'planActions', focus: 'Increase visits', automatic: false };
test('Actions validate evidence and dependencies, compare approaches, and gate delivery on real work', async (t) => {
  const repo = tracked(t);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'base'], {
    cwd: repo,
  });
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(t, repo, join(dir, 'prototype'));
  const empty = await f.get(await workflowProblem(f));
  await f.send(empty, preview, 409);
  const answered = await f.done(await f.send(await f.send(empty, add), solve));
  const item = await f.done(await f.send(answered, preview));
  const plan = item.actionPlans![0];
  assert.equal(plan.status, 'idle', plan.error);
  assert.equal(plan.provider, 'codex');
  assert.equal(item.rounds.length, 0);
  assert.ok(plan.resultPlan);
  assert.equal(plan.actions.length, 4);
  const [design, implement, evaluate, release] = plan.actions;
  const observe = { ...plan.resultPlan, id: 'observe', kind: 'observe', dependsOn: [release.id] };
  const schema = actionSchema(plan);
  for (const actions of [
    [{ ...design, evidence: ['unknown'] }],
    [design, design],
    [{ ...design, dependsOn: [design.id] }],
    [design, implement],
    [design, implement, evaluate, { ...release, dependsOn: [design.id] }, observe],
  ])
    assert.equal(schema.safeParse({ actions, supporting: [] }).success, false);
  const supply = {
    action: 'supplyAction',
    planId: plan.id,
    nodeId: 'release',
    source: 'release 1',
    note: 'Production rollout',
  };
  await f.send(item, supply, 409);
  const advance = { action: 'advanceActions', planId: plan.id };
  await f.send(item, { ...advance, nodeId: 'evaluate' }, 409);
  const reviewed = await f.done(await f.send(item, advance));
  const current = reviewed.actionPlans![0];
  assert.equal(current.actions[0].attempts[0].status, 'done', JSON.stringify(current.actions[0].attempts));
  assert.equal(reviewed.rounds[0].proposals.length, 2);
  // Both designers and the reviewer should see the same delivery constraints.
  assert.ok(f.calls.slice(-3).every((prompt) => prompt.includes('Confirm observe')));
  assert.equal(actionProgress(reviewed, current).states.get('design'), 'approval');
  assert.equal(actionProgress(reviewed, current).states.get('implement'), 'waiting');
  await f.send(reviewed, advance, 409);
  const linked = await f.send(await f.send(reviewed, { ...decide, choice: 'A' }), { action: 'handoff' });
  const id = linked.rounds[0].decision!.planId!;
  const grouping = splitGoalItems(f.store.list());
  assert.equal(grouping.goalActions[0].plans[0].id, id);
  assert.equal(grouping.problems[0].id, answered.id);
  assert.deepEqual(await f.get(answered.id), answered);
  await f.send(linked, supply, 409);
  assert.equal((await f.get(item.id)).linkedWork![0].id, id);
  const evaluating = actionProgress(linked, current, [
    { id, attempt: 1, running: false, failed: false, reviewed: false, evaluating: true },
  ]);
  assert.equal(evaluating.states.get('implement'), 'done');
  assert.equal(evaluating.states.get('evaluate'), 'running');
  assert.equal(evaluating.states.get('release'), 'waiting');
  const work = (await f.app.inject('/api/problems/' + id)).json();
  assert.equal(work.origin.actionPlanId, plan.id);
  assert.ok(work.plan.criteria.includes('Loads without a login'));
  assert.equal(f.runs(), 0);
  assert.ok(work.plan.criteria.every((text: string) => !text.startsWith('After rollout')));
  assert.ok(linked.actionPlans![0].resultPlan?.criterion.includes('After rollout users repeat'));
  let revision = work.revision;
  async function perform(action: string, extra: object = {}, status = 200) {
    const res = await f.app.inject({
      method: 'POST',
      url: '/api/problems/' + id,
      payload: { action, revision, ...extra },
    });
    assert.equal(res.statusCode, status, res.body);
    if (status === 200) revision = res.json().revision;
    return res.json() as ExecutionPlan;
  }
  const contract = work.contract;
  assert.ok(contract.rules.every((rule: { stage: string }) => rule.stage === 'review'));
  contract.rules[0].checks = ['git diff --check'];
  await perform('start', { provider: 'codex', approach: 0, direction: '', contract });
  await perform('accept', {}, 409);
  const tested = await perform('verify');
  assert.equal(tested.attempts[0].evaluations?.[0].checks[0].status, 'pass');
  await perform('review');
  await f.send(linked, supply, 409);
  assert.ok((await perform('accept')).acceptedAt);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }), '');
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const report = {
    start: today,
    end: today,
    source: 'Retention report',
    evidence: '20 repeat visitors out of 400',
    measure: { label: 'Repeat visitors', baseline: 0, observed: 20 },
    verdict: 'Improved',
    conclusion: 'Continue with a larger cohort.',
  };
  const post = async (revision: number, overrides: object, code: number) => {
    const r = await f.app.inject({
      method: 'POST',
      url: '/api/actions/' + linked.id + '/results',
      payload: { planId: plan.id, revision, ...report, ...overrides },
    });
    assert.equal(r.statusCode, code, r.body);
    return r.json();
  };
  await post(linked.revision, {}, 409);
  await f.send(linked, { ...supply, releaseDay: '2099-05-01' }, 400);
  Object.assign(f.goal, {
    metricLabel: 'Visits',
    direction: 'higher',
    targetValue: '50',
    metricReadings: [{ metricLabel: 'Visits', value: '0', at: yesterday + 'T00:00:00Z' }],
  });
  const deployed = await f.send(linked, { ...supply, releaseDay: today });
  const state = splitGoalItems(f.store.list()).goalActions[0].actionState;
  assert.equal(state.phase, 'complete');
  assert.equal(state.label, 'Released');
  assert.equal(state.observation?.release?.tracking?.baseline?.value, '0');
  assert.deepEqual(f.store.results(), []);
  await post(linked.revision, {}, 409);
  for (const overrides of [
    { start: yesterday },
    { end: '2099-01-01' },
    { start: '2026-02-29' },
    { end: yesterday },
    { source: ' ' },
    { measure: { label: 'Visits', observed: null } },
  ])
    await post(deployed.revision, overrides, 400);
  const result = await post(deployed.revision, {}, 200);
  assert.equal(result.origin.problemId, answered.id);
  assert.equal(result.origin.passId, plan.passId);
  assert.equal(result.observation.release.workId, id);
  assert.equal(result.measure.baseline, 0);
  await post(deployed.revision, {}, 409);
  await post(deployed.revision, { measure: { label: 'Sessions', observed: 0 }, verdict: 'Regressed' }, 200);
  assert.equal(f.store.results().length, 2);
  assert.equal((await f.get(answered.id)).effect, undefined);
  assert.equal((await f.get(linked.id)).revision, deployed.revision);
  await delay(5);
  Object.assign(f.goal, {
    metricReadings: [{ metricLabel: 'Visits', value: '14', at: new Date().toISOString() }],
  });
  await workflowCommand(f, {
    action: 'workflow',
    workflow: { ...goalWorkflows.Monitor, discover: false, afterResult: 'pause' },
  });
  const count = f.calls.length;
  await workflowCommand(f, { action: 'run' });
  const paused = await finishWorkflow(f);
  assert.equal(paused.cycles![0].events[0].stage, 'pause');
  assert.equal(f.calls.length, count);
  assert.equal(f.store.results().length, 3);
  await workflowCommand(f, { action: 'workflow', workflow: { ...goalWorkflows.Monitor, discover: false } });
  await workflowCommand(f, { action: 'run' });
  const cycle = (await finishWorkflow(f)).cycles![0];
  assert.equal(cycle.events[0].stage, 'result');
  assert.equal(cycle.events[0].actionId, linked.id);
  assert.ok((await f.get(answered.id)).passes!.at(-1)!.focus.includes('Retention report'));
  const auto = f.store.results().find((r) => r.kind === 'reading');
  assert.equal(auto?.verdict, 'Inconclusive');
  assert.deepEqual(auto?.measure, { label: 'Visits', baseline: 0, observed: 14 });
  await workflowCommand(f, { action: 'run' });
  assert.ok(!(await finishWorkflow(f)).cycles![0].events.some((e) => e.stage === 'result'));
  assert.equal(f.store.results().length, 3);
  assert.equal(f.runs(), 1);
  // A later result can drive a new proposal without touching the released action.
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Solutions });
  await post(
    deployed.revision,
    { source: 'Follow-up report', conclusion: 'Prefer a different mechanism.' },
    200
  );
  await workflowCommand(f, { action: 'run' });
  const next = await finishWorkflow(f);
  assert.ok(
    next.cycles![0].events.some((e) => e.stage === 'design' && e.actionId !== linked.id),
    next.message
  );
  assert.ok(
    f.calls.findLast((c) => c.startsWith('Turn the finding'))!.includes('Prefer a different mechanism.')
  );
  assert.equal((await f.get(linked.id)).revision, deployed.revision);
  assert.equal(f.runs(), 1);
});
test('Partial plans wait for evidence and recheck it. Stale plans cannot run.', async (t) => {
  const f = await fixture(t);
  f.checks.push({
    answersProblem: false,
    assessment: {
      answer: 'Twelve visits',
      gap: 'Missing account count',
      next: 'Get accounts',
      impact: 'narrows',
      needs: 'database',
    },
  });
  const item = await f.done(await f.send(await f.create(), solve));
  const draft = await f.done(await f.send(item, { ...preview, automatic: true }));
  const plan = draft.actionPlans![0];
  assert.equal(plan.verified, false);
  assert.equal(plan.status, 'idle', plan.error);
  assert.equal(plan.actions[1].attempts.length, 0);
  const advance = { action: 'advanceActions', planId: plan.id };
  await f.send(draft, advance, 409);
  const supplied = await f.send(draft, {
    action: 'supplyAction',
    planId: plan.id,
    nodeId: 'acquire',
    source: 'Report',
    note: '12 visitors',
  });
  assert.equal(supplied.findings.at(-1)?.text, '12 visitors');
  await f.send(supplied, add, 409);
  await f.send(item, add);
  assert.deepEqual(await f.get(draft.id), { ...supplied, linkedWork: [] });
  await f.send(supplied, { ...advance, revision: draft.revision }, 409);
  const interrupted = structuredClone(plan);
  interrupted.status = 'running';
  interrupted.actions[1].attempts.push({ at: 'now', status: 'running', result: '' });
  interruptActions(interrupted);
  assert.equal(interrupted.actions[1].attempts[0].status, 'failed');
  assert.equal(actionProgress(item, interrupted).states.get('design'), 'waiting');
});

test('Evidence can resume checks automatically and a stopped plan cannot start design', async (t) => {
  const f = await fixture(t);
  f.checks.push({
    answersProblem: false,
    assessment: {
      answer: 'Twelve visits',
      gap: 'Missing accounts',
      next: 'Check cohort',
      impact: 'narrows',
      needs: 'database',
    },
  });
  const item = await f.done(await f.send(await f.create(), solve));
  const plan = await f.done(await f.send(item, preview));
  f.routes.push({ action: 'answer', argument: '', claim: 'Twelve distinct visitors' });
  f.checks.push({ citations: ['E1'] });
  const done = await f.done(
    await f.send(plan, {
      action: 'supplyAction',
      planId: plan.actionPlans![0].id,
      nodeId: 'acquire',
      source: 'Report',
      note: '12 distinct visitors',
      automatic: true,
    })
  );
  const tasks = done.actionPlans![0].actions;
  assert.equal(tasks[1].attempts[0].status, 'done', JSON.stringify(tasks[1]));
  assert.equal(tasks[2].attempts[0].status, 'done');
  const verified = await f.done(await f.send(await f.create(), solve));
  // Hold the planning response until Stop arrives, regardless of machine load.
  const finishPlanning = f.holdNextCompletion();
  const running = await f.send(verified, { ...preview, automatic: true });
  const stopping = await f.send(running, { action: 'stopActions', planId: running.actionPlans![0].id });
  await finishPlanning();
  const stopped = await f.done(stopping);
  assert.equal(stopped.rounds.length, 0);
  assert.equal(stopped.actionPlans![0].status, 'idle');
  assert.equal(f.runs(), 0);
});

test('A failed investigation holds its descendants while independent actions finish. Retry keeps history.', async (t) => {
  const f = await fixture(t);
  const answered = await f.done(await f.send(await f.create(), solve));
  const item = await f.done(await f.send(answered, preview));
  const plan = item.actionPlans![0];
  const first = plan.actions[0];
  const check = { ...first, kind: 'investigate' as const };
  plan.actions = [
    { ...check, id: 'left', attempts: [] },
    { ...check, id: 'dependent', dependsOn: ['left'], attempts: [] },
    { ...check, id: 'right', attempts: [] },
    { ...first, dependsOn: ['dependent', 'right'] },
  ];
  assert.ok(actionSchema(plan).safeParse({ ...plan, supporting: [] }).success);
  const seen: string[] = [];
  const run = (only?: string) =>
    advanceActions(
      item,
      plan,
      () => {},
      async (node, attempt) => {
        seen.push(node.id);
        if (seen.length === 1) throw Error('internal failure detail');
        attempt.status = 'done';
        attempt.result = node.title;
      },
      only
    );
  await run();
  assert.deepEqual(seen, ['left', 'right']);
  assert.equal(actionProgress(item, plan).states.get('design'), 'waiting');
  assert.doesNotMatch(plan.actions[0].attempts[0].result, /internal failure/);
  await run('left');
  assert.deepEqual(
    plan.actions[0].attempts.map((t) => t.status),
    ['failed', 'done']
  );
  await run();
  assert.deepEqual(seen, ['left', 'right', 'left', 'dependent', 'design']);
});

test('A review can request more than three checks and expand past sixteen actions', async (t) => {
  const f = await fixture(t);
  const answered = await f.done(await f.send(await f.send(await f.create(), add), solve));
  const reads = Array.from({ length: 13 }, (_, i) => ({
    action: 'search',
    argument: '2026-01-01 2026-01-07 /section-' + i,
    question: 'Is section ' + i + ' a viable source?',
    criterion: 'Check impressions',
  }));
  f.reviewQueue.push({ reads });
  const previewed = await f.done(await f.send(answered, preview));
  const planId = previewed.actionPlans![0].id;
  const first = await f.done(await f.send(previewed, { action: 'advanceActions', planId, nodeId: 'design' }));
  const nodes = first.actionPlans![0].actions;
  assert.ok(nodes.length > 16);
  assert.equal(nodes.filter((n) => n.kind === 'check').length, reads.length);
  assert.equal(nodes.find((n) => n.kind === 'design')?.dependsOn.length, reads.length);
});

test('A provisional review expands into scoped reads and a fresh decision before handoff', async (t) => {
  const f = await fixture(t);
  const answered = await f.done(await f.send(await f.send(await f.create(), add), solve));
  const reads = [
    {
      action: 'search',
      argument: '2026-01-01 2026-01-07 /game',
      question: 'Is search a viable source?',
      criterion: 'Stop under ten impressions',
    },
    {
      action: 'attribution',
      argument: '2026-01-01 2026-01-07 played /game',
      question: 'Can we count plays?',
      criterion: 'Require a gameplay event',
    },
  ];
  f.reviewQueue.push({ reads }, { reads, changed: 'Retire the promotion' });
  const previewed = await f.done(await f.send(answered, preview));
  const planId = previewed.actionPlans![0].id;
  const first = await f.done(await f.send(previewed, { action: 'advanceActions', planId, nodeId: 'design' }));
  assert.equal(first.rounds[0].pendingChecks, true);
  assert.equal(f.readLog.length, 0);
  await f.send(first, decide, 409);
  const item = await f.done(await f.send(first, { action: 'advanceActions', planId }));
  const plan = item.actionPlans![0];
  assert.deepEqual(
    f.readLog,
    reads.map((r) => r.action + ' ' + r.argument)
  );
  assert.deepEqual(
    plan.actions.map((a) => a.kind),
    ['comparison', 'check', 'check', 'design', 'implement', 'evaluate', 'release']
  );
  const [comparison, a, b, decision, implement] = plan.actions;
  assert.deepEqual(a.dependsOn, [comparison.id]);
  assert.deepEqual(decision.dependsOn, [a.id, b.id]);
  assert.deepEqual(implement.dependsOn, [decision.id]);
  assert.equal(item.rounds.length, 2);
  assert.equal(item.rounds[1].review?.changed, 'Retire the promotion');
  assert.equal(item.rounds[1].pendingChecks, false);
  assert.equal(item.rounds[1].reports?.filter((s) => s.id.startsWith('Q')).length, 2);
  assert.ok(
    f.calls.slice(-3).every((s) => s.includes('Collected for 2026-01-01') && s.includes('Stop under ten'))
  );
  assert.equal(actionProgress(item, plan).states.get(decision.id), 'approval');
  const linked = await f.send(await f.send(item, decide), { action: 'handoff' });
  assert.ok(linked.rounds[1].decision?.planId);
  assert.equal(f.runs(), 0);
  // A sibling with the same scoped read reuses the original dated report.
  f.reviewQueue.push({ reads });
  const another = await f.done(await f.send(await f.send(await f.create(), add), solve));
  const sibling = await f.done(await f.send(another, { ...preview, automatic: true }));
  assert.equal(sibling.rounds.length, 2);
  assert.equal(f.readLog.length, 2);
  assert.ok(sibling.actionPlans![0].actions[1].attempts[0].reused);
});
test('Action checks reject fabricated tools and off-project targets', async (t) => {
  const f = await fixture(t);
  const answered = await f.done(await f.send(await f.send(await f.create(), add), solve));
  const item = await f.done(await f.send(answered, preview));
  const plan = item.actionPlans![0];
  const schema = actionSchema(plan, {
    search: true,
    index: true,
    analytics: false,
    accounts: false,
    attribution: false,
  });
  const format = zodToJsonSchema(schema, { $refStrategy: 'none' });
  assert.ok('properties' in format && 'required' in format);
  assert.deepEqual(format.required, Object.keys(format.properties));
  const design = plan.actions[0];
  const valid = (action: string, argument: string) =>
    schema.safeParse({
      supporting: [],
      actions: [
        { ...design, kind: 'check', id: 'read', read: { action, argument } },
        { ...design, read: null, dependsOn: ['read'] },
      ],
    }).success;
  assert.ok(valid('index', '/game'));
  assert.ok(valid('inspect', 'game_loaded'));
  for (const [action, arg] of [
    ['index', '//example.org/'],
    ['index', 'https://example.org'],
    ['inspect', 'echo $HOME'],
    ['shell', 'ls'],
    ['events', '2026-01-01 2026-01-02 /home'],
    ['accounts', ''],
  ])
    assert.equal(valid(action, arg), false);
});

test('Only automatic review can recover a quota failure with an anonymous fresh review', async (t) => {
  const f = await fixture(t);
  f.break('quota');
  const answered = await f.done(await f.send(await f.send(await f.create(), add), solve));
  const item = await f.done(await f.send(answered, { ...preview, automatic: true }));
  const first = item.rounds[0];
  assert.equal(first.proposals.length, 2);
  assert.ok(first.review);
  assert.notEqual(first.review.reviewer, 'agy');
  assert.ok(first.activity.some((e) => e.kind === 'warning' && e.detail === 'Quota exhausted'));
  assert.equal(f.calls.filter((c) => c.startsWith('Investigate independently')).length, 2);
  assert.equal(f.calls.filter((c) => c.startsWith('Independently challenge')).length, 2);
  const explicit = await f.done(await f.send(answered, { ...start, reviewer: 'agy' }));
  assert.equal(explicit.rounds.at(-1)?.status, 'failed');
});

test('goal checks verify current readings, preserve earlier answers and pause without replaying old evidence', async (t) => {
  const f = await fixture(t);
  const create = async (title: string) =>
    (
      await f.app.inject({
        method: 'POST',
        url: '/api/investigations',
        payload: { projectId: 'alpha', goalId: f.goal.id, prompt: title },
      })
    ).json() as WorkRecord;
  const item = await create('Measure visits');
  const other = await create('Measure active accounts');
  const url = '/api/goals/' + f.goal.id + '/check';
  const send = async (payload: object, status = 200) => {
    const res = await f.app.inject({ method: 'POST', url, payload });
    assert.equal(res.statusCode, status, res.body);
  };
  const run = { action: 'run', problemId: item.id };
  const done = async () => {
    for (let i = 0; i < 200 && f.store.checks.active.size; i++) await delay(10);
    assert.equal(f.store.checks.active.size, 0);
    return f.get(item.id);
  };
  await send(run);
  await send(run, 409);
  const initial = await done();
  assert.equal(initial.passes?.at(-1)?.recorded?.resolved, true);
  assert.equal((await f.get(other.id)).passes, undefined);
  await send(run);
  const repeated = await done();
  assert.equal(repeated.passes?.length, 2);
  assert.deepEqual(repeated.passes?.[0], initial.passes?.[0]);
  assert.equal(repeated.passes?.at(-1)?.recorded?.resolved, true);
  assert.ok(repeated.findings[0].retiredAt);
  assert.equal(f.store.list().find((p) => p.id === item.id)?.investigation, 'Answered');
  f.setSessions(18);
  f.checks.push({
    conclusion: 'Eighteen sessions',
    assessment: {
      answer: 'Eighteen sessions',
      gap: 'Seven days',
      next: 'Observe visits',
      impact: 'supports',
      needs: 'analytics',
    },
  });
  await send(run);
  const changed = await done();
  assert.equal(changed.passes?.at(-1)?.recorded?.resolved, true);
  assert.match(changed.findings.at(-1)!.text, /Eighteen sessions/);
  assert.deepEqual(changed.passes?.[1], repeated.passes?.[1]);
  assert.match(f.store.list().find((p) => p.id === item.id)!.lastCheck!.summary, /Eighteen sessions/);
  f.routes.push({ action: 'blocked', argument: 'Missing report' });
  await send(run);
  const blocked = await done();
  assert.equal(blocked.passes?.at(-1)?.loop?.outcome, 'blocked');
  assert.equal(blocked.passes?.at(-1)?.recorded, undefined);
  assert.deepEqual(blocked.passes?.[1], repeated.passes?.[1]);
  assert.equal(f.store.list().find((p) => p.id === item.id)?.investigation, 'Paused');
  await send({ action: 'run', problemId: (await f.create('beta')).id }, 409);
  await send({ action: 'schedule', cadence: 'weekly' });
  const state = f.store.checks.list()[f.goal.id];
  assert.ok(Date.parse(state.nextAt!) > Date.now() + 6 * 86400000);
  f.sql.prepare("UPDATE goal_checks SET body=json_set(body,'$.nextAt','2000-01-01')").run();
  f.goal.status = 'paused';
  f.store.checks.tick();
  assert.equal(f.store.checks.active.size, 0);
  f.goal.status = 'active';
  f.store.checks.tick();
  assert.equal(f.store.checks.active.size, 1);
  await send({ action: 'stop' });
  await done();
  assert.match(f.store.checks.list()[f.goal.id].message!, /stopped/);
  assert.equal((await f.get(other.id)).passes, undefined);
  await send({ action: 'schedule', cadence: 'manual' });
  assert.equal(f.store.checks.list()[f.goal.id].nextAt, undefined);
  assert.equal(f.runs(), 0);
});

test('a goal check discovers a lead, investigates it and works through later questions', async (t) => {
  const f = await fixture(t);
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Monitor });
  async function run() {
    const response = await f.app.inject({
      method: 'POST',
      url: '/api/goals/' + f.goal.id + '/check',
      payload: { action: 'run' },
    });
    assert.equal(response.statusCode, 200, response.body);
    for (let i = 0; i < 200 && f.store.checks.active.size; i++) await delay(10);
    assert.equal(f.store.checks.active.size, 0);
    return f.store.checks.list()[f.goal.id];
  }
  assert.match((await run()).message!, /1 checked · 1 verified/);
  const lead = f.store.list()[0];
  assert.equal(lead.title, 'Check return visits');
  assert.equal(lead.investigation, 'Answered');
  const res = await f.app.inject({
    method: 'POST',
    url: '/api/investigations',
    payload: { projectId: 'alpha', goalId: f.goal.id, prompt: 'Measure active accounts' },
  });
  assert.match((await run()).message!, /2 checked · 2 verified/);
  assert.equal(f.store.list().length, 2);
  assert.equal((await f.get(lead.id)).passes?.length, 2);
  assert.equal((await f.get(res.json().id)).passes?.length, 1);
  assert.equal(f.runs(), 0);
});

test('a blocked source leaves room for an independent lead without building a backlog', async (t) => {
  const f = await fixture(t);
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Monitor });
  for (const prompt of ['Measure monthly activity', 'Measure subscriber visits']) {
    await f.app.inject({
      method: 'POST',
      url: '/api/investigations',
      payload: { projectId: 'alpha', goalId: f.goal.id, prompt },
    });
  }
  async function run() {
    f.routes.push(
      { action: 'blocked', argument: 'Missing data' },
      {},
      { action: 'blocked', argument: 'Missing data' }
    );
    const res = await f.app.inject({
      method: 'POST',
      url: '/api/goals/' + f.goal.id + '/check',
      payload: { action: 'run' },
    });
    assert.equal(res.statusCode, 200, res.body);
    for (let i = 0; i < 200 && f.store.checks.active.size; i++) await delay(10);
    assert.equal(f.store.checks.active.size, 0);
    assert.match(f.store.checks.list()[f.goal.id].message!, /3 checked · 1 verified · 2 unresolved/);
  }
  await run();
  assert.equal(f.store.list().length, 3);
  assert.equal(f.store.list().find((p) => p.title === 'Check return visits')?.investigation, 'Paused');
  await run();
  assert.equal(f.calls.filter((p) => p.startsWith('Find the highest-value')).length, 1);
  assert.equal(f.runs(), 0);
});

test('An available project database turns a verifier gap into an inventory, then a distinct-user read', async (t) => {
  const f = await fixture(t);
  f.enablePostgres();
  const argument = '2025-01-01 2025-01-14 activity.occurred_at';
  f.routes.push({ action: 'accounts', argument: '' }, { action: 'postgres', argument });
  f.checks.push(
    {
      answersProblem: false,
      assessment: {
        answer: 'Accounts only',
        gap: 'Need DAU',
        impact: 'narrows',
        needs: 'database',
        next: 'Measure activity',
      },
    },
    {
      answersProblem: true,
      assessment: {
        answer: 'Visible tables',
        gap: 'Counts unknown',
        impact: 'narrows',
        needs: 'report',
        next: 'Count users',
      },
    }
  );
  const result = await f.done(await f.send(await f.create(), solve));
  assert.deepEqual(f.readLog, ['accounts ', 'postgres inventory', 'postgres ' + argument]);
  assert.equal(result.passes![1].verification?.answersProblem, false);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
  assert.notEqual(result.passes!.at(-1)?.provider, result.passes!.at(-1)?.verification?.provider);
});

test('An explicit PostgreSQL retry starts with a real inventory step and never runs a supplied query', async (t) => {
  const f = await fixture(t);
  const item = await f.create();
  await f.send(item, { ...solve, startWith: 'postgres' }, 409);
  assert.equal((await f.get(item.id)).revision, item.revision);
  assert.equal(f.planners.length, 0);
  f.enablePostgres();
  await f.send(item, { ...solve, startWith: 'select * from users' }, 400);
  f.routes.push({ action: 'postgres', argument: '2025-01-01 2025-01-14 activity.created_at' });
  const result = await f.done(await f.send(item, { ...solve, startWith: 'postgres' }));
  assert.deepEqual(f.readLog, ['postgres inventory', 'postgres 2025-01-01 2025-01-14 activity.created_at']);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
});

test('A failed inventory preserves the plan on explicit retry and leaves other automatic tools available', async (t) => {
  const f = await fixture(t);
  f.enablePostgres();
  f.break('postgres');
  const item = await f.create();
  await f.send(item, { ...solve, startWith: 'postgres' }, 422);
  assert.equal((await f.get(item.id)).revision, item.revision);
  assert.equal(f.planners.length, 0);
  f.routes.push({ action: 'postgres', argument: 'inventory' }, { action: 'accounts', argument: '' });
  const result = await f.done(await f.send(item, solve));
  assert.deepEqual(f.readLog, ['postgres inventory', 'postgres inventory', 'accounts ']);
  assert.equal(result.passes!.at(-1)?.loop?.tools?.postgres, false);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
});

test('One session follows multiple leads, streams graph steps and verifies the combined result once', async (t) => {
  let sessions = 0;
  const f = await fixture(t, undefined, undefined, async ({ read, provider }) => {
    sessions++;
    assert.equal(provider, 'codex');
    const q = { action: 'postgres' as const, argument: 'inventory', question: 'Which tables are available?' };
    assert.match(await read({ ...q, argument: 'select private' }), /invalid argument/);
    const [first, second] = await Promise.all([
      read(q),
      read({ ...q, argument: '2025-03-01 2025-03-03 events.created_at' }),
    ]);
    assert.equal(JSON.parse(first).id, 'T1');
    assert.equal(JSON.parse(second).id, 'T2');
    assert.match(await read(q), /Already read/);
    const live = await f.get(item.id);
    assert.equal(live.passes!.at(-1)?.status, 'running');
    assert.equal(live.passes![1].observation?.kind, 'report');
    assert.equal(f.verifiers.length, 0);
    return { outcome: 'answer', conclusion: 'Twelve sessions', remaining: '', sources: ['T2'] };
  });
  const item = await f.create();
  f.enablePostgres();
  f.checks.push({ citations: ['T2'] });
  const result = await f.done(await f.send(item, solve));
  assert.equal(sessions, 1);
  assert.equal(f.planners.length, 0);
  assert.equal(f.verifiers.length, 1);
  assert.deepEqual(f.readLog, ['postgres inventory', 'postgres 2025-03-01 2025-03-03 events.created_at']);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'answer');
  assert.equal(new Set(result.passes!.map((p) => p.loop!.id)).size, 1);
});
test('A session preserves partial evidence and does not promote an unsupported measurement', async (t) => {
  const prompts: string[] = [];
  const f = await fixture(t, undefined, undefined, async ({ read, prompt }) => {
    prompts.push(prompt);
    await read({ action: 'accounts', argument: '', question: 'What can we count?' });
    return {
      outcome: 'partial',
      conclusion: 'Twelve accounts',
      remaining: 'Visits unknown',
      sources: ['T1'],
    };
  });
  f.checks.push({
    citations: ['T1'],
    answersProblem: false,
    assessment: {
      answer: 'Twelve accounts',
      gap: 'Visits unknown',
      impact: 'narrows',
      needs: 'external-report',
      next: 'Check visit measurement',
    },
  });
  const result = await f.done(await f.send(await f.create(), solve));
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'blocked');
  assert.equal(investigationKnowledge(result).result.answer, 'Twelve accounts');
  assert.equal(f.verifiers.length, 1);
  await f.done(await f.send(result, solve));
  assert.doesNotMatch(prompts[0], /Check visit measurement/);
  assert.match(prompts[1], /Check visit measurement/);
});

test('A mistyped source ID never becomes evidence and does not discard collected readings', async (t) => {
  const f = await fixture(t, undefined, undefined, async ({ read }) => {
    await read({ action: 'accounts', argument: '', question: 'Count?' });
    return { outcome: 'answer', conclusion: 'Twelve accounts', remaining: '', sources: ['missing'] };
  });
  f.checks.push({ citations: ['T1'] });
  const result = await f.done(await f.send(await f.create(), solve));
  const last = result.passes!.at(-1)!;
  assert.equal(last.loop?.outcome, 'answer');
  assert.equal(
    last.sources.some((s) => s.id === 'missing'),
    false
  );
  assert.ok(last.sources.some((s) => s.id === 'T1'));
  assert.equal(f.verifiers.length, 1);
});
test('Stopping a continuous session aborts its provider and keeps completed reads', async (t) => {
  let ready!: () => void;
  const started = new Promise<void>((r) => (ready = r));
  const f = await fixture(t, undefined, undefined, async ({ read, signal }) => {
    await read({ action: 'accounts', argument: '', question: 'Count?' });
    ready();
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    await read({ action: 'postgres', argument: 'inventory', question: 'After stop?' });
    throw Error('Cancelled');
  });
  f.enablePostgres();
  const item = await f.send(await f.create(), solve);
  await started;
  const stop = await f.send(item, { action: 'stopSolve', loopId: item.passes![0].loop!.id });
  const result = await f.done(stop);
  assert.equal(result.passes!.at(-1)?.loop?.outcome, 'stopped');
  assert.ok(result.passes![0].observation);
  assert.deepEqual(f.readLog, ['accounts ']);
  assert.equal(f.verifiers.length, 0);
});

test('Automatic investigations follow leads across registered repositories without crossing project boundaries', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-projects-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const init = (name: string, value: string) => {
    const cwd = join(root, name);
    execFileSync('git', ['init', '-q', cwd]);
    writeFileSync(join(cwd, 'logic.ts'), 'export const checkout = "' + value + '";');
    execFileSync('git', ['add', 'logic.ts'], { cwd });
    return cwd;
  };
  const primary = init('web', 'client'),
    api = init('fulfillment', 'orders'),
    other = init('unrelated', 'elsewhere');
  let prefix = '';
  const prompts: string[] = [],
    reads: string[] = [];
  const f = await fixture(t, primary, undefined, async ({ prompt, read }) => {
    prompts.push(prompt);
    if (!prefix)
      prefix = JSON.parse(prompt.split('\n').at(-1)!).repositories.find(
        (r: { name: string }) => r.name === 'fulfillment'
      ).prefix;
    for (const argument of ['checkout', prefix + 'checkout', prefix + 'logic.ts#L1']) {
      reads.push(await read({ action: 'inspect', argument, question: 'Where is checkout handled?' }));
    }
    return { outcome: 'answer', conclusion: 'Checkout verified', sources: ['T1'], remaining: '' };
  });
  f.projects[0].values.repos = [primary, api];
  f.projects[1].values.primaryRepo = other;
  f.projects[1].values.repos = [other];
  for (const id of ['alpha', 'beta']) {
    f.checks.push({ citations: ['T1'] });
    await f.done(await f.send(await f.create(id), solve));
  }
  assert.match(prefix, /^repo-[a-f0-9]+:$/);
  assert.doesNotMatch(prompts[0], /unrelated|elsewhere/);
  assert.doesNotMatch(prompts[1], /fulfillment|orders/);
  assert.match(reads[0], /client/);
  assert.match(reads[1], /orders/);
  assert.match(reads[2], /orders/);
  assert.match(reads[3], /elsewhere/);
  assert.match(reads[4], /Read failed/);
  assert.match(reads[5], /Read failed/);
  assert.equal(f.verifiers.length, 2);
});

test('Interactive steps run in one tab, save separate snapshots and return image content to the session', async (t) => {
  const image = Buffer.from([255, 216, 255, 217]);
  const tabs = new Set<BrowserWorkflow>();
  const runner = t.mock.method(
    BrowserWorkflow.prototype,
    'run',
    async function (this: BrowserWorkflow, host: string, arg: string) {
      tabs.add(this);
      assert.equal(host, 'alpha.example');
      return {
        source: { id: 'R1', kind: 'report', label: arg, text: 'A page', browserSummary: '/ · 3 controls' },
        image,
      };
    }
  );
  const delivered: Buffer[] = [];
  const f = await fixture(t, undefined, undefined, async ({ read, prompt }) => {
    assert.match(prompt, /click N/);
    for (const argument of ['open /', 'screenshot', 'screenshot']) {
      const text = await read(
        { action: 'browser', argument, question: 'Check the opening screen' },
        (bytes) => delivered.push(bytes)
      );
      assert.ok(JSON.parse(text).screenshotId);
    }
    return { outcome: 'answer', conclusion: 'Opening screen visible', remaining: '', sources: ['T3'] };
  });
  f.projects[0].values.dataSources.push('Search Console (alpha.example)');
  f.checks.push({ citations: ['T3'] });
  const result = await f.done(await f.send(await f.create(), solve));
  assert.equal(runner.mock.calls.length, 3);
  assert.equal(tabs.size, 1);
  assert.deepEqual(delivered, [image, image, image]);
  const ids = result.passes!.slice(0, 3).map((p) => p.observation?.screenshotId);
  assert.equal(new Set(ids).size, 3);
  const shot = await f.app.inject('/api/investigation-screenshots/' + ids[2]);
  assert.equal(shot.headers['content-type'], 'image/jpeg');
  assert.deepEqual(shot.rawPayload, image);
  assert.equal((await f.app.inject('/api/investigation-screenshots/missing')).statusCode, 404);
});

async function goalGraph(f: WorkflowFixture) {
  const response = await f.app.inject('/api/goals/' + f.goal.id + '/graph');
  assert.equal(response.statusCode, 200, response.body);
  return response.json<import('@rodeo/protocol').GoalGraph>();
}

type WorkflowFixture = Awaited<ReturnType<typeof fixture>>;
async function workflowCommand(f: WorkflowFixture, payload: object, status = 200) {
  const response = await f.app.inject({ method: 'POST', url: '/api/goals/' + f.goal.id + '/check', payload });
  assert.equal(response.statusCode, status, response.body);
}
async function actionFor(f: WorkflowFixture, id: string) {
  const { problems, goalActions } = splitGoalItems(f.store.list());
  const linked = goalActions.filter((a) => a.actionOrigin.problemId === id);
  assert.equal(linked.length, 1);
  const action = linked[0];
  assert.ok(!problems.some((p) => p.id === action.id || p.origin?.id === action.id));
  assert.equal(action.goalId, f.goal.id);
  assert.equal(
    f.store.checks.list()[f.goal.id].cycles![0].events.find((e) => e.actionId)?.actionId,
    action.id
  );
  return f.get(action.id);
}

async function workflowProblem(f: WorkflowFixture) {
  const result = await f.app.inject({
    method: 'POST',
    url: '/api/investigations',
    payload: { projectId: 'alpha', goalId: f.goal.id, prompt: 'Measure return visits' },
  });
  assert.equal(result.statusCode, 200, result.body);
  return result.json().id as string;
}
async function finishWorkflow(f: WorkflowFixture) {
  for (let i = 0; i < 400 && f.store.checks.active.size; i++) await delay(10);
  assert.equal(f.store.checks.active.size, 0);
  return f.store.checks.list()[f.goal.id];
}

test('A new goal run retries only an empty automatic draft and preserves its identity', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  f.break('planner');
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const failed = await actionFor(f, id);
  assert.equal(failed.actionPlans![0].status, 'failed');
  f.break('');
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const retry = await actionFor(f, id);
  assert.equal(retry.id, failed.id);
  assert.equal(retry.actionPlans![0].status, 'idle', state.message);
  assert.equal(retry.rounds.length, 1);
  assert.equal(f.verifiers.length, 1);
  assert.equal(splitGoalItems(f.store.list()).goalActions.length, 1);
});

test('An unchanged partial tries a different discovered lead without building on the dead end', async (t) => {
  const f = await fixture(t, undefined, undefined, async ({ read }) => {
    await read({ action: 'accounts', argument: '', question: 'What can be counted?' });
    return {
      outcome: 'partial',
      conclusion: 'Twelve accounts',
      remaining: 'Visits unknown',
      sources: ['T1'],
    };
  });
  f.extraLeads.push({
    title: 'Assess registration volume',
    kind: 'measure',
    source: 'S1',
    brief: 'Measure registration volume.',
    why: 'Understand the acquisition funnel.',
    disproof: 'Registrations are high.',
  });
  for (const impact of ['unchanged', 'narrows'])
    f.checks.push({
      citations: ['T1'],
      answersProblem: false,
      assessment: {
        answer: 'Twelve accounts',
        gap: 'Visits unknown',
        impact,
        needs: 'external-report',
        next: 'Measure visits',
      },
    });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const { problems, goalActions } = splitGoalItems(f.store.list());
  assert.equal(problems.length, 2, state.message);
  assert.ok(problems.every((p) => p.investigation === 'Partial answer'));
  assert.equal(goalActions.length, 1);
  assert.equal(goalActions[0].actionOrigin.title, 'Assess registration volume');
  assert.equal(goalActions[0].actionState.steps?.find((s) => s.kind === 'design')?.status, 'approval');
  assert.equal(f.calls.filter((p) => p.startsWith('Find the highest-value')).length, 1);
  assert.equal(f.runs(), 0);
});

test('Discovery grounds a scenario in a daily reading and keeps estimates out of the ledger', async (t) => {
  const f = await fixture(t);
  f.goal.title = 'Increase daily trial starts';
  const response = (source: string) => ({
    diagnosis: {
      objective: 'improve',
      regime: 'levers',
      summary: 'Reach may limit trials',
      limitingFactor: 'Reach',
      ruledOut: 'Instrumentation alone',
      workingModel: {
        assumption: 'Assume 5–20% of visitors try the product',
        scenario: { source, calculation: '40 visitors × 5–20% gives 2–8 possible trials' },
        sensitivity: 'If participation is low, test a clearer offer',
      },
    },
    suggestions: ['measure', 'sketch'].map((kind) => ({
      kind,
      driver: 'Reach',
      ceiling: 'Eligible visitors',
      title: kind === 'sketch' ? 'Test a partner channel' : 'Count visits',
      source: 'S3',
      brief: 'Test a partner channel',
      why: 'Increase qualified reach',
      disproof: 'No trials',
    })),
  });
  f.discoveries.push(response('S1'), response('S3'));
  const res = await f.app.inject({ method: 'POST', url: '/api/goals/' + f.goal.id + '/find-problems' });
  assert.equal(res.statusCode, 200, res.body);
  const [idea] = f.store.suggestions(f.goal.id);
  assert.equal(idea.kind, 'sketch');
  assert.equal(f.calls.filter((p) => p.startsWith('Find the highest-value')).length, 2);
  assert.match(f.calls.at(-1)!, /Use a reading ID from scenarioSources/);
  assert.match(idea.workingModel?.scenario?.basis ?? '', /2026-01-06 visitors 26\n2026-01-07 visitors 40/);
  assert.match(idea.workingModel?.scenario?.calculation ?? '', /2–8/);
  assert.doesNotMatch(idea.evidence, /2–8|private command/);
  assert.deepEqual(f.goal.ledger, []);
  assert.deepEqual((await goalGraph(f)).findings, []);
  assert.equal(f.runs(), 0);
});

test('An existing measurement action leaves room for an independent experiment on proxy evidence', async (t) => {
  const sessions: string[] = [];
  const f = await fixture(t, undefined, undefined, async ({ read, prompt }) => {
    sessions.push(prompt);
    await read({ action: 'accounts', argument: '', question: 'What can we count?' });
    return { outcome: 'partial', conclusion: 'Twelve accounts', remaining: 'Usage unknown', sources: ['T1'] };
  });
  for (let i = 0; i < 2; ++i) {
    f.checks.push({
      citations: ['T1'],
      answersProblem: false,
      assessment: {
        answer: 'Twelve accounts',
        gap: 'Usage unknown',
        impact: 'narrows',
        needs: i ? 'comparison' : 'external-report',
        next: i ? 'Draft a reminder for owner review' : 'Try a small pilot',
      },
    });
  }
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const first = splitGoalItems(f.store.list()).goalActions[0];
  assert.ok(first);
  const initial = await f.get(first.id);
  f.goal.title = 'Increase repeat usage';
  const discovery = {
    diagnosis: {
      objective: 'improve',
      regime: 'baseline',
      summary: 'Low repeat use is plausible',
      limitingFactor: 'Return frequency',
      ruledOut: 'More counters',
      workingModel: {
        assumption: 'A useful prompt could bring someone back',
        scenario: null,
        sensitivity: 'Switch channels if no one returns',
      },
    },
    suggestions: ['measure', 'sketch'].map((kind, i) => ({
      title: i ? 'Can a useful reminder bring visitors back?' : 'Estimate return frequency',
      brief: 'Compare reasons to return',
      kind,
      source: 'S1',
      driver: 'Retention',
      ceiling: 'Reachable visitors',
      why: 'Test repeat visits',
      disproof: 'No repeat visits',
    })),
  };
  f.discoveries.push({ ...discovery, suggestions: discovery.suggestions.slice(0, 1) }, discovery);
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const { problems, goalActions } = splitGoalItems(f.store.list());
  assert.equal(goalActions.length, 2, state.message);
  const next = goalActions.find((a) => a.id !== first.id)!;
  assert.equal(next.actionOrigin.title, discovery.suggestions[1].title);
  assert.equal(next.actionOrigin.verified, false);
  assert.deepEqual(await f.get(first.id), initial);
  assert.equal(problems.length, 2);
  assert.match(sessions[1], /A useful prompt could bring someone back/);
  assert.match(sessions[1], /If neither result changes the proposed test, stop/);
  assert.ok(f.calls.some((p) => p.includes('Use assessment.needs comparison')));
  const question = await f.get(next.actionOrigin.problemId);
  assert.equal(goalRoute(question, goalWorkflows.Prototype, Date.now()).action, 'design');
  question.passes!.at(-1)!.verification!.assessment!.needs = 'owner';
  assert.equal(goalRoute(question, goalWorkflows.Prototype, Date.now()).action, 'pause');
  const plan = (await f.get(next.id)).actionPlans![0];
  assert.equal(plan.workingModel?.assumption, discovery.diagnosis.workingModel.assumption);
  assert.equal(plan.alternatives?.[0].impact, 'outcome');
  assert.equal(state.cycles![0].diagnosis?.workingModel?.scenario, undefined);
  assert.ok(f.calls.some((p) => p.includes('Include a sketch or fix')));
  assert.equal(f.runs(), 0);
  assert.deepEqual(f.goal.ledger, []);
  assert.equal((await goalGraph(f)).results.length, 0);
});

test('Review uses another provider when installed and a fresh session on single-provider hosts', () => {
  assert.deepEqual(reviewProviders(['codex'], 'codex'), ['codex']);
  assert.deepEqual(reviewProviders(['codex', 'agy'], 'codex'), ['agy']);
  assert.deepEqual(reviewProviders([], 'claude'), []);
});

test('Native research can drive an action and a fresh check without a Rodeo adapter', async (t) => {
  const reference = 'https://example.org/community/rules';
  const observed = 'Project demos are accepted on Fridays.';
  const f = await fixture(t, undefined, undefined, async ({ prompt, repo }) => {
    assert.equal(repo, '/missing-alpha');
    assert.match(prompt, /native tools/);
    return {
      outcome: 'partial',
      conclusion: observed,
      remaining: 'Reach unknown',
      sources: [],
      observations: [{ reference, observed }],
    };
  });
  const review = {
    citations: ['N1-1'],
    answersProblem: false,
    assessment: {
      answer: observed,
      gap: 'Reach unknown',
      impact: 'narrows',
      needs: 'comparison',
      next: 'Prepare a demo',
    },
  };
  f.checks.push({ ...review, reproduced: [] }, { ...review, reproduced: review.citations });
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  const initial = await f.get(id);
  const pass = initial.passes!.at(-1)!;
  assert.deepEqual(pass.verification?.reproduced, review.citations);
  assert.ok(f.calls.some((p) => p.includes('Only cite native observations you independently checked')));
  assert.equal(investigationKnowledge(initial).ledger[0].source.nativeReference, reference);
  assert.equal(goalRoute(initial, goalWorkflows.Solutions, Date.now()).action, 'design');
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const action = await actionFor(f, id);
  assert.ok(action.actionPlans![0].sources.some((s) => s.id.endsWith('/N1-1')));
  assert.ok(f.calls.some((p) => p.startsWith('Turn the finding') && p.includes(reference)));
  f.checks.push({ ...review, answersProblem: true, citations: ['N2-1'], reproduced: ['N2-1'] });
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  const current = await f.get(id);
  assert.equal(current.passes!.at(-1)!.loop?.outcome, 'answer');
  assert.deepEqual(
    investigationKnowledge(current).ledger.map((l) => l.previous),
    [false, true]
  );
});

test('Solutions reuses a cited partial finding, designs and reviews without promoting it or dispatching', async (t) => {
  const f = await fixture(t, undefined, undefined, async ({ read }) => {
    await read({ action: 'accounts', argument: '', question: 'What can we count?' });
    return {
      outcome: 'partial',
      conclusion: 'Twelve accounts',
      remaining: 'Visits unknown',
      sources: ['T1'],
    };
  });
  f.checks.push({
    citations: ['T1'],
    answersProblem: false,
    assessment: {
      answer: 'Twelve accounts',
      gap: 'Visits unknown',
      impact: 'narrows',
      needs: 'external-report',
      next: 'Measure returns',
    },
  });
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  const initial = await f.get(id);
  const last = initial.passes!.at(-1)!;
  assert.equal(goalRoute(initial, goalWorkflows.Solutions, Date.now()).action, 'design');
  assert.equal(goalRoute(initial, goalWorkflows.Solutions, Date.now() + 86400000).action, 'recheck');
  const altered = structuredClone(initial);
  const v = altered.passes!.at(-1)!.verification!;
  v.reconciliation!.status = 'conflict';
  assert.equal(goalRoute(altered, goalWorkflows.Prototype, Date.now()).action, 'recheck');
  v.assessment!.needs = 'owner';
  assert.equal(goalRoute(altered, goalWorkflows.Prototype, Date.now()).action, 'pause');
  await workflowCommand(f, { action: 'run' });
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Monitor }, 409);
  const state = await finishWorkflow(f);
  const result = await actionFor(f, id);
  assert.deepEqual(await f.get(id), initial);
  const rows = goalProblems(f.store.list(), f.goal.id);
  assert.equal(rows.length, 1);
  assert.ok(canCheckProblem(rows[0]));
  assert.notEqual(result.id, id);
  assert.equal(result.actionOrigin?.passId, last.id);
  await f.send(result, solve, 409);
  const plan = result.actionPlans?.[0];
  assert.ok(plan, state.message);
  assert.equal(plan.verified, false);
  assert.equal(plan.passId, last.id);
  assert.equal(result.passes?.at(-1)?.id, last.id);
  assert.equal(result.passes?.at(-1)?.recorded, undefined);
  assert.equal(actionProgress(result, plan).states.get('design'), 'approval', state.message);
  assert.equal(actionProgress(result, plan).states.get('release'), 'waiting');
  assert.equal(result.rounds[0].decision, undefined);
  assert.equal(f.runs(), 0);
  assert.deepEqual(
    state.cycles![0].events.map((e) => e.stage),
    ['design', 'compare', 'review', 'finish']
  );
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  assert.equal((await actionFor(f, id)).id, result.id);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  assert.notEqual((await f.get(id)).passes!.at(-1)?.id, last.id);
  assert.deepEqual(await f.get(result.id), result);
});

test('Prototype hands off a reviewed opportunity once and stops at acceptance in a separate git worktree', async (t) => {
  const repo = tracked(t);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'base'], {
    cwd: repo,
  });
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-cycle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(t, repo, join(dir, 'work'));
  const id = await workflowProblem(f);
  await workflowCommand(
    f,
    { action: 'workflow', workflow: { ...goalWorkflows.Prototype, reviewed: 'release' } },
    400
  );
  await workflowCommand(f, { action: 'workflow', workflow: { ...goalWorkflows.Prototype, version: 2 } }, 400);
  await workflowCommand(f, {
    action: 'workflow',
    workflow: { ...goalWorkflows.Prototype, focus: 'Try onboarding' },
  });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const item = await actionFor(f, id);
  assert.equal(f.runs(), 1, state.message);
  assert.equal(item.rounds[0].decision?.automatic, true);
  const work = f.store.read(item.rounds[0].decision!.planId!);
  assert.equal(work.workspace?.isolated, true);
  assert.equal(work.attempts[0].review?.summary, 'Prototype verified', state.message);
  assert.equal(work.attempts[0].review?.reviewer, 'claude');
  assert.equal(work.attempts[0].evaluations?.[0].checks[0].status, 'pass');
  assert.equal(work.acceptedAt, undefined);
  assert.equal(actionProgress(item, item.actionPlans![0]).states.get('release'), 'waiting');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }), '');
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Monitor });
  assert.equal(f.store.checks.list()[f.goal.id].cycles![0].workflow.focus, 'Try onboarding');
  assert.deepEqual(
    state.cycles![0].events.map((e) => e.stage),
    ['investigate', 'design', 'compare', 'prototype', 'evaluate', 'review', 'finish']
  );
});

test('Automatic prototype checks stop a failed worktree before review or release', async (t) => {
  const repo = tracked(t);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'base'], {
    cwd: repo,
  });
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-failed-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(t, repo, join(dir, 'work'));
  const id = await workflowProblem(f);
  f.break('whitespace');
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Prototype });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const item = await actionFor(f, id);
  const work = f.store.read(item.rounds[0].decision!.planId!);
  assert.equal(work.attempts[0].evaluations?.[0].checks[0].status, 'fail', state.message);
  assert.equal(work.attempts[0].review, undefined);
  assert.equal(work.acceptedAt, undefined);
  assert.equal(actionProgress(item, item.actionPlans![0]).states.get('release'), 'waiting');
});

test('A review veto or a stop cannot dispatch a prototype', async (t) => {
  for (const stop of [false, true]) {
    const f = await fixture(t);
    const id = await workflowProblem(f);
    await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Prototype });
    f.reviewQueue.push({ recommendation: stop ? 'A' : 'investigate' });
    await workflowCommand(f, { action: 'run' });
    if (stop) {
      for (let i = 0; i < 100 && !f.calls.some((p) => p.startsWith('Turn the finding')); i++) await delay(5);
      await workflowCommand(f, { action: 'stop' });
    }
    const state = await finishWorkflow(f);
    assert.match(state.message!, stop ? /stopped/ : /more evidence/);
    assert.equal(f.runs(), 0);
    assert.equal((await f.get(id)).rounds.at(-1)?.decision, undefined);
  }
});

test('Custom routing can pause a verified answer, then compare it with a single designer and a separate reviewer', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  const rules = { ...goalWorkflows.Solutions, discover: false, proposals: 'single', verified: 'pause' };
  await workflowCommand(f, { action: 'workflow', workflow: rules });
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const initial = await f.get(id);
  assert.ok(initial.passes?.at(-1)?.recorded?.resolved);
  assert.equal(initial.actionPlans, undefined);
  await workflowCommand(f, { action: 'run' });
  const paused = await finishWorkflow(f);
  assert.equal(paused.cycles![0].events[0].stage, 'pause');
  assert.equal(f.verifiers.length, 1);
  await workflowCommand(f, { action: 'workflow', workflow: { ...rules, verified: 'design' } });
  await workflowCommand(f, { action: 'run' });
  const done = await finishWorkflow(f);
  const item = await actionFor(f, id);
  assert.equal(item.rounds[0]?.proposals.length, 1, done.message);
  assert.notEqual(item.rounds[0].proposals[0].author, item.rounds[0].review?.reviewer);
  assert.equal(item.passes?.length, initial.passes?.length);
  assert.equal(item.actionPlans![0].verified, true);
  assert.equal(done.cycles![1].workflow.verified, 'pause');
  assert.equal(f.runs(), 0);
});

test('A fallback review from a proposal author cannot authorize an automatic prototype', async (t) => {
  const f = await fixture(t);
  f.break('quota');
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'workflow', workflow: goalWorkflows.Prototype });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const item = await actionFor(f, id);
  const round = item.rounds[0];
  assert.ok(round.proposals.some((p) => p.author === round.review?.reviewer));
  assert.match(state.message!, /author reviewed/);
  assert.equal(round.decision, undefined);
  assert.equal(f.runs(), 0);
});

test('A current embedded delivery plan moves once, preserving prior rounds, handoff ownership and cycle links', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const source = await f.get(id);
  const action = await actionFor(f, id);
  const linked = await f.send(await f.send(action, { ...decide, choice: 'A' }), { action: 'handoff' });
  const workId = linked.rounds[0].decision!.planId!;
  // Reconstruct the pre-split layout with one unrelated, earlier round.
  const plan = linked.actionPlans![0];
  const prior = structuredClone(linked.rounds[0]);
  delete prior.decision;
  source.rounds = [prior, linked.rounds[0]];
  source.passes!.at(-1)!.round = 1;
  source.actionPlans = [plan];
  plan.round = 2;
  plan.actions.find((n) => n.kind === 'design')!.attempts[0].round = 2;
  f.sql.prepare('delete from investigations where id=?').run(action.id);
  f.sql.prepare('update investigations set body=? where id=?').run(JSON.stringify(source), id);
  f.sql
    .prepare("update problems set body=json_set(body,'$.origin.id',?,'$.origin.round',2) where id=?")
    .run(id, workId);
  const check = f.store.checks.list()[f.goal.id];
  for (const e of check.cycles![0].events) delete e.actionId;
  f.sql.prepare('update goal_checks set body=? where goal=?').run(JSON.stringify(check), f.goal.id);
  migrateGoalActions(f.sql);
  migrateGoalActions(f.sql);
  const migrated = await actionFor(f, id);
  assert.deepEqual(migrated.rounds, linked.rounds);
  assert.deepEqual((await f.get(id)).rounds, [prior]);
  assert.deepEqual((await f.get(id)).passes, source.passes);
  assert.equal((await f.get(id)).actionPlans, undefined);
  assert.equal(migrated.linkedWork?.[0]?.id, workId);
  assert.equal(migrated.actionPlans?.[0].round, 1);
  assert.equal(actionProgress(migrated, migrated.actionPlans![0]).workId, workId);
  const work = (await f.app.inject('/api/problems/' + workId)).json();
  assert.equal(work.origin?.id, action.id);
  assert.equal(work.origin?.round, 1);
  assert.equal(work.originSuperseded, false);
});

test('Creating an action from a goal finding keeps approval and work independent of a later reading', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  const source = await f.get(id);
  const action = await f.done(await f.send(source, { ...preview, automatic: true }));
  assert.notEqual(action.id, id);
  assert.equal(action.actionOrigin?.problemId, id);
  assert.equal(action.actionPlans?.[0].workflow?.reviewed, 'approval');
  assert.equal(action.rounds.length, 1);
  assert.deepEqual(await f.get(id), source);
  await workflowCommand(f, { action: 'run', problemId: action.id }, 409);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  const rechecked = await f.get(id);
  assert.notEqual(rechecked.passes?.at(-1)?.id, action.actionOrigin?.passId);
  const decided = await f.send(action, { ...decide, choice: 'A' });
  const linked = await f.send(decided, { action: 'handoff' });
  const workId = linked.rounds[0].decision!.planId!;
  assert.equal(f.store.read(workId).origin?.id, action.id);
  const graph = await goalGraph(f);
  assert.deepEqual(
    graph.problems.map((p) => p.id),
    [id]
  );
  assert.equal(graph.investigations.length, 2);
  assert.equal(graph.findings.length, 2);
  assert.deepEqual(graph.actions[0].plans[0].findingIds, [graph.findings[0].id]);
  assert.deepEqual(graph.actions[0].plans[0].executionPlanIds, [workId]);
  assert.equal(graph.results.length, 0);
  assert.deepEqual(await f.get(id), rechecked);
  assert.equal(f.runs(), 0);
});

test('Earlier observation attempts migrate once, keep unknown dates unknown and outlive the action', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const action = await actionFor(f, id);
  const plan = action.actionPlans![0];
  const at = '2026-01-15T00:00:00Z';
  plan.actions.push({
    ...plan.resultPlan!,
    kind: 'observe',
    agent: 'owner',
    id: 'observe',
    dependsOn: ['release'],
    attempts: [{ at, status: 'done', result: 'Report · Eleven visits', effect: 'Moved the goal' }],
  });
  delete plan.resultPlan;
  action.effect = 'Moved the goal';
  f.sql.prepare('update investigations set body=? where id=?').run(JSON.stringify(action), action.id);
  migrateResults(f.sql);
  migrateResults(f.sql);
  const migrated = await f.get(action.id);
  assert.equal(migrated.revision, action.revision + 1);
  assert.ok(migrated.actionPlans![0].resultPlan);
  assert.equal(migrated.actionPlans![0].actions.at(-1)?.kind, 'release');
  assert.equal(migrated.effect, undefined);
  assert.equal(f.store.results().length, 1);
  const [record] = f.store.results();
  assert.equal(record.kind, 'legacy');
  assert.equal(record.window, undefined);
  assert.equal(record.evidence, 'Report · Eleven visits');
  assert.equal(record.conclusion, 'Moved the goal');
  assert.equal(record.at, at);
  assert.equal(record.origin.problemId, id);
  assert.equal(
    (
      await f.app.inject({
        method: 'DELETE',
        url: '/api/investigations/' + action.id + '?revision=' + migrated.revision,
      })
    ).statusCode,
    200
  );
  migrateResults(f.sql);
  assert.deepEqual(f.store.results(), [record]);
});

test('Goal designs link other cited findings and freeze the selected passes without promoting them', async (t) => {
  const f = await fixture(t);
  const first = await workflowProblem(f),
    second = await workflowProblem(f);
  const standalone = await f.create();
  await f.done(await f.send(standalone, solve));
  for (const problemId of [first, second]) {
    await workflowCommand(f, { action: 'run', problemId });
    await finishWorkflow(f);
  }
  const selected = await f.get(second);
  const action = await f.done(await f.send(await f.get(first), { ...preview, automatic: true }));
  const related = action.actionPlans![0].supporting!;
  assert.deepEqual(
    related.map((f) => f.problemId),
    [second]
  );
  assert.equal(related[0].passId, selected.passes!.at(-1)!.id);
  await workflowCommand(f, { action: 'run', problemId: second });
  await finishWorkflow(f);
  assert.notEqual((await f.get(second)).passes!.at(-1)!.id, related[0].passId);
  assert.deepEqual((await f.get(action.id)).actionPlans![0].supporting, related);
  const graph = await goalGraph(f);
  const pins = graph.actions[0].plans[0].findingIds;
  assert.equal(pins.length, 2);
  assert.equal(graph.findings.length, 3);
  const supporting = graph.findings.find((f) => f.passId === related[0].passId)!;
  assert.ok(pins.includes(supporting.id));
  assert.ok(supporting.evidence.length);
  assert.ok(graph.problems.every((p) => p.id !== standalone.id));
  // Even if both questions leave this goal, the action keeps its own citations.
  f.sql
    .prepare("UPDATE investigations SET body=json_set(body,'$.goalId','elsewhere') WHERE id IN (?,?)")
    .run(first, second);
  const moved = await goalGraph(f);
  assert.deepEqual(moved.problems, []);
  assert.deepEqual(moved.investigations, []);
  assert.deepEqual(moved.findings, action.actionPlans![0].inputs);
  assert.deepEqual(moved.actions, graph.actions);
});

test('Only dated readings meeting all targets pause new goal designs, explicit checks still work', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  const at = new Date().toISOString();
  Object.assign(f.goal, {
    metricLabel: 'Views',
    targetValue: '40',
    direction: 'higher',
    additionalMetrics: [{ metricLabel: 'Errors', targetValue: '2', direction: 'lower', baselineValue: '0' }],
    metricReadings: [
      { metricLabel: 'Views', at, value: '45' },
      { metricLabel: 'Errors', at, value: '0' },
    ],
  });
  await workflowCommand(f, { action: 'run' });
  assert.match((await finishWorkflow(f)).message!, /targets reached/);
  assert.equal(f.calls.length, 0);
  await workflowCommand(f, { action: 'run', problemId: id });
  await finishWorkflow(f);
  assert.equal(f.verifiers.length, 1);
  Object.assign(f.goal, { metricReadings: [{ metricLabel: 'Views', at, value: '45' }] });
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  assert.ok((await actionFor(f, id)).actionOrigin);
});

test('Custom workflow reframes a goal and carries a non-code draft through approval, launch and results', async (t) => {
  const f = await fixture(t);
  const original = await workflowProblem(f);
  const method = {
    discovery: 'Identify the bottleneck',
    investigation: 'Compare base rates',
    options: 'Reach new groups',
    review: 'Minimize time to learn',
    delivery: 'Write the announcement',
    results: 'Measure returning visitors',
  };
  const workflow = {
    ...goalWorkflows.Prototype,
    entry: 'fresh',
    approach: {
      name: 'Growth experiments',
      methodology: 'Distinguish cause from correlation across channels.',
    },
    scope: 'materials',
    alternatives: 4,
    method,
    proposals: 'single',
  };
  await workflowCommand(f, { action: 'workflow', workflow });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const { problems, goalActions } = splitGoalItems(f.store.list());
  assert.equal(problems.length, 2, state.message);
  assert.equal(goalActions.length, 1, state.message);
  assert.notEqual(goalActions[0].actionOrigin.problemId, original);
  assert.equal(goalActions[0].actionState.label, 'Review draft', state.message);
  assert.equal(f.runs(), 0);
  assert.match(
    f.calls.find((p) => p.startsWith('Find the highest-value'))!,
    /Identify the bottleneck/
  );
  const source = await f.get(goalActions[0].actionOrigin.problemId);
  assert.deepEqual(state.cycles![0].workflow.approach, workflow.approach);
  assert.match(source.passes![0].focus, /Distinguish cause from correlation/);
  for (const prefix of [
    'Find the highest-value',
    'Turn the finding',
    'Investigate independently',
    'Independently challenge',
  ]) {
    assert.match(
      f.calls.find((c) => c.startsWith(prefix))!,
      /Distinguish cause from correlation/,
      prefix
    );
  }
  assert.match(source.prompt, /Goal driver — Returning visitors/);
  assert.match(source.passes![0].focus, /Compare base rates/);
  assert.match(
    f.calls.find((p) => p.startsWith('Turn the finding'))!,
    /Reach new groups/
  );
  assert.match(
    f.calls.find((p) => p.startsWith('Investigate independently'))!,
    /Write the announcement/
  );
  assert.match(
    f.calls.find((p) => p.startsWith('Independently challenge'))!,
    /Minimize time to learn/
  );
  assert.match(
    f.calls.find((p) => p.startsWith('Turn the finding'))!,
    /Measure returning visitors/
  );
  const item = await f.get(goalActions[0].id);
  const plan = item.actionPlans![0];
  assert.equal(plan.alternatives?.length, 4);
  const draft = item.rounds[0].decision?.draft;
  assert.ok(draft?.text.includes('announcement'));
  assert.equal(draft.acceptedAt, undefined);
  assert.equal(item.rounds[0].decision?.planId, undefined);
  const launch = {
    action: 'supplyAction',
    planId: plan.id,
    nodeId: 'release',
    source: 'Owner record',
    note: 'Shared with a test cohort',
  };
  await f.send(item, launch, 409);
  await f.send(item, { action: 'handoff' }, 409);
  const accepted = await f.send(item, { action: 'acceptDraft', planId: plan.id });
  assert.equal(f.store.results().length, 0);
  await f.send(accepted, { action: 'acceptDraft', planId: plan.id }, 409);
  const launched = await f.send(accepted, launch);
  assert.equal(f.store.results().length, 0);
  const day = new Date().toISOString().slice(0, 10);
  const report = await f.app.inject({
    method: 'POST',
    url: '/api/actions/' + item.id + '/results',
    payload: {
      revision: launched.revision,
      planId: plan.id,
      start: day,
      end: day,
      source: 'Cohort report',
      evidence: 'Two visitors returned.',
      verdict: 'Inconclusive',
      conclusion: 'Too early to assess.',
    },
  });
  assert.equal(report.statusCode, 200, report.body);
  assert.equal(f.store.results()[0].observation.release?.workId, draft.id);
  const graph = await goalGraph(f);
  assert.deepEqual(graph.results, f.store.results());
  assert.equal(graph.results[0].actionId, graph.actions[0].id);
  assert.equal(graph.results[0].observation.planId, graph.actions[0].plans[0].id);
  assert.deepEqual(graph.results[0].window, { start: day, end: day });
  assert.equal(f.runs(), 0);
});

test('Discovery keeps independent leads and accepts a custom number of alternatives', async (t) => {
  const f = await fixture(t);
  for (const channel of ['referrals', 'organic search', 'newsletters', 'events']) {
    f.extraLeads.push({
      title: 'Measure ' + channel,
      kind: 'measure',
      source: 'S1',
      brief: 'Compare visits.',
      why: 'Identify the strongest channel.',
      disproof: 'Traffic is negligible.',
    });
  }
  await workflowCommand(f, { action: 'workflow', workflow: { ...goalWorkflows.Solutions, alternatives: 6 } });
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  assert.equal(f.store.suggestions().length, 4, state.message);
  const action = splitGoalItems(f.store.list()).goalActions[0];
  assert.equal((await f.get(action.id)).actionPlans![0].alternatives?.length, 6);
});

test('Workflow rejects unknown stages, invalid scope and invalid counts', async (t) => {
  const f = await fixture(t);
  for (const invalid of [
    { method: { secret: 'x' } },
    { method: { review: ' ' } },
    { workBudget: 0 },
    { workBudget: 9 },
    { workBudget: 1.5 },
    { scope: 'publish' },
    { alternatives: 0 },
    { alternatives: 2.5 },
    { entry: 'skip' },
    { approach: { name: ' ', methodology: 'Some method' } },
    { approach: { name: 'Test', methodology: ' ' } },
    { approach: { name: 'n'.repeat(61), methodology: 'Test' } },
    { approach: { name: 'Test', methodology: 'm'.repeat(501) } },
    { approach: { name: 'Test', methodology: 'Test', scope: 'software' } },
  ])
    await workflowCommand(
      f,
      { action: 'workflow', workflow: { ...goalWorkflows.Solutions, ...invalid } },
      400
    );
});

test('Open action space requires distinct mechanisms and ceiling bounds while allowing agent-chosen mediums', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const item = await actionFor(f, id);
  const plan = item.actionPlans![0];
  const payload = {
    rationale: plan.rationale ?? 'Compared distinct mechanisms against goal ceiling.',
    supporting: [],
    alternatives: plan.alternatives!,
    actions: [
      ...plan.actions,
      { ...plan.resultPlan, kind: 'observe', id: 'observe', dependsOn: ['release'] },
    ].map((a) => ({ ...a, read: null })),
  };
  const schema = actionSchema(plan);
  assert.equal(schema.safeParse(payload).success, true);
  const experiment = actionSchema({
    ...plan,
    workingModel: { assumption: 'Reach is scarce', sensitivity: 'Reconsider if reach is high' },
  });
  const instrumentation = payload.alternatives.map((a) => ({ ...a, impact: 'measurement' }));
  assert.equal(experiment.safeParse({ ...payload, alternatives: instrumentation }).success, false);
  instrumentation[0].impact = 'outcome';
  assert.equal(experiment.safeParse({ ...payload, alternatives: instrumentation }).success, true);
  const software = payload.alternatives.map((a) => ({ ...a, medium: 'software' }));
  assert.equal(schema.safeParse({ ...payload, alternatives: software }).success, true);
  assert.equal(
    schema.safeParse({
      ...payload,
      alternatives: payload.alternatives.map((a) => ({ ...a, mechanism: 'same' })),
    }).success,
    false
  );
  const codeOnly = actionSchema({ ...plan, workflow: { ...goalWorkflows.Solutions, scope: 'software' } });
  assert.equal(codeOnly.safeParse({ ...payload, alternatives: software }).success, true);
  assert.equal(codeOnly.safeParse(payload).success, false);
  const missingCeiling = payload.alternatives.map(({ ceiling: _, ...rest }) => rest);
  assert.equal(schema.safeParse({ ...payload, alternatives: missingCeiling }).success, false);
  await f.send(item, { action: 'acceptDraft', planId: plan.id }, 409);
});

test('Named approaches save the methodology and instructions without goal settings or write permissions', async (t) => {
  const f = await fixture(t);
  const library = async () => (await f.app.inject('/api/goal-approaches')).json();
  const approach = {
    name: 'Reach new audiences',
    methodology: 'Compare where to find the people most likely to return.',
  };
  const method = { options: 'Include one channel outside the product.' };
  const workflow = {
    ...goalWorkflows.Prototype,
    approach,
    method,
    focus: 'Local direction',
    scope: 'materials',
  };
  await workflowCommand(f, { action: 'workflow', workflow });
  assert.deepEqual(await library(), []);
  await workflowCommand(f, { action: 'workflow', workflow, saveApproach: true });
  const saved = [{ ...approach, method: { ...firstPrinciples, ...method } }];
  assert.deepEqual(await library(), saved);
  const stored = f.store.checks.list()[f.goal.id];
  assert.equal(stored.workflow?.focus, 'Local direction');
  for (const name of ['reach   NEW audiences', ' FIRST PRINCIPLES ', 'Hypothesis testing']) {
    await workflowCommand(
      f,
      {
        action: 'workflow',
        workflow: { ...goalWorkflows.Monitor, approach: { ...approach, name } },
        saveApproach: true,
      },
      409
    );
  }
  await workflowCommand(
    f,
    { action: 'workflow', workflow: goalWorkflows.Solutions, saveApproach: true },
    400
  );
  assert.deepEqual(f.store.checks.list()[f.goal.id], stored);
  assert.deepEqual(await library(), saved);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run', problemId: id });
  const state = await finishWorkflow(f);
  const cycle = state.cycles![0].workflow;
  assert.deepEqual(cycle.approach, approach);
  assert.deepEqual(cycle.method, saved[0].method);
  assert.equal(cycle.reviewed, 'approval');
  assert.equal(cycle.verified, 'recheck');
});

test('Decision log survives rechecks, version changes, dashboard rotation and repeated migration', async (t) => {
  const f = await fixture(t);
  const problemId = await workflowProblem(f);
  assert.equal((await f.app.inject('/api/goals/missing/graph')).statusCode, 404);
  for (let i = 0; i < 7; i++) {
    if (i === 2 || i === 4) {
      await workflowCommand(f, {
        action: 'workflow',
        workflow: {
          ...goalWorkflows.Solutions,
          focus: 'Goal-only focus ' + i,
          method: { investigation: 'Challenge the most expensive assumption.' },
        },
      });
    }
    await workflowCommand(f, { action: 'run', problemId });
    await finishWorkflow(f);
  }
  assert.equal(f.store.checks.list()[f.goal.id].cycles?.length, 6);
  const graph = await goalGraph(f);
  assert.equal(graph.runs?.length, 7);
  const oldest = graph.runs![6];
  const archived = (await f.app.inject('/api/goals/' + f.goal.id + '/graph?run=' + oldest.id)).json();
  assert.equal(archived.run.at, oldest.at);
  assert.equal(archived.run.problemId, problemId);
  assert.equal(archived.run.events.at(-1).stage, 'finish');
  assert.equal((await f.app.inject('/api/goals/' + f.goal.id + '/graph?run=missing')).json().run, undefined);
  assert.equal(graph.problems.length, 1);
  assert.equal(graph.problems[0].investigationIds.length, 7);
  assert.equal(graph.investigations.length, 7);
  assert.equal(graph.findings.length, 7);
  assert.equal(graph.decisions.length, 7);
  assert.equal(graph.approaches.length, 2);
  assert.equal(new Set(graph.decisions.map((d) => d.id)).size, 7);
  for (const [i, d] of graph.decisions.entries()) {
    assert.equal(d.problemId, problemId);
    assert.deepEqual(d.findingIds, [graph.findings[6 - i].id]);
    assert.equal(d.approachId === graph.decisions[0].approachId, i < 5);
  }
  assert.ok(!JSON.stringify(graph).includes('private command'));
  assert.ok(graph.findings.every((f) => f.evidence.length && f.evidence.every((e) => !('text' in e))));
  migrateGoalGraph(f.sql);
  migrateGoalGraph(f.sql);
  assert.deepEqual(await goalGraph(f), graph);
});

test('Graph reads pre-refactor action references and backfills only recorded decisions', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const action = await actionFor(f, id);
  const graph = await goalGraph(f);
  const chosen = graph.decisions.find((d) => d.actionId === action.id)!;
  assert.equal(chosen.kind, 'action_selection');
  assert.deepEqual(chosen.findingIds, graph.actions[0].plans[0].findingIds);
  assert.equal(chosen.findingIds.length, 1);

  f.sql
    .prepare("UPDATE investigations SET body=json_remove(body,'$.actionPlans[0].inputs') WHERE id=?")
    .run(action.id);
  f.sql.exec('DROP TABLE goal_decisions; DROP TABLE goal_approach_versions');
  const state = f.store.checks.list()[f.goal.id];
  const cycle = state.cycles![0];
  delete cycle.id;
  for (const d of cycle.decisions!) delete d.findingIds;
  state.cycles!.push({ ...cycle, at: '2025-01-01', decisions: undefined });
  f.sql.prepare('UPDATE goal_checks SET body=? WHERE goal=?').run(JSON.stringify(state), f.goal.id);
  migrateGoalGraph(f.sql);
  migrateGoalGraph(f.sql);
  const backfilled = await goalGraph(f);
  assert.deepEqual(backfilled.actions, graph.actions);
  assert.deepEqual(backfilled.findings, graph.findings);
  assert.equal(backfilled.decisions.length, graph.decisions.length);
  assert.ok(backfilled.decisions.every((d) => !d.findingIds.length));
  assert.deepEqual(backfilled.approaches, graph.approaches);
});

test('A goal run reconsiders after every move and prepares independent actions around an approval', async (t) => {
  const f = await fixture(t);
  const original = await workflowProblem(f);
  // This is deliberately not a measurement. A pending draft should block only itself.
  f.sql.prepare("UPDATE investigations SET body=json_set(body,'$.kind','diagnose') WHERE id=?").run(original);
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const first = await actionFor(f, original);
  f.extraLeads.push({
    title: 'Check the acquisition funnel',
    kind: 'diagnose',
    source: 'S1',
    brief: 'Inspect arrivals.',
    why: 'Test external demand.',
    disproof: 'Arrivals are growing.',
  });
  await f.app.inject({ method: 'POST', url: '/api/goals/' + f.goal.id + '/find-problems' });
  f.priorities.push('suggestion', 'design', 'suggestion', 'design');
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const cycle = state.cycles![0];
  assert.deepEqual(cycle.budget, { limit: 4, used: 4 }, state.message);
  assert.equal(cycle.stoppedBy, 'budget');
  assert.equal(cycle.rankings, undefined, 'omit the detailed comparisons from dashboard refreshes');
  const recorded = (await goalGraph(f)).run!;
  assert.equal(recorded.id, cycle.id);
  assert.equal(recorded.rankings?.length, 4);
  for (const entry of recorded.rankings!) {
    assert.ok(entry.agent?.provider);
    const chosen = entry.options[entry.selected!];
    assert.equal(chosen.title, cycle.decisions![entry.decisionIndex!].subject);
    assert.equal(chosen.effort, 'One short check');
    assert.equal(chosen.tradeoff, undefined);
    assert.ok(entry.finishedAt && entry.eventEnd! > entry.eventStart);
    assert.ok(entry.outcome?.problemId);
    assert.ok(entry.outcome?.detail);
  }
  assert.ok(recorded.rankings![0].options.some((o) => o.tradeoff === 'Slower feedback'));
  assert.ok(recorded.rankings![0].outcome?.findingId);
  assert.ok(recorded.rankings![1].outcome?.actionId);
  migrateGoalGraph(f.sql);
  assert.deepEqual((await goalGraph(f)).run, recorded);
  const steps = cycle.decisions!.filter((d) => d.kind === 'prioritize');
  assert.deepEqual(
    steps.map((d) => d.reason),
    ['Chosen suggestion', 'Chosen design', 'Chosen suggestion', 'Chosen design']
  );
  assert.equal(new Set(cycle.events.filter((e) => e.stage === 'design').map((e) => e.actionId)).size, 2);
  const { goalActions } = splitGoalItems(f.store.list());
  assert.equal(goalActions.length, 3);
  assert.equal(new Set(goalActions.map((a) => a.actionOrigin.problemId)).size, 3);
  assert.deepEqual(await f.get(first.id), first);
  const prompts = f.calls.filter((p) => p.startsWith('Choose the next move for this goal')).slice(-4);
  const stateAt = (i: number) => JSON.parse(prompts[i].split('\n').at(-1)!);
  assert.equal(stateAt(0).actions.length, 1);
  assert.equal(stateAt(2).actions.length, 2);
  assert.ok(stateAt(3).questions.some((q: { finding: string }) => q.finding.length));
  assert.equal(f.runs(), 0);
});

test('Goal ranking accepts only current options and respects an explicit stop and owner cancellation', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  const release = f.holdNextCompletion();
  f.priorities.push('investigate', 'stop');
  await workflowCommand(f, { action: 'run' });
  const choosing = (await goalGraph(f)).run!;
  assert.ok(choosing.rankings![0].options.length);
  assert.equal(choosing.rankings![0].decisionIndex, undefined);
  assert.equal(choosing.budget!.used, 0);
  f.sql
    .prepare(
      "UPDATE investigations SET body=json_set(body,'$.revision',9,'$.title','New question') WHERE id=?"
    )
    .run(id);
  await release();
  const state = await finishWorkflow(f);
  assert.equal(state.cycles![0].stoppedBy, 'agent', state.message);
  assert.equal(state.cycles![0].budget!.used, 0);
  assert.equal(state.message, 'Wait for launch data.');
  const ranks = (await goalGraph(f)).run!.rankings!;
  assert.equal(ranks.length, 2);
  assert.equal(ranks[0].superseded, true);
  assert.equal(ranks[0].selected, undefined);
  assert.equal(ranks[1].selected, undefined);
  assert.equal(ranks[1].options[0].tradeoff, 'Slower feedback');
  assert.equal(ranks[1].options[0].title, 'New question');
  assert.equal((await f.get(id)).passes, undefined);
  const releaseAgain = f.holdNextCompletion();
  await workflowCommand(f, { action: 'run' });
  await workflowCommand(f, { action: 'stop' });
  await releaseAgain();
  assert.equal((await finishWorkflow(f)).cycles![0].stoppedBy, 'owner');
  assert.equal((await f.get(id)).passes, undefined);
  f.priorities.push('release', 'release');
  await workflowCommand(f, { action: 'run' });
  const failed = await finishWorkflow(f);
  assert.equal(failed.cycles![0].stoppedBy, 'error');
  assert.equal(failed.cycles![0].budget!.used, 0);
  assert.equal((await f.get(id)).passes, undefined);
});

test('A scheduled follow-up corrects failed checks once, reviews the latest attempt and preserves release gates', async (t) => {
  const repo = tracked(t);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'base'], {
    cwd: repo,
  });
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-revise-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(t, repo, join(dir, 'work'));
  const id = await workflowProblem(f);
  f.break('whitespace');
  await workflowCommand(f, {
    action: 'workflow',
    workflow: { ...goalWorkflows.Prototype, discover: false, workBudget: 2 },
  });
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const first = await actionFor(f, id);
  const planId = first.rounds.at(-1)!.decision!.planId!;
  assert.equal(f.store.read(planId).attempts[0].evaluations?.[0].checks[0].status, 'fail');
  assert.equal((await goalGraph(f)).run!.rankings!.at(-1)!.outcome?.status, 'failed');
  f.break('');
  f.priorities.push('revise');
  await workflowCommand(f, { action: 'schedule', cadence: 'daily' });
  f.sql.prepare("UPDATE goal_checks SET body=json_set(body,'$.nextAt','2000-01-01')").run();
  f.store.checks.tick();
  const revised = await finishWorkflow(f);
  const work = f.store.read(planId);
  assert.equal(work.attempts.length, 2, revised.message);
  assert.equal((await goalGraph(f)).run!.rankings![0].outcome?.status, 'review');
  assert.equal(work.attempts[1].review?.summary, 'Prototype verified', revised.message);
  assert.equal(work.attempts[1].automaticRevision, true);
  assert.equal(work.acceptedAt, undefined);
  // Simulate a finished implementation that was interrupted before review.
  f.sql.prepare("UPDATE problems SET body=json_remove(body,'$.attempts[1].review') WHERE id=?").run(planId);
  f.priorities.push('evaluate');
  await workflowCommand(f, { action: 'run' });
  const resumed = await finishWorkflow(f);
  assert.equal(f.store.read(planId).attempts[1].review?.summary, 'Prototype verified', resumed.message);
  assert.equal(f.runs(), 2);
  assert.equal(f.store.read(planId).acceptedAt, undefined);
  assert.equal((await goalGraph(f)).results.length, 0);
  await workflowCommand(f, { action: 'run' });
  const stopped = await finishWorkflow(f);
  assert.equal(stopped.cycles![0].stoppedBy, 'waiting');
  assert.equal(stopped.cycles![0].budget!.used, 0);
});

test('A failed approach can be replaced without changing the failed action or retrying it', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  f.break('planner');
  await workflowCommand(f, { action: 'workflow', workflow: { ...goalWorkflows.Solutions, workBudget: 2 } });
  await workflowCommand(f, { action: 'run' });
  await finishWorkflow(f);
  const failed = await actionFor(f, id);
  f.break('');
  f.priorities.push('replace', 'suggestion');
  await workflowCommand(f, { action: 'run' });
  const outcome = await finishWorkflow(f);
  const steps = outcome.cycles![0].decisions!.filter((d) => d.move);
  assert.deepEqual(
    steps.map((d) => d.move),
    ['replace', 'suggestion'],
    outcome.message
  );
  assert.equal(steps[0].actionId, failed.id);
  assert.deepEqual(await f.get(failed.id), failed);
  assert.match(f.calls.find((p) => p.startsWith('Find the highest-value'))!, /"replacing":.*Chosen replace/);
  const prompt = f.calls.filter((p) => p.startsWith('Choose the next move for this goal')).at(-1)!;
  const options = JSON.parse(prompt.split('\n').at(-1)!).choices;
  assert.deepEqual(
    options.map((o: { kind: string }) => o.kind),
    ['suggestion']
  );
  assert.equal(f.verifiers.length, 2);
});

test('A failed design consumes one move and leaves independent work available', async (t) => {
  const f = await fixture(t);
  const id = await workflowProblem(f);
  f.break('planner');
  await workflowCommand(f, { action: 'workflow', workflow: { ...goalWorkflows.Solutions, workBudget: 3 } });
  f.priorities.push('investigate', 'design', 'discover');
  await workflowCommand(f, { action: 'run' });
  const state = await finishWorkflow(f);
  const cycle = state.cycles![0];
  assert.equal(cycle.stoppedBy, 'budget', state.message);
  assert.equal(cycle.budget!.used, 3);
  const ranks = (await goalGraph(f)).run!.rankings!;
  assert.equal(ranks[1].outcome?.status, 'failed');
  assert.equal(ranks[2].outcome?.ideas?.length, 1);
  assert.deepEqual(
    cycle.decisions!.flatMap((d) => (d.move ? [d.move] : [])),
    ['investigate', 'design', 'discover']
  );
  assert.equal((await actionFor(f, id)).actionPlans![0].status, 'failed');
  assert.equal(f.store.suggestions(f.goal.id).length, 1);
  assert.equal(f.calls.filter((p) => p.startsWith('Turn the finding')).length, 1);
});
