import { calendarPageSchema } from '@stakeframe/shared';
import { request } from './api.js';

// Manual tickets can have multiple legs. Only the server knows the settlement
// and the last event day across all legs, including those outside this month.
export function calendarTotals(
  from: string,
  to: string,
  tipster: string,
  sport: string,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ from, to, view: 'scheduled', page: '1', pageSize: '1' });
  if (tipster) params.set('calendarTipster', tipster.slice('manual:'.length));
  if (sport) params.set('calendarSport', sport);
  return request('/api/v1/calendar?' + params, calendarPageSchema, { signal });
}

export async function calendarRows(from: string, to: string, view: string, signal: AbortSignal) {
  const size = 100;
  const load = (page: number) =>
    request(
      `/api/v1/calendar?from=${from}&to=${to}&view=${view}&page=${page}&pageSize=${size}`,
      calendarPageSchema,
      { signal },
    );
  const first = await load(1);
  const items = [...first.items];
  // Fetch whole fixtures before filtering or paginating so a game never spans two pages.
  for (let page = 2; items.length < first.total; page++) {
    const next = await load(page);
    if (!next.items.length) break;
    items.push(...next.items);
  }
  return { ...first, items };
}
