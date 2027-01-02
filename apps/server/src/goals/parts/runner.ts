import { randomUUID } from 'node:crypto';
import type { Investigator } from '@rodeo/protocol';
import { RunnerError } from '../../containerRunner.js';
import { AgentLimit, AgentSignIn, type PartAgents } from './agents.js';
import { apply, replay, stamp } from './apply.js';
import { putAway, sweep } from './files.js';
import type { ClaimMemory } from './memory.js';
import { questionFor } from './questions.js';
import { partRules, type Build, type NewEvent, type PartEvent, type PartRules } from './record.js';
import { afford, due, ready, settled, type Todo } from './rules.js';
import { desiredFanout, fanoutSeats, seatFor, type Room } from './seats.js';
import type { PartsStore, Site } from './store.js';
import { takeTurn } from './turns.js';

export interface Running {
  part: string;
  agent?: Investigator;
  seats?: Investigator[];
  candidateBudget?: number;
  stop: AbortController;
  headline?: string;
  // Settles once nothing is written for this turn any more.
  ended: Promise<void>;
}

// One goal being built: its record, and the turns this process is running for it.
export interface Live {
  site: Site;
  build: Build;
  log: PartEvent[];
  running: Map<string, Running>;
  recalledByPart?: Map<string, string[]>;
  outcomeRecorded?: boolean;
  metricsSynced?: boolean;
}

export interface RoutineReading {
  pass: boolean;
  observed?: number;
  evidence: string;
}

export interface RunnerDeps {
  store: PartsStore;
  agents: PartAgents;
  // A goal that is paused or finished starts nothing new.
  active: (goal: string) => boolean;
  projectOf?: (goal: string) => string | undefined;
  memory?: ClaimMemory;
  onBuildChanged?: (goal: string, live: Live) => void;
  latestRoutineReading?: (goal: string, sinceIso: string) => RoutineReading | undefined;
  changed: () => void;
  rules?: PartRules;
  // How long an agent rests after it reached its usage limit.
  restMs?: number;
}

// A setup problem on this computer, not a run that went wrong.
const cannotRun = (error: unknown) =>
  error instanceof RunnerError && !error.message.startsWith('The isolated runner returned');

export function partsRunner({
  store,
  agents,
  active,
  projectOf,
  memory,
  onBuildChanged,
  latestRoutineReading,
  changed,
  ...options
}: RunnerDeps) {
  const { rules = partRules, restMs = 15 * 60_000 } = options;
  const goals = new Map<string, Live>();
  const resting = new Map<Investigator, { until: number; reason: string }>();
  // Nothing starts before the leftovers of an earlier run are cleared.
  let open = false;
  let closed = false;
  let drainUntil = 0;
  let news = false;

  function postRecordEffects(live: Live, stamped: PartEvent) {
    // Zero-click Decision Lesson capture, contradiction retirement & Flow track-record telemetry.
    if (memory && projectOf && stamped.t !== 'lesson') {
      const projectId = projectOf(live.site.goal);
      if (projectId) {
        try {
          // Only the agent that used a lesson can tell whether it was wrong. A failed check cannot.
          if ((stamped.t === 'made' || stamped.t === 'probed') && stamped.wrongLessons) {
            const shown = live.recalledByPart?.get(stamped.part) ?? [];
            for (const id of shown)
              if (stamped.wrongLessons.includes(id.slice(0, 8))) memory.recordContradiction(projectId, id);
          }

          const lessons = memory.captureFromEvent(projectId, live.build, stamped);
          for (const text of lessons) {
            const lessonEvent = stamp({ t: 'lesson', text });
            if (apply(live.build, lessonEvent)) {
              try {
                store.append(live.site.goal, lessonEvent);
                live.log.push(lessonEvent);
              } catch {
                live.build = replay(live.log);
              }
            }
          }
          if (!live.outcomeRecorded && settled(live.build, live.build.root)) {
            live.outcomeRecorded = true;
            const interventions = live.log.filter(
              (e) =>
                e.t === 'answer' ||
                e.t === 'change' ||
                e.t === 'stop' ||
                (e.t === 'split' && e.part === live.build.root && live.build.gate === 'pause_on_plan')
            ).length;
            memory.recordFlowOutcome(projectId, live.build, interventions);
          }
        } catch (error) {
          console.error('Goal parts memory:', error);
        }
      }
    }
    onBuildChanged?.(live.site.goal, live);
  }

  // Save it, then act on it. An event that no longer applies leaves no trace.
  function record(live: Live, event: NewEvent) {
    const stamped = stamp(event);
    if (!apply(live.build, stamped)) return false;
    try {
      store.append(live.site.goal, stamped);
    } catch (error) {
      live.build = replay(live.log);
      throw error;
    }
    live.log.push(stamped);
    news = true;
    postRecordEffects(live, stamped);
    return true;
  }

  // Atomically apply & persist a dependent batch (e.g. `topup` + `start`) so a crash cannot leak reserve budget.
  function recordBatch(live: Live, events: NewEvent[]) {
    const stampedBatch: PartEvent[] = [];
    for (const event of events) {
      const stamped = stamp(event);
      if (!apply(live.build, stamped)) {
        live.build = replay(live.log);
        return false;
      }
      stampedBatch.push(stamped);
    }
    try {
      if (store.appendBatch) store.appendBatch(live.site.goal, stampedBatch);
      else for (const s of stampedBatch) store.append(live.site.goal, s);
    } catch (error) {
      live.build = replay(live.log);
      throw error;
    }
    live.log.push(...stampedBatch);
    news = true;
    for (const s of stampedBatch) postRecordEffects(live, s);
    return true;
  }

  function room(): Room {
    const connected = agents.connected();
    const running = [...goals.values()].flatMap((live) =>
      [...live.running.values()].flatMap(({ seats, agent }) => (seats?.length ? seats : agent ? [agent] : []))
    );
    const elsewhere = connected.filter((agent) => !running.includes(agent) && agents.taken(agent));
    const awake = connected.filter((agent) => (resting.get(agent)?.until ?? 0) <= Date.now());
    return { agents: awake, connected, running: [...running, ...elsewhere] };
  }

  // Why a turn ended without a result.
  function lost(error: unknown, todo: Todo, turn: string, turnCost: number, agent?: Investigator): NewEvent {
    const base = { t: 'lost', part: todo.part, turn } as const;
    const detail = (error instanceof Error ? error.message : 'The agent stopped.').slice(0, 600);
    if (error instanceof AgentLimit && agent) resting.set(agent, { until: Date.now() + restMs, reason: detail });
    else if (error instanceof AgentSignIn && agent)
      resting.set(agent, { until: Date.now() + Math.min(restMs, 60_000), reason: detail });
    else if (cannotRun(error))
      for (const each of agents.connected()) resting.set(each, { until: Date.now() + 60_000, reason: detail });
    else {
      const schemaFault = /rejected the response schema supplied by Rodeo/i.test(detail);
      return { ...base, why: 'agent', detail, ...(schemaFault ? { refund: turnCost } : {}) };
    }
    return { ...base, why: 'wait', detail, refund: turnCost };
  }

  async function run(live: Live, todo: Todo, turn: string, turnCost: number, entry: Running) {
    const { site } = live;
    const { agent, seats, candidateBudget } = entry;
    const projectId = projectOf?.(site.goal);
    const part = live.build.parts.get(todo.part);
    const recalled =
      memory && projectId && part && ['probe', 'split', 'work'].includes(todo.kind)
        ? memory.recallWithIds
          ? memory.recallWithIds(projectId, `${part.title}\n${part.promise}\n${part.paths.join(' ')}`)
          : {
              text: memory.recallForClaim(projectId, `${part.title}\n${part.promise}\n${part.paths.join(' ')}`),
              ids: [],
            }
        : undefined;
    const lessons = recalled?.text;
    if (recalled?.ids.length && (todo.kind === 'work' || todo.kind === 'probe')) {
      live.recalledByPart ??= new Map();
      live.recalledByPart.set(todo.part, recalled.ids);
    }
    const event = await takeTurn({
      ...{ todo, turn, agent, seats, candidateBudget, site, agents, lessons },
      build: structuredClone(live.build),
      signal: entry.stop.signal,
      progress: (headline) => {
        entry.headline = headline;
      },
    }).catch((error: unknown) => lost(error, todo, turn, turnCost, agent));
    if (!closed) await putAway(site.dir, turn).catch(() => {});
    live.running.delete(turn);
    if (closed || goals.get(site.goal) !== live) return;
    record(live, event);
    tick();
  }

  // Start one turn if anything can start. Only when nothing runs and nobody
  // above has turns left does the owner hear about the limit.
  function startOne(live: Live) {
    let short: Todo | undefined;
    let waiting = live.running.size > 0;
    for (const todo of ready(live.build, rules)) {
      const desired = desiredFanout(live.build, todo);
      let turnCost = desired;
      let pay = afford(live.build, todo.part, turnCost);
      if (!pay && desired > 1) {
        for (let k = desired - 1; k >= 1 && !pay; k--) {
          pay = afford(live.build, todo.part, k);
          if (pay) turnCost = k;
        }
      }
      if (!pay) {
        short ??= todo;
        continue;
      }
      const currentRoom = room();
      const allocated =
        todo.kind === 'join'
          ? []
          : turnCost > 1
            ? fanoutSeats(live.build, todo, currentRoom, turnCost)
            : (() => {
                const one = seatFor(live.build, todo, currentRoom);
                return one ? [one] : [];
              })();
      const agent = allocated[0];
      if (todo.kind !== 'join' && !agent) {
        waiting = true;
        continue;
      }
      const turn = 'turn-' + randomUUID().slice(0, 12);
      if (!recordBatch(live, [...pay, { t: 'start', part: todo.part, turn, kind: todo.kind, cost: turnCost, agent }])) {
        continue;
      }
      const entry: Running = {
        part: todo.part,
        agent,
        ...(allocated.length ? { seats: allocated } : {}),
        ...(todo.kind === 'work' && turnCost > 1 ? { candidateBudget: turnCost } : {}),
        stop: new AbortController(),
        ended: Promise.resolve(),
      };
      live.running.set(turn, entry);
      entry.ended = run(live, todo, turn, turnCost, entry).catch((error) => console.error('Goal parts:', error));
      return true;
    }
    if (short && !waiting)
      record(live, { t: 'ask', part: short.part, question: questionFor(live.build, short.part, 'limit', live.log) });
    return false;
  }

  // Wake any `observing` claims whose scheduled `untilAt` window has elapsed or
  // whose linked Routine check produced a fresh reading, keeping `rules.ts` clock-free.
  function wakeDueObservations(live: Live) {
    if (live.build.stopped || live.build.accepted) return;
    const now = Date.now();
    for (const part of live.build.parts.values()) {
      if (part.state !== 'observing' || !part.observe) continue;
      if (part.observe.source === 'routine' && latestRoutineReading) {
        const parkedAt =
          live.log.findLast(
            (e) =>
              (e.t === 'judged' && e.part === part.id && e.pass) ||
              (e.t === 'observe' && e.part === part.id) ||
              (e.t === 'answer' && e.part === part.id)
          )?.at ?? live.log[0]?.at;
        if (parkedAt) {
          const reading = latestRoutineReading(live.site.goal, parkedAt);
          if (reading) {
            record(live, {
              t: 'woke',
              part: part.id,
              ...(reading.observed !== undefined ? { observed: reading.observed } : {}),
              pass: reading.pass,
              evidence: reading.evidence,
            });
            continue;
          }
        }
      }
      if (!part.observe.untilAt) continue;
      const dueAt = Date.parse(part.observe.untilAt);
      if (Number.isFinite(dueAt) && now >= dueAt) {
        const hasWakeCommand = part.observe.source === 'command' || !!part.observe.command;
        record(live, {
          t: 'woke',
          part: part.id,
          ...(!hasWakeCommand ? { expired: true } : {}),
          evidence: hasWakeCommand
            ? `Observation window elapsed at ${part.observe.untilAt}.`
            : `Observation deadline ${part.observe.untilAt} elapsed without an external reading for ${part.observe.description}.`,
        });
      }
    }
  }

  // What follows from the record without an agent, and turns that no longer count.
  function follow(live: Live) {
    wakeDueObservations(live);
    for (let next = due(live.build, rules); next; next = due(live.build, rules)) {
      const event: NewEvent =
        'split' in next
          ? { t: 'split', part: next.split }
          : 'pivot' in next
            ? { t: 'pivoted', part: next.pivot, reason: next.reason, refutedPartId: next.refutedPartId }
            : { t: 'ask', part: next.ask, question: questionFor(live.build, next.ask, next.kind, live.log) };
      if (!record(live, event)) break;
    }
    for (const [turn, { part, stop }] of live.running)
      if (live.build.parts.get(part)?.turn?.id !== turn) stop.abort();
  }

  // Goals take turns, so a big one cannot keep every agent to itself.
  function tick() {
    if (closed || !open) return;
    const all = [...goals.values()];
    try {
      for (const live of all) follow(live);
      let moved = Date.now() >= drainUntil;
      while (moved) moved = all.filter((live) => active(live.site.goal) && startOne(live)).length > 0;
    } catch (error) {
      // The record is still whole. The next tick tries again.
      console.error('Goal parts:', error);
    }
    if (news) changed();
    news = false;
  }

  function restore(site: Site) {
    const log = store.events(site.goal);
    const build = replay(log);
    const isSettled = build.root ? settled(build, build.root) : false;
    const live: Live = {
      site,
      log,
      build,
      running: new Map(),
      outcomeRecorded: isSettled,
      metricsSynced: isSettled,
    };
    goals.set(site.goal, live);
    for (const { id, turn } of [...live.build.parts.values()])
      if (turn) record(live, { t: 'lost', part: id, turn: turn.id, why: 'restart', refund: turn.cost });
    return sweep(site.dir).catch(() => {});
  }

  const restored = Promise.all(store.sites().map(restore)).then(() => {
    open = true;
    tick();
  });
  // Agents come back from a limit, get connected, or observation windows mature.
  const heartbeat = setInterval(tick, 30_000);
  heartbeat.unref();

  return {
    goals,
    restored,
    tick,
    resting: () => [...resting].filter(([, { until }]) => until > Date.now()),
    // Record what the owner did and act on it at once.
    send(live: Live, event: NewEvent) {
      const took = record(live, event);
      tick();
      return took;
    },
    begin(site: Site, first: NewEvent, initialEvents: NewEvent[] = []) {
      const stamped = stamp(first);
      store.create(site, stamped);
      const log = [stamped];
      const build = replay(log);
      for (const extra of initialEvents) {
        const s = stamp(extra);
        if (apply(build, s)) {
          store.append(site.goal, s);
          log.push(s);
        }
      }
      const live: Live = { site, log, build, running: new Map() };
      goals.set(site.goal, live);
      onBuildChanged?.(site.goal, live);
      tick();
    },
    forget(goal: string) {
      const live = goals.get(goal);
      if (!live) return;
      store.remove(goal);
      goals.delete(goal);
      for (const { stop } of live.running.values()) stop.abort();
      return live;
    },
    // Asked only when Rodeo wants to restart. Start nothing new for a moment, so
    // that running turns can finish and the next process continues from there.
    busy() {
      const working = [...goals.values()].some((live) => live.running.size > 0);
      if (working) drainUntil = Date.now() + 5000;
      return working;
    },
    close() {
      closed = true;
      clearInterval(heartbeat);
      for (const live of goals.values()) for (const { stop } of live.running.values()) stop.abort();
    },
  };
}

export type PartsRunner = ReturnType<typeof partsRunner>;
