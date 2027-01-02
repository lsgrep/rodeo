import { z } from 'zod';

const source = z.enum(['supabase', 'ga4', 'searchConsole', 'chatSessions']);
const unique = (items: string[]) => new Set(items).size === items.length;
export const reportSources = z.array(source).min(1).refine(unique);
export const reportPeriod = z.enum(['previousWeek', 'last7Days']);
export const reportView = z.enum(['line', 'bar', 'table', 'summary']);
export const onFail = z.enum(['save', 'inbox', 'agent']);
export const triggerKind = z.enum(['schedule', 'manual', 'event']);

export const routineChoices = z
  .object({
    shape: z.enum(['command', 'metrics', 'prompt', 'pipeline', 'blueprint']),
    triggerKind,
    onFail,
    // None is a missing choice. The route names it.
    reportSources: z.array(source).refine(unique),
    reportPeriod,
    reportView,
  })
  .partial();
