import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { AgentQuota, ProviderId, QuotaWindow } from '@rodeo/protocol';
import { resolveCliBinary } from '../adapters/cliRunner.js';

const exec = promisify(execFile);
const timeout = 15000;
const percent = z.number().finite().min(0).max(100);
const amount = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const label = z.string().min(1).max(120);
const remaining = (used: number) => Math.round((100 - used) * 10) / 10;
type Result = Omit<AgentQuota, 'provider' | 'checkedAt'>;

function reset(value?: string | number | null) {
  if (!value) return undefined;
  const d = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}

const codexWindow = z.object({
  usedPercent: percent,
  windowDurationMins: z.number().nullish(),
  resetsAt: z.number().nullish(),
});
const codexCredits = z
  .object({
    balance: z
      .union([amount, z.string().regex(/^\d+(\.\d+)?$/).transform(Number).pipe(amount)])
      .nullish(),
    hasCredits: z.boolean().optional(),
    unlimited: z.boolean().optional(),
  })
  .transform((credits): AgentQuota['credits'] => {
    if (credits.unlimited) return 'unlimited';
    if (credits.balance != null) return { balance: credits.balance };
    if (credits.hasCredits != null) return credits.hasCredits ? 'available' : 'none';
  });
const codexGroup = z.object({
  limitName: label.nullish(),
  primary: codexWindow.nullish(),
  secondary: codexWindow.nullish(),
  credits: codexCredits.catch(undefined),
});

export function codexQuota(data: unknown): Result {
  const result = z
    .object({
      ordinaryUsageAllowed: z.boolean().nullish(),
      rateLimits: codexGroup,
      rateLimitsByLimitId: z.record(codexGroup).nullish(),
      rateLimitResetCredits: z.object({ availableCount: amount.int() }).optional().catch(undefined),
    })
    .parse(data);
  const buckets =
    result.rateLimitsByLimitId && Object.keys(result.rateLimitsByLimitId).length
      ? result.rateLimitsByLimitId
      : { codex: result.rateLimits };
  const groups = Object.entries(buckets)
    .map(([id, group]) => {
      const windows: QuotaWindow[] = [];
      for (const [key, w] of [
        ['Primary', group.primary],
        ['Secondary', group.secondary],
      ] as const) {
        if (!w) continue;
        const mins = w.windowDurationMins;
        windows.push({
          label:
            mins === 10080
              ? 'Weekly'
              : mins === 300
                ? '5 hours'
                : mins === 1440
                  ? 'Daily'
                  : mins
                    ? mins % 60 === 0
                      ? `${mins / 60} hours`
                      : `${mins} min`
                    : key,
          remainingPercent: remaining(w.usedPercent),
          resetsAt: reset(w.resetsAt),
        });
      }
      return { name: group.limitName || (id === 'codex' ? 'Codex' : id), windows };
    })
    .filter((g) => g.windows.length);
  return {
    groups,
    // The single-bucket view and the model buckets can repeat the same balance.
    credits:
      result.rateLimits.credits ??
      buckets.codex?.credits ??
      Object.values(buckets).find((group) => group.credits)?.credits ??
      'unavailable',
    resetCredits: result.rateLimitResetCredits?.availableCount,
    notice: result.ordinaryUsageAllowed === false ? 'Included usage is blocked.' : undefined,
  };
}

export function agyQuota(data: unknown): Result {
  const bucket = z.object({
    window: label,
    disabled: z.boolean().optional(),
    remaining_fraction: z.number().min(0).max(1).nullish(),
    reset_time: z.string().nullish(),
  });
  const result = z
    .object({
      command: z.object({
        data: z.object({ groups: z.array(z.object({ name: label, buckets: z.array(bucket) })) }),
      }),
    })
    .parse(data);
  return {
    groups: result.command.data.groups
      .map((group) => ({
        name: group.name,
        windows: group.buckets
          .map((b) => ({
            label: b.window === 'weekly' ? 'Weekly' : b.window === '5h' ? '5 hours' : b.window,
            remainingPercent:
              b.disabled || b.remaining_fraction == null
                ? undefined
                : Math.round(b.remaining_fraction * 1000) / 10,
            disabled: b.disabled,
            resetsAt: reset(b.reset_time),
          }))
          .sort((a, b) => Number(a.label === 'Weekly') - Number(b.label === 'Weekly')),
      }))
      .filter((g) => g.windows.length),
  };
}

export async function readAgyQuota(bin: string): Promise<Result> {
  const options = { signal: AbortSignal.timeout(timeout), cwd: tmpdir(), maxBuffer: 1024 * 1024 };
  const { stdout } = await exec(bin, ['usage', '--json'], options);
  const quota = agyQuota(JSON.parse(stdout));
  // Only after "agy usage" succeeds (1.5.22+). These versions handle /credits
  // as a read-only command in print mode, without starting a model turn.
  try {
    const response = await exec(bin, ['-p', '/credits', '--output-format', 'json'], options);
    const { command } = z
      .object({
        status: z.literal('SUCCESS').optional(),
        command: z.object({
          name: z.literal('credits'),
          data: z.object({ remaining_credits: amount }),
        }),
      })
      .parse(JSON.parse(response.stdout));
    quota.credits = { balance: command.data.remaining_credits };
  } catch {
    quota.credits = 'unavailable';
  }
  return quota;
}

const currencyCode = z.string().regex(/^[A-Z]{3}$/);
const exponent = z.number().int().min(0).max(6);

function claudeCredits(limits?: Record<string, unknown> | null) {
  const result: Pick<Result, 'credits' | 'extraUsage'> = { credits: 'unavailable' };
  const spend = z
    .object({ balance: z.object({ amount_minor: amount, currency: currencyCode, exponent }) })
    .safeParse(limits?.spend);
  if (spend.success) {
    const { amount_minor, currency, exponent } = spend.data.balance;
    result.credits = { balance: amount_minor / 10 ** exponent, currency };
  }

  // The extra-usage cap is a spending limit, independent of any purchased balance.
  const extra = z
    .object({
      is_enabled: z.boolean(),
      used_credits: amount.nullish(),
      monthly_limit: amount.nullish(),
      currency: currencyCode.nullish(),
      decimal_places: exponent.nullish(),
    })
    .safeParse(limits?.extra_usage);
  if (!extra.success) return result;
  const { is_enabled, used_credits, monthly_limit, decimal_places } = extra.data;
  if (!is_enabled) result.extraUsage = 'disabled';
  else if (used_credits != null) {
    const currency = extra.data.currency ?? 'USD';
    const digits = decimal_places ??
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    const unit = 10 ** (digits ?? 2);
    result.extraUsage = {
      used: used_credits / unit,
      limit: monthly_limit == null ? undefined : monthly_limit / unit,
      currency,
    };
  }
  return result;
}

export function claudeQuota(data: unknown): Result {
  const result = z.object({ rate_limits: z.record(z.unknown()).nullish() }).parse(data);
  const labels: Record<string, string> = {
    five_hour: '5 hours',
    seven_day: 'Weekly',
    seven_day_sonnet: 'Sonnet · weekly',
    seven_day_opus: 'Opus · weekly',
    seven_day_oauth_apps: 'Apps · weekly',
  };
  const windows: QuotaWindow[] = [];
  for (const [key, name] of Object.entries(labels)) {
    const parsed = z
      .object({
        utilization: percent.nullish(),
        utilization_precise: percent.nullish(),
        resets_at: z.string().nullish(),
      })
      .safeParse(result.rate_limits?.[key]);
    if (!parsed.success) continue;
    const { utilization, utilization_precise, resets_at } = parsed.data;
    const used = utilization === 100 ? 100 : (utilization_precise ?? utilization);
    if (used != null)
      windows.push({ label: name, remainingPercent: remaining(used), resetsAt: reset(resets_at) });
  }
  const { credits, extraUsage } = claudeCredits(result.rate_limits);
  return {
    credits,
    extraUsage,
    groups: windows.length ? [{ name: 'Claude', windows }] : [],
    notice: !windows.length && credits === 'unavailable' && !extraUsage
      ? 'No limits reported. Check /usage in Claude Code.'
      : undefined,
  };
}

// These requests read account usage only. Never start a model turn or return raw account data.
function controlRequest(bin: string, provider: 'claude' | 'codex') {
  const claude = provider === 'claude';
  const args = claude
    ? [
        '-p',
        '--verbose',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--tools',
        '',
        '--restricted',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
      ]
    : ['app-server', '--listen', 'stdio://'];
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(bin, args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
    const reader = createInterface({ input: child.stdout });
    let done = false;
    let initialized = false;
    const timer = setTimeout(() => finish(), timeout);
    function finish(data?: unknown) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reader.close();
      child.stdin.end();
      child.kill();
      if (data) resolve(data);
      else reject(new Error('Usage unavailable'));
    }
    child.on('error', () => finish());
    child.stdin.on('error', () => finish());
    child.on('close', () => finish());
    const send = (msg: unknown) => child.stdin.write(JSON.stringify(msg) + '\n');
    reader.on('line', (line) => {
      if (done) return;
      try {
        const msg = JSON.parse(line);
        const id = claude ? msg.response?.request_id : msg.id;
        if (String(id) === '1' && !initialized) {
          if (msg.error || msg.response?.subtype === 'error') return finish();
          initialized = true;
          if (claude)
            send({
              type: 'control_request',
              request_id: '2',
              request: { subtype: 'get_usage', skip_behaviors: true },
            });
          else {
            send({ method: 'initialized' });
            send({
              id: 2,
              method: 'account/rateLimits/read',
              params: { excludeResetCreditDetails: true },
            });
          }
        } else if (String(id) === '2') finish(claude ? msg.response?.response : msg.result);
      } catch {
        /* Ignore non-protocol startup notices. */
      }
    });
    send(
      claude
        ? { type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }
        : {
            id: 1,
            method: 'initialize',
            params: {
              clientInfo: { name: 'rodeo', title: 'Rodeo', version: '2.0' },
              capabilities: null,
            },
          }
    );
  });
}

async function read(provider: ProviderId): Promise<Result> {
  const bin = resolveCliBinary(provider);
  if (!bin) return { groups: [], notice: 'CLI not installed.' };
  if (provider === 'agy') return readAgyQuota(bin);
  const data = await controlRequest(bin, provider);
  return provider === 'codex' ? codexQuota(data) : claudeQuota(data);
}

const cache = new Map<ProviderId, AgentQuota>();
const pending = new Map<ProviderId, Promise<AgentQuota>>();
export function getAgentQuota(provider: ProviderId, refresh = false): Promise<AgentQuota> {
  const active = pending.get(provider);
  if (active) return active;
  const cached = cache.get(provider);
  if (cached && Date.now() - Date.parse(cached.checkedAt) < (refresh ? 15000 : 120000))
    return Promise.resolve(cached);
  const task = read(provider)
    .catch((): Result => ({
      groups: [],
      notice: 'Could not read quota. Check CLI sign-in and try again.',
    }))
    .then((result) => {
      const quota = { provider, checkedAt: new Date().toISOString(), ...result };
      cache.set(provider, quota);
      return quota;
    })
    .finally(() => pending.delete(provider));
  pending.set(provider, task);
  return task;
}
