import { reviewProviders, type Investigator, type PartTurnKind } from '@rodeo/protocol/pro';
import type { Build, Part } from './record.js';
import { partOf, type Todo } from './rules.js';

// Who takes a turn. Reads the record and who is free, and nothing else.

// Containers take one Claude and one Antigravity turn at a time.
export const lanes: Record<Investigator, number> = { claude: 1, agy: 1, codex: 2 };

export interface Room {
  // Awake agents that can take a turn right now, the owner's default first.
  agents: Investigator[];
  // All connected agents on this host (including temporarily resting seats).
  connected?: Investigator[];
  // One entry for every turn running on this computer, whatever goal it is for.
  running: Investigator[];
}

export const isFree = (room: Room, agent: Investigator) =>
  room.running.filter((other) => other === agent).length < lanes[agent];

export function authorsOf(build: Build | undefined, part: Part, kind: PartTurnKind): Investigator[] {
  if (kind === 'review') return part.plan?.by ? [part.plan.by] : [];
  if (kind === 'check') {
    const direct = (part.draft ?? part.output)?.by;
    if (direct) return [direct];
    if (build && part.children.length) {
      const deliverableAuthors = [
        ...new Set(
          part.children.flatMap((cid) => {
            const child = build.parts.get(cid);
            if (!child || child.kind === 'finding' || child.state === 'refuted') return [];
            const by = (child.output ?? child.draft)?.by;
            return by ? [by] : [];
          })
        ),
      ];
      if (deliverableAuthors.length) return deliverableAuthors;
      return [
        ...new Set(
          part.children.flatMap((cid) => {
            const child = build.parts.get(cid);
            if (!child || child.state === 'refuted') return [];
            const by = (child.output ?? child.draft)?.by;
            return by ? [by] : [];
          })
        ),
      ];
    }
  }
  return [];
}

// Whose work this turn judges.
export function madeBy(part: Part, kind: PartTurnKind, build?: Build): Investigator | undefined {
  const authors = authorsOf(build, part, kind);
  return authors.length === 1 ? authors[0] : (part.draft ?? part.output)?.by;
}

// A judge comes from another vendor when there is one connected on this machine,
// even if it has to wait for a busy or resting seat. Only when no other vendor is
// connected does the same one judge (and the part says so via `sameVendor`).
export function judgeSeat(room: Room, author?: Investigator | Investigator[]) {
  const authors = Array.isArray(author) ? author : author ? [author] : [];
  const allConnected = room.connected ?? room.agents;
  if (authors.length > 0 && allConnected.some((a) => !authors.includes(a))) {
    const primary = authors[0];
    return reviewProviders(room.agents, primary)
      .filter((agent) => !authors.includes(agent))
      .find((agent) => isFree(room, agent));
  }
  return reviewProviders(room.agents, authors[0]).find((agent) => isFree(room, agent));
}

// After a failed or lost try, somebody else goes first. Otherwise the least busy
// agent takes the turn, so that the others are free to check.
function builder(room: Room, part: Part) {
  const lost = part.lostBy ?? [];
  const load = (agent: Investigator) =>
    room.running.filter((other) => other === agent).length / lanes[agent] +
    ((part.fails > 0 || part.unsure > 0) && part.last?.by === agent ? 1 : 0) +
    (lost.includes(agent) ? 2 + lost.lastIndexOf(agent) : 0);
  return room.agents
    .filter((agent) => isFree(room, agent))
    .sort((a, b) => load(a) - load(b))[0];
}

// Undefined when everyone who could take it is busy.
export function seatFor(build: Build, { part: id, kind }: Todo, room: Room): Investigator | undefined {
  const part = partOf(build, id);
  if (kind === 'check' || kind === 'review') return judgeSeat(room, authorsOf(build, part, kind));
  return builder(room, part);
}

export function desiredFanout(build: Build, { part: id, kind }: Todo): number {
  if (kind === 'join') return 0;
  if (kind !== 'work') return 1;
  const part = partOf(build, id);
  const unmeasuredHillClimb =
    build.flow?.key === 'hill-climb' &&
    !(part.measures && part.measures.length > 0) &&
    !part.checks.some((c) => !!c.command);
  return unmeasuredHillClimb ? 1 : Math.min(3, Math.max(1, part.candidates ?? build.flow?.candidates ?? 1));
}

// Reserve up to `count` free agent lanes from `room` (never picking resting seats or exceeding `lanes`).
export function fanoutSeats(build: Build, todo: Todo, room: Room, count: number): Investigator[] {
  const primary = seatFor(build, todo, room);
  if (!primary) return [];
  if (count <= 1) return [primary];
  const simRunning = [...room.running, primary];
  const allocated: Investigator[] = [primary];
  const distinctFirst = [
    ...reviewProviders(room.agents, primary).filter((a) => a !== primary),
    ...room.agents,
  ];
  for (const candidate of distinctFirst) {
    if (allocated.length >= count) break;
    if (simRunning.filter((other) => other === candidate).length < lanes[candidate]) {
      allocated.push(candidate);
      simRunning.push(candidate);
    }
  }
  return allocated;
}
