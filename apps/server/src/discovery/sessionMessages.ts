import type { SoloSession, SwarmMessage } from '@rodeo/protocol';

// A Rodeo turn stores the streamed answer in one row. Native history may split
// the same text across several updates, interleaved with tool results.
export function sessionMessages(indexed: SwarmMessage[], solo: SoloSession, running: boolean) {
  const local = solo.messages ?? [];
  if (!indexed.length) return local;
  if (solo.origin === 'discovered' && !running) return indexed;
  const start = local.findLastIndex((m) => m.provider === 'user');
  if (start < 0) return indexed;
  const user = local[start];
  const answer = local.at(-1);
  const nativeStart = indexed.findLastIndex((m) => m.provider === 'user');
  const nativeUser = indexed[nativeStart];
  const stamp = Date.parse(user.createdAt);
  const tail = indexed.at(-1)!;
  if (!nativeUser && Date.parse(tail.createdAt) >= stamp) return indexed;
  if (!nativeUser || Date.parse(nativeUser.createdAt) < stamp - 1500) {
    if (Date.parse(tail.createdAt) >= stamp && !running) return indexed;
    return [...indexed, ...local.slice(start)];
  }
  if (!answer || answer.provider !== solo.provider || !answer.text.trim()) return indexed;
  // A later turn may have been sent directly in the CLI.
  if (Date.parse(nativeUser.createdAt) > stamp + 1500 && !nativeUser.text.trim().startsWith(user.text.trim()))
    return indexed;
  let remaining = answer.text.trim();
  if (remaining === '…' || remaining === 'Running tools…') return indexed;
  for (const m of indexed.slice(nativeStart + 1)) {
    if (m.roleKind !== 'assistant') continue;
    const text = m.text.trim();
    if (remaining.startsWith(text)) remaining = remaining.slice(text.length).trimStart();
    else if (text.startsWith(remaining) || remaining.endsWith(text)) remaining = '';
    else if (!running && solo.status !== 'error') return indexed;
  }
  return remaining ? [...indexed, { ...answer, text: remaining }] : indexed;
}
