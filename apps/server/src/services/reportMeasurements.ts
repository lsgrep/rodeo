import { z } from 'zod';
import type { ReportValues, ReportSnapshot } from '@rodeo/protocol';

export type Measurements = {
  totals: ReportValues;
  daily?: ReportSnapshot['daily'];
  dailyUnavailable?: boolean;
};
type Period = Pick<ReportSnapshot, 'startDate' | 'endDate'>;
const count = z.number().int().nonnegative();
const metric = z.object({ value: z.string().regex(/^\d+$/).transform(Number).pipe(count) });

function rows(raw: unknown, source: 'ga4' | 'chatSessions' | 'searchConsole', daily: boolean) {
  if (source === 'searchConsole') {
    const data = Array.isArray(raw)
      ? raw
      : z.object({ rows: z.array(z.unknown()) }).parse(raw).rows;
    return z
      .array(
        z.object({
          date: z.string().optional(),
          keys: z.array(z.string()).optional(),
          clicks: count,
          impressions: count,
        })
      )
      .max(daily ? 7 : 1)
      .parse(data)
      .map(({ date, keys, clicks, impressions }) => ({
        date: date ?? keys?.[0],
        values: { clicks, impressions },
      }));
  }
  const data = z
    .object({
      rows: z.array(z.record(z.unknown())).max(daily ? 7 : 1),
      row_count: count.optional(),
      rowCount: count.optional(),
    })
    .parse(Array.isArray(raw) ? raw[0] : raw);
  if ((data.row_count ?? data.rowCount ?? data.rows.length) !== data.rows.length)
    throw Error('Incomplete GA report');
  const chat = source === 'chatSessions';
  if (!daily && data.rows.length === 0 && (data.row_count ?? data.rowCount) === 0)
    return [{ date: undefined, values: chat ? { chatSessions: 0 } : { visitors: 0, sessions: 0 } }];
  return data.rows.map((row) => {
    const values = z
      .array(metric)
      .length(chat ? 1 : 2)
      .parse(row.metric_values ?? row.metricValues);
    const stamp = daily
      ? z
          .array(z.object({ value: z.string().regex(/^\d{8}$/) }))
          .length(1)
          .parse(row.dimension_values ?? row.dimensionValues)[0].value
      : undefined;
    return {
      date: stamp?.replace(/^(....)(..)(..)$/, '$1-$2-$3'),
      values: chat
        ? { chatSessions: values[0].value }
        : { visitors: values[0].value, sessions: values[1].value },
    };
  });
}

// Weekly unique users must come from the aggregate query. A user may visit on several days.
export async function googleMeasurements(
  source: 'ga4' | 'chatSessions' | 'searchConsole',
  dates: Period,
  query: (daily: boolean) => Promise<unknown>
): Promise<Measurements> {
  const [total, byDay] = await Promise.allSettled([query(false), query(true)]);
  if (total.status === 'rejected') throw total.reason;
  const totals = rows(total.value, source, false)[0]?.values;
  if (!totals) throw Error('Missing report totals');
  const daily: ReportSnapshot['daily'] = {};
  try {
    if (byDay.status === 'rejected') throw byDay.reason;
    for (const { date, values } of rows(byDay.value, source, true)) {
      if (
        !date ||
        date < dates.startDate ||
        date > dates.endDate ||
        daily[date] ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)
      )
        throw Error('Invalid daily data');
      daily[date] = values;
    }
    return { totals, daily };
  } catch {
    return { totals, dailyUnavailable: true };
  }
}
