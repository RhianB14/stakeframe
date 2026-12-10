import { calendarPageSchema } from '@stakeframe/shared';
import { request } from './api.js';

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
