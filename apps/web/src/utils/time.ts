import type { SessionSortMode } from '@rodeo/protocol';

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatRelativeOnly(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMo = Math.floor(diffDay / 30);
  return `${diffMo}mo ago`;
}

export function formatRelativeAndDate(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms);
  const now = new Date();
  const rel = formatRelativeOnly(iso);
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  if (isSameLocalDay(d, now)) {
    return `${rel} · Today ${hhmm}`;
  }

  const monDay = `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${rel} · ${monDay}, ${hhmm}`;
  }
  return `${monDay}, ${d.getFullYear()} ${hhmm}`;
}

export function formatCompactDate(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const now = new Date();
  const rel = formatRelativeOnly(iso);
  if (isSameLocalDay(d, now)) {
    return `${rel} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()} · ${rel}`;
}

export function formatMessageTimestamp(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const now = new Date();
  const hms = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (isSameLocalDay(d, now)) {
    return `Today ${hms}`;
  }
  const monDay = `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear()
    ? `${monDay}, ${hms}`
    : `${monDay} ${d.getFullYear()}, ${hms}`;
}

export function sortEntitiesByRecency<
  T extends { updatedAt?: string; lastUsedAt?: string; createdAt?: string }
>(items: T[], mode: SessionSortMode): T[] {
  const parse = (s?: string) => {
    if (!s) return 0;
    const n = Date.parse(s);
    return Number.isNaN(n) ? 0 : n;
  };
  return [...items].sort((a, b) => {
    if (mode === 'recent_used') {
      const ua = Math.max(parse(a.lastUsedAt), parse(a.updatedAt));
      const ub = Math.max(parse(b.lastUsedAt), parse(b.updatedAt));
      if (ua !== ub) return ub - ua;
      return parse(b.updatedAt) - parse(a.updatedAt);
    }
    if (mode === 'oldest') {
      return (
        (parse(a.updatedAt) || Number.MAX_SAFE_INTEGER) -
        (parse(b.updatedAt) || Number.MAX_SAFE_INTEGER)
      );
    }
    // latest_activity / relevance fallback
    return parse(b.updatedAt) - parse(a.updatedAt);
  });
}
