import {
  positionRealizations,
  saoPauloDate,
  type CalendarItem,
  type RealPosition,
} from '@stakeframe/shared';

export type AgendaItem = Pick<
  CalendarItem,
  'betId' | 'betState' | 'bookmaker' | 'betReference' | 'scheduleStatus'
> & {
  orderId?: string;
  residual?: boolean;
  pnl?: number;
  units?: number | null;
  selection: Pick<
    CalendarItem['selection'],
    'id' | 'eventDate' | 'eventAt' | 'dateStatus' | 'event' | 'market' | 'selection' | 'sport'
  >;
};

// Use the rule captured when the bot entered, never today's configuration.
// Earlier executions only recorded the actual amount invested.
export function positionUnits(row: RealPosition) {
  const base = row.ruleAtDecision?.stake || row.stake + (row.entryFees ?? 0);
  return row.pnl !== undefined && base > 0 ? row.pnl / base : null;
}

export function calendarPolymarketResults(rows: RealPosition[], month: string) {
  const daily = new Map<string, { money: number; units: number | null }>();
  let total = 0;
  for (const row of rows) {
    for (const movement of positionRealizations(row)) {
      if (movement.at === undefined) continue;
      const date = saoPauloDate(new Date(movement.at));
      const day = daily.get(date) ?? { money: 0, units: 0 };
      const units = positionUnits({ ...row, pnl: movement.pnl });
      day.money += movement.pnl;
      day.units = day.units === null || units === null ? null : day.units + units;
      daily.set(date, day);
      if (date.startsWith(month)) total += movement.pnl;
    }
  }
  return { daily, total };
}

export function distinctBets(items: AgendaItem[]) {
  return new Set(items.map((item) => (item.orderId ? 'bot:' + item.orderId : item.betId))).size;
}

function gameTitle(item: AgendaItem) {
  const title = item.selection.event.trim();
  if (!item.orderId) return title;
  // Strip only recognizable market qualifiers from head-to-head fixtures.
  // Keep the full question in the details, including map number or handicap.
  if (!/\s(?:vs\.?|×|x)\s/i.test(title)) return title;
  return (
    title
      .replace(
        /^(?:Counter-Strike(?: 2)?|Dota 2|Valorant|League of Legends|Game Handicap|Map Handicap|Spread):\s*/i,
        '',
      )
      .replace(/\s*\([+-]\d+(?:\.\d+)?\)/g, '')
      .replace(/\s*(?::\s*(?:O\/U|Over\/Under)\b|\s[-–]\s(?:Game|Map|Set)\s+\d+\b).*$/i, '')
      .replace(/\s*\(BO\d+\)(?:\s*[-–].*)?$/i, '')
      .replace(/\s+(?:vs\.?|x)\s+/gi, ' × ')
      .trim() || title
  );
}

export function groupGames(items: AgendaItem[]) {
  const groups = new Map<string, { key: string; title: string; items: AgendaItem[] }>();
  for (const item of items) {
    const { eventDate, eventAt, sport, id } = item.selection;
    const title = gameTitle(item);
    const key = JSON.stringify([
      eventDate,
      eventAt ? Date.parse(eventAt) : null,
      sport?.toLowerCase(),
      title.toLowerCase().replace(/\s+(?:vs\.?|x)\s+/gi, ' × '),
      eventDate && item.scheduleStatus === 'scheduled' ? null : id,
    ]);
    const group = groups.get(key) ?? { key, title, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function calendarDates(month: string, day: string, monthly: boolean) {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const end = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const first = monthly ? 1 : Number(day.slice(-2)) - new Date(day + 'T12:00:00Z').getUTCDay();
  const start = monthly ? 1 - new Date(month + '-01T12:00:00Z').getUTCDay() : first;
  return Array.from({ length: monthly ? end - start + 1 : 7 }, (_, i) => {
    const n = start + i;
    if (monthly && n < 1) return null;
    const date = new Date(Date.UTC(year, number - 1, n)).toISOString().slice(0, 10);
    return date < '2000-01-01' || date > '2100-12-31' ? null : date;
  });
}
