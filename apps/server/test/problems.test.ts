import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { GitService } from '../src/git/gitService.js';
import type { RodeoDb } from '../src/db/database.js';
import { registerProblemRoutes } from '../src/problemRoutes.js';
import { planSchema, supervise, supervisorDraft } from '../src/services/problemSupervisor.js';
import { compareDesigns } from '../src/services/designComparison.js';
import { proposalStream } from '../src/services/upgradeStream.js';
import type { ExecutionPlan, SoloSession, ProblemStreamEvent, UpgradeActivity } from '@rodeo/protocol';

const plan = {
  title: 'Compare signups',
  objective: 'Compare matching days',
  approaches: [
    { name: 'Wait', tradeoff: 'Late report' },
    { name: 'Shared days', tradeoff: 'Partial data' },
  ],
  steps: [{ title: 'Compare', deliverable: 'Date filter' }],
  criteria: ['Match dates', 'Preserve zero'],
};
const good = {
  summary: 'Dates align',
  checks: [
    { status: 'pass', evidence: 'Matching days in fixture' },
    { status: 'pass', evidence: 'Zero fixture preserved' },
  ],
  nextStep: '',
};
const start = { action: 'start', provider: 'codex', approach: 1, direction: '' };

async function setup(t: TestContext, compare = false) {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-problem-'));
  const worktreePath = join(dir, 'work');
  const repo = join(dir, 'project');
  const git = new GitService();
  const sql = new DatabaseSync(':memory:');
  const app = Fastify();
  t.after(async () => {
    await app.close();
    sql.close();
    rmSync(dir, { recursive: true, force: true });
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'README.md'), 'Only compare covered dates.');
  writeFileSync(
    join(repo, 'Makefile'),
    'agent-test:\n\t@echo measured\n\t@echo PASSWORD=secret\n\t@test -f success\ncheck-dirty:\n\t@touch dirty\n'
  );
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({ scripts: { 'test:dates': 'echo ok', release: 'echo nope' } })
  );
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'base'], {
    cwd: repo,
  });
  git.provisionWorktree = () => {
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'problem', worktreePath, 'HEAD'], { cwd: repo });
    return { worktreePath, repoPath: repo, branchName: 'problem', baseBranch: 'main', isolated: true };
  };
  const project = {
    kind: 'project',
    id: 'example',
    values: { name: 'Example', repos: [repo], primaryRepo: repo, dataSources: [] },
  };
  const sessions = new Map<string, SoloSession>();
  const db = {
    db: sql,
    versions: { read: () => new Map([['project:example', project]]) },
    getProject: () => project.values,
    getSolo: (id: string) => sessions.get(id),
    getRun: (id: string) => ({ id: 'run-' + id }),
  } as unknown as RodeoDb;
  const requests: string[] = [];
  const prompts: string[] = [];
  let answer: unknown = plan;
  const store = registerProblemRoutes(
    app,
    db,
    git,
    {
      async dispatchSolo(params) {
        assert.equal(params.preparedWorktree?.worktreePath, worktreePath);
        prompts.push(params.prompt);
        const solo = {
          id: 's' + prompts.length,
          provider: params.provider,
          status: 'running',
          messages: [{ provider: params.provider, text: 'Checked coverage.' }],
        } as SoloSession;
        sessions.set(solo.id, solo);
        return solo;
      },
    },
    () => {},
    async (request) => {
      requests.push(request);
      if (request.startsWith('Independently propose')) return designA;
      if (request.startsWith('Review two anonymous')) return assessment;
      return answer;
    },
    async (request) => {
      requests.push(request);
      return designB;
    }
  );
  let path = '/api/problems';
  async function post(payload: Record<string, unknown>, status = 200) {
    const res = await app.inject({ url: path, method: 'POST', payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json() as ExecutionPlan;
  }
  const p = await post({ projectId: 'example', prompt: 'Compare signups', compare });
  path += '/' + p.id;
  return {
    post,
    app,
    path,
    stream: async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/problems',
        headers: { accept: 'application/x-ndjson' },
        payload: { projectId: 'example', prompt: 'Compare matching days' },
      });
      assert.match(String(response.headers['content-type']), /ndjson/);
      return response.body
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as ProblemStreamEvent);
    },
    store,
    requests,
    prompts,
    git,
    sessions,
    worktreePath,
    answer: (value: unknown) => {
      answer = value;
    },
    get: async () => (await app.inject({ url: path })).json() as ExecutionPlan,
  };
}

test('handoff preserves the worktree, review criteria and previous result through acceptance', async (t) => {
  const f = await setup(t);
  assert.match(f.requests[0], /Only compare covered dates/);
  assert.equal(f.prompts.length, 0);
  await f.post({ ...start, approach: 2, revision: 1 }, 400);
  const first = await f.post({ ...start, revision: 1 });
  assert.equal(first.status, 'running');
  assert.match(f.prompts[0], /Shared days/);
  await f.post({ ...start, revision: 1 }, 409);
  await f.post({ action: 'review', revision: 2 }, 409);
  f.sessions.get('s1')!.status = 'ready';
  mkdirSync(join(f.worktreePath, 'src'));
  writeFileSync(join(f.worktreePath, 'src/days.ts'), 'const zero = 0;\nconst password = "sensitive";');
  writeFileSync(join(f.worktreePath, '.env'), 'DO_NOT_SHARE');
  await f.post({ ...start, revision: 2 }, 409);
  f.answer({ ...good, checks: [] });
  await f.post({ action: 'review', revision: 2 }, 422);
  assert.equal((await f.get()).revision, 2);
  assert.match(f.requests[1], /const zero/);
  assert.doesNotMatch(f.requests[1], /sensitive|DO_NOT_SHARE/);
  f.answer({
    ...good,
    checks: [{ status: 'unknown', evidence: 'No date fixture' }, good.checks[1]],
    nextStep: 'Add a date fixture',
  });
  const reviewed = await f.post({ action: 'review', revision: 2 });
  assert.equal(reviewed.attempts[0].review?.partial, true);
  await f.post({ action: 'accept', revision: 3 }, 409);
  await f.post({ ...start, provider: 'agy', direction: 'Use UTC', revision: 3 });
  assert.match(f.prompts[1], /Add a date fixture/);
  assert.match(f.prompts[1], /Use UTC/);
  f.sessions.get('s2')!.status = 'ready';
  f.answer(good);
  await f.post({ action: 'review', revision: 4 });
  writeFileSync(join(f.worktreePath, 'src/days.ts'), 'const zero = 42;');
  await f.post({ action: 'accept', revision: 5 }, 409);
  await f.post({ action: 'review', revision: 5 });
  await f.post({ action: 'accept', revision: 6 });
  const final = await f.get();
  assert.ok(final.acceptedAt);
  assert.equal(final.attempts[0].review?.checks[0].status, 'unknown');
  assert.equal(final.attempts[1].provider, 'agy');
  assert.equal(final.attempts[1].earlierReviews?.length, 1);
  assert.equal(f.store.list()[0].acceptedAt, final.acceptedAt);
  await f.post({ ...start, revision: 7 }, 409);
});

test('never runs in-place when isolation fails and never launches a duplicate', async (t) => {
  const f = await setup(t);
  const provision = f.git.provisionWorktree;
  f.git.provisionWorktree = (repoPath) => ({
    repoPath,
    worktreePath: repoPath,
    branchName: 'main',
    baseBranch: 'main',
    isolated: false,
  });
  await f.post({ ...start, revision: 1 }, 409);
  assert.equal(f.prompts.length, 0);
  f.git.provisionWorktree = provision;
  await f.post({ ...start, revision: 1 });
  f.sessions.get('s1')!.status = 'error';
  await f.post({ ...start, revision: 2 });
  assert.equal(f.prompts.length, 2);
  assert.equal((await f.get()).attempts.length, 2);
});

test('supervisor previews only public fields, accepts only terminal structured output and shows usage', () => {
  const events: Omit<UpgradeActivity, 'elapsedMs'>[] = [];
  const stream = proposalStream((e) => events.push(e), supervisorDraft);
  const emit = (event: object) => stream.line(JSON.stringify({ type: 'stream_event', event }));
  emit({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: 'PRIVATE' },
  });
  emit({
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '{"title":"PRIVATE"}' },
  });
  emit({ type: 'content_block_start', index: 2, content_block: { name: 'StructuredOutput' } });
  emit({
    type: 'content_block_delta',
    index: 2,
    delta: { type: 'input_json_delta', partial_json: '{"title":"Compare sig' },
  });
  assert.match(events.at(-1)?.detail ?? '', /Compare sig/);
  assert.equal(stream.finish(''), undefined);
  stream.line(
    JSON.stringify({
      type: 'result',
      result: 'PRIVATE',
      structured_output: plan,
      usage: { input_tokens: 5, output_tokens: 12 },
    })
  );
  assert.deepEqual(JSON.parse(stream.finish('')!), plan);
  assert.equal(events[1].key, events[2].key);
  assert.match(events[2].detail!, /Preserve zero/);
  assert.match(events[3].title, /12 output tokens/);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
  assert.match(supervisorDraft(JSON.stringify(good)), /Zero fixture preserved/);
});

test('supervisor repairs invalid fields once and never retries an authentication failure', async () => {
  let calls = 0;
  const result = await supervise(
    async (prompt, _, schema) => {
      calls++;
      assert.match(JSON.stringify(schema), /criteria/);
      if (calls === 1) return { ...plan, steps: [] };
      assert.match(prompt, /steps/);
      return plan;
    },
    planSchema,
    'Compare matching days',
    () => {},
    'plan'
  );
  assert.equal(calls, 2);
  assert.deepEqual(result, plan);
  const stream = proposalStream(() => {}, supervisorDraft);
  stream.line(JSON.stringify({ type: 'result', is_error: true, result: '401 unauthorized PRIVATE' }));
  assert.match(stream.failure()!, /sign in/);
  assert.doesNotMatch(stream.failure()!, /PRIVATE/);
  await assert.rejects(
    supervise(
      async () => {
        calls++;
        throw Object.assign(new Error(stream.failure()), { statusCode: 502 });
      },
      planSchema,
      'test',
      () => {},
      'plan'
    ),
    /sign in/
  );
  assert.equal(calls, 3);
});

test('stream reports context and validation before saving, keeps failed drafts out of Problems', async (t) => {
  const f = await setup(t);
  const frames = await f.stream();
  assert.equal(frames[0].type, 'activity');
  const final = frames.at(-1);
  assert.ok(final?.type === 'problem');
  assert.ok(final.problem.planActivity?.some((event) => event.detail?.includes('README.md')));
  assert.equal(final.problem.planActivity?.at(-1)?.kind, 'complete');
  assert.equal(f.store.list().length, 2);
  f.answer({ title: 'incomplete' });
  const failed = await f.stream();
  assert.equal(failed.at(-1)?.type, 'error');
  assert.equal(
    failed.filter((frame) => frame.type === 'activity' && frame.event.kind === 'warning').length,
    2
  );
  assert.equal(f.store.list().length, 2);
  assert.equal(f.prompts.length, 0);
});

const designA = {
  name: 'Filter first',
  tradeoff: 'Less coverage',
  steps: [{ title: 'Filter', deliverable: 'Compute the date intersection' }],
};
const designB = {
  name: 'Delay report',
  tradeoff: 'Higher latency',
  steps: [{ title: 'Wait', deliverable: 'Wait for a complete week' }],
};
const assessment = {
  assessments: [
    { preference: 'A', reason: 'Better alignment' },
    { preference: 'tie', reason: 'Both retain true zeros' },
  ],
  recommendation: 'combined',
  rationale: 'Align now and replace with a final report.',
  combined: {
    name: 'Two phases',
    tradeoff: 'Extra refresh',
    steps: [{ title: 'Reconcile', deliverable: 'Schedule a reconciliation' }],
    fromA: 'Use the overlap',
    fromB: 'Finalize later',
    resolution: 'Label the first report provisional',
  },
};

test('a comparison on an existing plan keeps the original options and sends only the selected steps', async (t) => {
  const f = await setup(t);
  const compared = await f.post({ action: 'compare', revision: 1 });
  assert.equal(compared.revision, 2);
  assert.equal(compared.attempts.length, 0);
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(compared.plan.criteria, plan.criteria);
  assert.deepEqual(
    compared.plan.approaches.slice(3).map((o) => o.name),
    plan.approaches.map((o) => o.name)
  );
  assert.deepEqual(compared.plan.approaches[3].steps, plan.steps);
  assert.equal(compared.plan.comparison?.recommendation, 'combined');
  assert.equal(compared.plan.comparison?.activity?.at(-1)?.kind, 'complete');
  assert.equal(f.requests[1], f.requests[2]);
  assert.doesNotMatch(f.requests[1], /Partial data|Late report/);
  assert.doesNotMatch(f.requests[3], /Claude|Codex/);
  await f.post({ action: 'compare', revision: 2 }, 409);
  await f.post({ ...start, revision: 2, approach: 2 });
  assert.match(f.prompts[0], /Schedule a reconciliation/);
  assert.match(f.prompts[0], /Label the first report provisional/);
  assert.doesNotMatch(f.prompts[0], /Wait for a complete week|Date filter/);
});

test('new multi-agent problem preserves the mapping between anonymous labels and authors', async (t) => {
  const f = await setup(t, true);
  const { plan: p } = await f.get();
  assert.equal(p.approaches.length, 3);
  assert.equal(new Set(Object.values(p.comparison!.authors)).size, 2);
  assert.equal(p.comparison!.assessments[1].preference, 'tie');
  const selected = p.comparison!.authors.A === 'codex' ? 0 : 1;
  await f.post({ ...start, revision: 1, approach: selected });
  assert.match(f.prompts[0], /Wait for a complete week/);
  assert.doesNotMatch(f.prompts[0], /Schedule a reconciliation|Compute the date intersection/);
  await f.post({ action: 'compare', revision: 2 }, 409);
});

test('review may pick one winner without a combination and requires two valid independent designs', async () => {
  let reviews = 0;
  const designers = {
    claude: async (prompt: string) => {
      if (prompt.startsWith('Independently propose')) return designA;
      reviews++;
      return { ...assessment, recommendation: 'B', combined: null };
    },
    codex: async () => designB,
  };
  const winner = await compareDesigns(plan, 'sample', designers, () => {});
  assert.equal(winner.approaches.length, 2);
  assert.equal(winner.comparison!.recommendation, 'B');
  assert.deepEqual(winner.steps, winner.approaches[1].steps);
  assert.equal(reviews, 1);
  await assert.rejects(
    compareDesigns(
      plan,
      'sample',
      {
        ...designers,
        codex: async () => {
          throw new Error('Unavailable');
        },
      },
      () => {}
    ),
    /Unavailable/
  );
  assert.equal(reviews, 1);
});

test('locks checks before dispatch and keeps independent evidence separate from review and real outcomes', async (t) => {
  const f = await setup(t);
  const { contract, availableChecks } = await f.get();
  assert.ok(contract);
  assert.ok(availableChecks?.includes('make agent-test'));
  assert.ok(availableChecks?.includes('npm run test:dates'));
  assert.ok(!availableChecks?.includes('npm run release'));
  contract.rules[0].checks = ['npm run release'];
  await f.post({ ...start, revision: 1, contract }, 400);
  contract.rules[0].checks = ['make agent-test'];
  contract.rules[1] = { stage: 'observe', checks: [] };
  await f.post({ ...start, revision: 1, contract });
  f.sessions.get('s1')!.status = 'ready';
  f.answer(good);
  await f.post({ action: 'review', revision: 2 }, 409);
  const failed = await f.post({ action: 'verify', revision: 2 });
  const check = failed.attempts[0].evaluations![0].checks[0];
  assert.equal(check.status, 'fail');
  assert.match(check.output, /measured/);
  assert.doesNotMatch(check.output, /secret/);
  await f.post({ action: 'review', revision: 3 }, 409);
  await f.post({ ...start, revision: 3, contract }, 409);
  writeFileSync(join(f.worktreePath, 'success'), 'pass');
  const verified = await f.post({ action: 'verify', revision: 3 });
  const proof = verified.attempts[0].evaluations![1];
  assert.equal(proof.checks[0].status, 'pass');
  assert.equal(proof.checks[0].exitCode, 0);
  const reviewed = await f.post({ action: 'review', revision: 4 });
  assert.equal(reviewed.attempts[0].review?.evaluationId, proof.id);
  assert.equal(reviewed.attempts[0].review?.checks[1].status, 'unknown');
  assert.match(f.requests.at(-1)!, /measured/);
  await f.post({ action: 'accept', revision: 5 }, 409);
  const observe = {
    action: 'observe',
    criterion: 1,
    source: 'report 45',
    evidence: 'zero preserved in 500 samples',
    status: 'pass',
  };
  await f.post({ ...observe, criterion: 0, revision: 5 }, 400);
  await f.post({ ...observe, revision: 5, status: 'fail' }, 200);
  await f.post({ action: 'accept', revision: 6 }, 409);
  await f.post({ ...observe, revision: 6 });
  writeFileSync(join(f.worktreePath, 'success'), 'changed');
  assert.equal((await f.get()).evidenceStale, true);
  await f.post({ action: 'accept', revision: 7 }, 409);
  await f.post({ action: 'review', revision: 7 }, 409);
  const rerun = await f.post({ action: 'verify', revision: 7 });
  assert.ok(!rerun.attempts[0].review);
  assert.equal(rerun.attempts[0].earlierReviews?.length, 1);
  await f.post({ action: 'review', revision: 8 });
  await f.post({ action: 'accept', revision: 9 }, 409);
  await f.post({ ...observe, revision: 9 });
  assert.ok((await f.post({ action: 'accept', revision: 10 })).acceptedAt);
});

test('rejects changed check definitions and invalidates a pass if the test changes the candidate', async (t) => {
  const f = await setup(t);
  const { contract } = await f.get();
  contract!.rules[0].checks = ['make check-dirty'];
  contract!.rules[1].checks = ['make check-dirty'];
  await f.post({ ...start, revision: 1, contract });
  f.sessions.get('s1')!.status = 'ready';
  const first = await f.post({ action: 'verify', revision: 2 });
  assert.equal(first.attempts[0].evaluations![0].checks.length, 1);
  assert.equal(first.attempts[0].evaluations![0].invalidated, true);
  await f.post({ action: 'review', revision: 3 }, 409);
  writeFileSync(join(f.worktreePath, 'Makefile'), 'check-dirty:\n\t@echo fake\n');
  const blocked = await f.post({ action: 'verify', revision: 3 });
  assert.equal(blocked.attempts[0].evaluations![1].checks[0].status, 'unknown');
  await f.post({ ...start, revision: 4 });
  assert.match(f.prompts[1], /check definition changed/);
});

test('matches committed commands in the brief and separates outcome evidence from tests', async (t) => {
  const f = await setup(t);
  const problem = await f.get();
  const { evaluationDraft } = await import('../src/services/problemEvaluation.js');
  const { contract } = evaluationDraft(problem.repo, [
    'All coverage tests in make agent-test pass.',
    'Run npm run test:dates before approval.',
    'After rollout, compare two weeks of traffic.',
    'Run npm run test:dates-extra only.',
  ]);
  assert.deepEqual(contract?.rules, [
    { stage: 'review', checks: ['make agent-test'] },
    { stage: 'review', checks: ['npm run test:dates'] },
    { stage: 'observe', checks: [] },
    { stage: 'review', checks: [] },
  ]);
  await f.post(
    { ...start, revision: 1, contract: { ...problem.contract, baseCommit: '0'.repeat(40) } },
    409
  );
  assert.equal(f.prompts.length, 0);
});

test('work plan trash guards active agents and retains attempts and sessions on restore', async (t) => {
  const f = await setup(t);
  const first = await f.post({ ...start, revision: 1 });
  const url = f.path + '?revision=' + first.revision;
  const remove = () => f.app.inject({ method: 'DELETE', url });
  assert.equal((await remove()).statusCode, 409);
  const session = f.sessions.get(first.attempts[0].sessionId)!;
  session.status = 'idle';
  assert.equal((await remove()).statusCode, 200);
  assert.equal(f.store.list().length, 0);
  assert.equal(f.sessions.size, 1);
  const deleted = f.store.trash()[0];
  assert.equal(deleted.collection, 'problems');
  assert.equal(
    (await f.app.inject({ method: 'POST', url: f.path + '/restore?revision=' + deleted.revision }))
      .statusCode,
    200
  );
  const restored = await f.get();
  assert.deepEqual(restored.attempts, first.attempts);
  assert.equal(restored.status, 'idle');
  assert.equal((await remove()).statusCode, 409);
  assert.deepEqual(f.store.trash(), []);
});
