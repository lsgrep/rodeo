import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import {
  initialAgents,
  type Goal,
  type GoalPartsCommand,
  type GoalPartsView,
  type Investigator,
} from '@rodeo/protocol';
import type { CommandRun, PartAgents } from '../src/goals/parts/agents.js';
import type { ProbeAnswer, SplitAnswer } from '../src/goals/parts/plan.js';
import type { PartEvent, PartRules } from '../src/goals/parts/record.js';
import type { RodeoDb } from '../src/db/database.js';

// A conference built in six parts by scripted agents. Git, the record, the
// checks that are commands and the HTTP routes are the real ones.

export const home = process.env.PARTS_HOME ?? realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-parts-test-')));
Object.assign(process.env, {
  RODEO_SEEDS_PATH: join(import.meta.dirname, 'fixtures/seeds.json'),
  ...{ HOME: home, RODEO_DATA_DIR: join(home, 'data') },
  ...{ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});
const { GitService } = await import('../src/git/gitService.js');
const { registerGoalParts } = await import('../src/goals/parts/index.js');

export interface Call {
  agent: Investigator;
  kind: 'split' | 'review' | 'probe' | 'work' | 'integrate' | 'check';
  // The part's title, or the goal's for work on the whole.
  title: string;
  // How many turns of this kind the part has had, this one included.
  n: number;
  prompt: string;
  dir: string;
  signal: AbortSignal;
  progress: (headline: string) => void;
}
type Turn = Pick<Call, 'prompt' | 'dir' | 'signal' | 'progress'>;
interface Verdict {
  status?: 'pass' | 'fail' | 'unknown';
  evidence?: string;
  blame?: { part: string; text: string }[];
}
export interface Script {
  connected?: Investigator[];
  probe?: (call: Call) => ProbeAnswer | Promise<ProbeAnswer>;
  split?: (call: Call) => SplitAnswer;
  review?: (call: Call) => { ok: boolean; findings: string };
  build?: (call: Call, write: (file: string, text: string) => void) => string | void | Promise<string | void>;
  judge?: (call: Call) => Verdict | void | Promise<Verdict | void>;
}

const part = (id: string, needs: string[] = []) => ({
  id,
  title: id[0].toUpperCase() + id.slice(1),
  promise: `The ${id} are ready in ${id}/result.`,
  needs,
  paths: [id + '/'],
  checks: [{ text: `The ${id} are written down.`, command: `test -s ${id}/result` }],
});
export const conferencePlan: SplitAnswer = {
  question: null,
  summary: 'Food and tickets do not know about each other.',
  keep: [],
  parts: [
    part('budget'),
    part('venue'),
    part('tickets', ['budget']),
    part('talks', ['venue']),
    part('food', ['budget', 'venue']),
    part('badges', ['tickets', 'talks']),
  ],
  fits: [
    {
      text: 'Lunches match the tickets sold.',
      command: 'test "$(cat food/lunches)" = "$(cat tickets/sold)" || { cat food/lunches tickets/sold; exit 1; }',
      between: ['food', 'tickets'],
    },
  ],
};

// Tickets sold 600. Food plans what its script says.
export function buildConference(call: Call, write: (file: string, text: string) => void, lunches = 600) {
  const id = call.title.toLowerCase();
  write(id + '/result', `${call.title}, try ${call.n}\n`);
  if (id === 'tickets') write('tickets/sold', '600\n');
  if (id === 'food') write('food/lunches', lunches + '\n');
  return `${call.title} are done.`;
}

const between = (text: string, start: string) => text.split(start + '\n')[1]?.split('\n')[0];

function scripted(script: Script, calls: Call[]): PartAgents {
  const note = (agent: Investigator, kind: Call['kind'], title: string, turn: Turn) => {
    const n = calls.filter((call) => call.kind === kind && call.title === title).length + 1;
    const { prompt, dir, signal, progress } = turn;
    const call: Call = { agent, kind, title, n, prompt, dir, signal, progress };
    calls.push(call);
    return call;
  };
  async function answer(agent: Investigator, action: string, turn: Turn) {
    const title =
      between(turn.prompt, 'What has to be delivered:') ??
      between(turn.prompt, 'It has to deliver:') ??
      between(turn.prompt, 'Claim / premise to test:') ??
      'Whole';
    if (action === 'probe') {
      const call = note(agent, 'probe', title, turn);
      return (
        (await script.probe?.(call)) ?? {
          verdict: 'verified',
          report: 'Confirmed premise from workspace evidence.',
        }
      );
    }
    if (action === 'split') {
      const call = note(agent, 'split', title, turn);
      return script.split?.(call) ?? conferencePlan;
    }
    if (action === 'split review') {
      const call = note(agent, 'review', title, turn);
      return script.review?.(call) ?? { ok: true, findings: 'The promises add up.' };
    }
    const call = note(agent, 'check', title, turn);
    const { status = 'pass', evidence = 'I opened every file.', blame = [] } = (await script.judge?.(call)) ?? {};
    const asked = turn.prompt.split('Judge each of these:\n')[1].split('\n\n')[0];
    const ids = asked.split('\n').map((line) => /^- ([\w-]+): /.exec(line)?.[1]);
    return { checks: ids.filter(Boolean).map((id) => ({ id, status, evidence })), blame };
  }
  return {
    connected: () => script.connected ?? ['claude', 'codex', 'agy'],
    taken: () => false,
    async ask(agent, { schema, action, ...turn }) {
      await delay(1);
      const result = await answer(agent, action, turn);
      turn.signal.throwIfAborted();
      const parsed = schema.safeParse(result);
      if (!parsed.success) throw Error(parsed.error.issues.map((issue: { message: string }) => issue.message).join(' '));
      return parsed.data;
    },
    async build(agent, turn) {
      await delay(1);
      const call = note(agent, 'work', between(turn.prompt, 'Your part has to deliver:'), turn);
      const write = (file: string, text: string) => {
        mkdirSync(dirname(join(turn.dir, file)), { recursive: true });
        writeFileSync(join(turn.dir, file), text);
      };
      const said = await (script.build ?? ((c, w) => buildConference(c, w)))(call, write);
      turn.signal.throwIfAborted();
      return said || 'Done.';
    },
    async run(dir, commands) {
      return commands.map((command): CommandRun => {
        const { status, stdout, stderr } = spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8' });
        return { status: status === 0 ? 'pass' : 'fail', output: stdout + stderr, exitCode: status, setup: false };
      });
    },
  };
}

// A slow computer is not a failure, so wait for the thing itself.
export async function eventually(what: string, met: () => boolean, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; !met(); await delay(10))
    if (Date.now() > end) throw Error(`Never happened: ${what}`);
}

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

export function makeProject(name: string) {
  const repo = join(home, name);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Owner');
  git(repo, 'config', 'user.email', 'owner@example.org');
  writeFileSync(join(repo, 'README.md'), 'Conference\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Start');
  return repo;
}

interface Options extends Script {
  name: string;
  repo?: string;
  limit?: number;
  rules?: PartRules;
  restMs?: number;
}

// One Rodeo with one goal. Opening the same name again is a restart.
export async function open({ name, repo, limit = 60, rules, restMs, ...script }: Options) {
  mkdirSync(join(home, 'data'), { recursive: true });
  const sql = new DatabaseSync(join(home, name + '.db'));
  const goal = { id: 'goal-' + name, projectId: 'p', title: 'Conference', status: 'active' } as Goal;
  const db = {
    db: sql,
    getGoal: (id: string) => (id === goal.id ? goal : undefined),
    getProject: () => (repo ? { primaryRepo: repo } : undefined),
    versions: { agents: () => initialAgents },
  } as unknown as RodeoDb;
  const calls: Call[] = [];
  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, { agents: scripted(script, calls), rules, restMs });
  const url = '/api/goals/' + goal.id + '/parts';

  async function view(): Promise<GoalPartsView> {
    const response = await app.inject({ url });
    if (response.statusCode !== 200) throw Error(response.body);
    return response.json();
  }
  async function send(command: GoalPartsCommand) {
    const response = await app.inject({ method: 'POST', url, payload: command });
    return { status: response.statusCode, body: response.json() as GoalPartsView & { message?: string } };
  }
  async function until(what: string, met: (now: GoalPartsView) => boolean, seconds = 20) {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const now = await view();
      if (met(now)) return now;
      if (Date.now() > end) {
        const states = [now.whole, ...now.parts].map((p) => `${p.id}: ${p.state} ${p.question?.text ?? ''}`);
        throw Error(`Never got to “${what}”. Status ${now.status}.\n${states.join('\n')}`);
      }
      await delay(10);
    }
  }
  return {
    ...{ goal, calls, parts, view, send, until, app },
    log: (): PartEvent[] =>
      sql
        .prepare('SELECT body FROM goal_part_events WHERE goal = ? ORDER BY seq')
        .all(goal.id)
        .map((row) => JSON.parse(String(row.body))),
    of: (kind: Call['kind'], title?: string) =>
      calls.filter((call) => call.kind === kind && (!title || call.title === title)),
    async start() {
      const started = await send({ action: 'build', promise: 'A conference for 600 people.', limit });
      if (started.status !== 200) throw Error(JSON.stringify(started.body));
      await until('a plan to approve', (now) => now.status === 'plan');
      await send({ action: 'approve' });
    },
    async close() {
      await app.close();
      sql.close();
    },
  };
}
export type Opened = Awaited<ReturnType<typeof open>>;

export const clean = () => rmSync(home, { recursive: true, force: true });
