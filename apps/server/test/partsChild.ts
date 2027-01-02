import { setTimeout as delay } from 'node:timers/promises';
import { buildConference, open, type Call } from './partsWorld.js';

// Works on a conference until the turn it was told to die in. SIGKILL leaves no
// time to save or tidy up anything.
const [name, repo, last] = process.argv.slice(2);

async function maybeDie(call: Call) {
  if (`${call.kind} ${call.title}` !== last) return;
  const { running } = world.parts.runner.goals.get(world.goal.id)!;
  while (running.size > 1) await delay(5);
  process.kill(process.pid, 'SIGKILL');
  await delay(10_000);
}

const world = await open({
  ...{ name, repo },
  build: async (call, write) => {
    const said = buildConference(call, write);
    await maybeDie(call);
    return said;
  },
  judge: maybeDie,
});
if (!world.parts.runner.goals.size) await world.start();
await world.until('a finished conference', (now) => now.status === 'ready', 60);
