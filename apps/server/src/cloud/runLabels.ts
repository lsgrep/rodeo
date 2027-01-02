// The topic and operation vocabularies are validated by the gateway. An
// unmatched prompt or tool never becomes a label by falling back to raw text.
const topics: [RegExp, string][] = [
  [/\b(dynamic island|live activit(y|ies)|activitykit)\b/i, 'Live Activities'],
  [/\b(push notifications?|apns|notifications?|alerts?)\b/i, 'Run notifications'],
  [/\b(testflight|test flight)\b/i, 'TestFlight release'],
  [/\b(sign[ -]?in|log[ -]?in|oauth|authentication)\b/i, 'Sign-in'],
  [/\b(crash(es|ing|ed)?|freez(e|ing))\b/i, 'Crash investigation'],
  [/\b(pull request|code review|merge request)\b/i, 'Code review'],
  [/\b(performance|slow|latency|speed up)\b/i, 'Performance'],
  [/\b(pipelines?|workflow)\b/i, 'Pipeline'],
  [/\b(deploy(ment)?|release|publish)\b/i, 'Release'],
  [/\b(ios|iphone|swiftui|ipad)\b/i, 'iOS app'],
  [/\b(terminal|shell|pty)\b/i, 'Terminal'],
  [/\b(dashboard|homepage|website)\b/i, 'Web interface'],
  [/\b(search|indexing)\b/i, 'Search'],
  [/\b(databases?|sql|migrations?)\b/i, 'Database'],
  [/\b(docs|documentation|readme)\b/i, 'Documentation'],
  [/\b(tests?|testing|coverage)\b/i, 'Test suite'],
];

export function runTopic(text?: string) {
  if (!text) return;
  const input = text.slice(0, 320).split('[CLI Tooling Rule:')[0];
  return topics.find(([match]) => match.test(input))?.[1];
}

// Only classify operations we can identify. No command arguments leave
// this process, even when a tool is handling credentials.
export function runOperation(headline: string) {
  const input = headline.slice(0, 180);
  if (/\b(xcodebuild|swift test|xcrun)\b/.test(input)) {
    if (/\btest(-without-building)?\b/.test(input)) return 'Running iOS tests';
    if (/\barchive\b/.test(input)) return 'Archiving the app';
    if (/\bsimctl\b/.test(input)) return 'Checking the simulator';
    if (/\bbuild\b/.test(input)) return 'Building the app';
  }
  if (/\bgit (status|diff)\b/.test(input)) return 'Checking changes';
  if (/\bgit (log|show|blame)\b/.test(input)) return 'Reading commit history';
  if (/\bgit commit\b/.test(input)) return 'Committing changes';
  if (/\bgit push\b/.test(input)) return 'Pushing commits';
  if (/\bgh pr\b/.test(input)) return 'Checking pull requests';
  if (/\bgh (run|workflow)\b/.test(input)) return 'Checking CI';
  if (/\b(typescript|tsc|typecheck)\b/.test(input)) return 'Checking types';
  if (/\b(lint|eslint)\b/.test(input)) return 'Linting code';
}

// The gateway refuses any title with an ASCII slash. Keep "404/403" and "/about"
// readable with a division slash. Longer paths and file names stay rejected.
function plainSlash(word: string) {
  return /^[("']*(?:\/[\p{L}\p{N}_-]+|[\p{L}\p{N}_-]+\/[\p{L}\p{N}_-]+)[)"',:;.!?]*$/u.test(word)
    ? word.replace('/', '\u2215') : word;
}

// Only for a phone that has requested title previews. Session titles may
// originate from a prompt. Reject sensitive-looking titles altogether.
export function shortTitle(title?: string) {
  if (!title) return;
  const firstLine = title.trim().split(/[\r\n]/, 1)[0];
  const value = firstLine.replace(/\s*\[CLI Tooling Rule:.*$/i, '')
    .replace(/^(?:please\s+|(?:can|could|would) you (?:please |help me )?)/i, '')
    .replace(/\s+/g, ' ').trim().split(' ').map(plainSlash).join(' ');
  if (!value || /^(?:git|npm|python3?|node|bash|sh|zsh|xcrun|xcodebuild|gh)\s/i.test(value)) return;
  if (/^(?:new (?:task|session|chat)|untitled|(?:solo|pipe)-[a-f0-9]{8}|[a-f0-9-]{32,})$/i.test(value)) return;
  if (/[\p{C}\x60<>@\\/|=$]|[\w-]{24,}|\d{8,}|\b(?:password|passphrase|secret|credential|bearer|token|private[ _-]?key|api[ _-]?key|auth[ _-]?key|ssh|curl|sudo|https?)(?![a-z])/iu.test(value)) return;
  let short = '';
  for (const c of value) {
    if (short.length >= 56 || Buffer.byteLength(short + c) > 112) return short.trimEnd() + '…';
    short += c;
  }
  return short;
}
