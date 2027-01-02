// Codex names a usage limit in its last event. Never show the raw message.
export const codexLimited = (message: unknown) =>
  typeof message === 'string' && /usage limit|rate.limit|quota|too many requests|status:? 429/i.test(message);

export const codexLimit = 'Codex reached a usage limit. Check System → Overview for availability.';
