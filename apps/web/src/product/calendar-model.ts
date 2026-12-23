import {
  positionBalance,
  positionCost,
  positionEventDate,
  positionRealized,
  type CalendarItem,
  type CalendarInvestment,
  type RealPosition,
} from '@stakeframe/shared';
import { shift, type Entry } from './central-model.js';

export type AgendaItem = Pick<
  CalendarItem,
  | 'betId'
  | 'betState'
  | 'bookmaker'
  | 'betReference'
  | 'scheduleStatus'
  | 'tipsterId'
  | 'tipsterName'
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

export type CalendarFilters = {
  origin: '' | 'bot' | 'manual';
  tipster: string;
  sport: string;
};
export const clearCalendarFilters: CalendarFilters = { origin: '', tipster: '', sport: '' };

export function calendarSport(sport: string | null) {
  return sport?.trim().toLowerCase() || '__none__';
}

// Prefix the identity to avoid combining a trader and a manually registered tipster
// with the same display name. Trader names can also change between purchases.
export function calendarTrader(row: Pick<RealPosition, 'wallet' | 'trader'>) {
  return 'bot:' + (row.wallet || row.trader).trim().toLowerCase();
}

export function manualTipster(id?: string | null) {
  return 'manual:' + (id || 'none');
}

export function calendarScope(filter: CalendarFilters) {
  const manual = filter.origin !== 'bot' && !filter.tipster.startsWith('bot:');
  const bot = filter.origin !== 'manual' && !filter.tipster.startsWith('manual:');
  return {
    manual,
    bot,
    matchesManual(item: CalendarItem) {
      return (
        manual &&
        (!filter.tipster || filter.tipster === manualTipster(item.tipsterId)) &&
        (!filter.sport || filter.sport === calendarSport(item.selection.sport))
      );
    },
    matchesBot(row: Pick<RealPosition, 'wallet' | 'trader'> & { displaySport: string }) {
      return (
        bot &&
        (!filter.tipster || filter.tipster === calendarTrader(row)) &&
        (!filter.sport || filter.sport === calendarSport(row.displaySport))
      );
    },
  };
}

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
    const date = positionEventDate(row);
    const pnl = positionRealized(row);
    if (!date || pnl === undefined) continue;
    const day = daily.get(date) ?? { money: 0, units: 0 };
    const units = positionUnits({ ...row, pnl });
    day.money += pnl;
    day.units = day.units === null || units === null ? null : day.units + units;
    daily.set(date, day);
    if (date.startsWith(month)) total += pnl;
  }
  return { daily, total };
}

type Result = number | null | undefined;
type CalendarDay = { money: number; units: number | null };

// An absent day has no realized entries. A null result means we cannot
// measure it in units, so neither the week nor a running total is reliable.
function addResults(a: Result, b: Result): Result {
  if (a === null || b === null) return null;
  if (b === undefined) return a;
  return (a ?? 0) + b;
}

export function calendarPerformance(
  dates: (string | null)[],
  general: Map<string, CalendarDay>,
  polymarket: Map<string, CalendarDay>,
  units: boolean,
) {
  const tracks = units ? (['units'] as const) : (['general', 'polymarket'] as const);
  const series = tracks.map((track) => {
    const daily = dates.map((date) => {
      if (!date) return undefined;
      const manual = general.get(date);
      const bot = polymarket.get(date);
      if (track === 'units') return addResults(manual?.units, bot?.units);
      return (track === 'general' ? manual : bot)?.money;
    });
    const weeks = Array.from({ length: Math.ceil(dates.length / 7) }, (_, i) =>
      daily.slice(i * 7, i * 7 + 7).reduce<Result>(addResults, undefined),
    );
    const points = [{ day: 0, value: 0 }];
    const last = daily.findLastIndex((value) => value !== undefined);
    let running = 0;
    for (let index = 0; index <= last; index++) {
      const date = dates[index];
      if (!date) continue;
      if (daily[index] === null) break;
      running += daily[index] ?? 0;
      points.push({ day: Number(date.slice(-2)), value: running });
    }
    const peak = daily.reduce<number>((max, n) => Math.max(max, Math.abs(n ?? 0)), 0);
    return { track, daily, weeks, peak, points: daily.includes(null) || last === -1 ? [] : points };
  });
  // Independent scales for each currency. Opposite signs are deliberately neutral.
  const heat = dates.map((_, index) => {
    const values = series.map((s) => s.daily[index]);
    const gain = values.some((n) => (n ?? 0) > 0);
    const loss = values.some((n) => (n ?? 0) < 0);
    if (gain === loss || values.includes(null)) return '';
    const magnitude = Math.max(
      ...series.map((s) => (s.peak ? Math.abs(s.daily[index] ?? 0) / s.peak : 0)),
    );
    return (gain ? 'sf-positive' : 'sf-negative') + ' sf-heat-' + Math.ceil(magnitude * 3);
  });
  return { series, heat };
}

export function distinctBets(items: AgendaItem[]) {
  return new Set(items.map((item) => (item.orderId ? 'bot:' + item.orderId : item.betId))).size;
}

export function calendarComparison(dates: (string | null)[], today: string) {
  const current = dates.filter((date): date is string => !!date && date <= today);
  const previous = current.map((date) => shift(date, -current.length));
  return { current, previous: previous[0] && previous[0] >= '2000-01-01' ? previous : [] };
}

export function calendarExtremes(dates: (string | null)[], daily: Result[]) {
  const dated = dates
    .flatMap((date, i) => {
      const value = daily[i];
      return date && value != null ? [{ date, value }] : [];
    })
    .sort((a, b) => b.value - a.value);
  return { best: dated[0], worst: dated.at(-1) };
}

type DayEntry = {
  key: string;
  label: string;
  volume: number | null;
  closed: number | null;
  net: number | null;
  units: number | null;
  promo: boolean;
};

function botEntriesFor(rows: RealPosition[], period: string): DayEntry[] {
  return rows.flatMap((row) => {
    if (row.reason || !positionEventDate(row)?.startsWith(period)) return [];
    const net = positionRealized(row);
    const volume = positionCost(row);
    return [
      {
        key: calendarTrader(row),
        label: row.trader || row.wallet,
        net: net ?? null,
        units: net === undefined ? null : positionUnits({ ...row, pnl: net }),
        volume,
        closed: volume - positionBalance(row).cost,
        promo: false,
      },
    ];
  });
}

export function botDayEntries(rows: RealPosition[], day: string) {
  return botEntriesFor(rows, day);
}

export function botMonthMetrics(rows: RealPosition[], month: string) {
  return dayMetrics(botEntriesFor(rows, month + '-'), false);
}

export function manualMonthMetrics(days: CalendarInvestment[] | undefined, month: string) {
  if (!days) return { volume: null, roi: null };
  let volume = 0n,
    closed = 0n,
    profit = 0n,
    missing = false;
  for (const day of days) {
    if (!day.date.startsWith(month + '-')) continue;
    if (day.volume === null) missing = true;
    else volume += BigInt(day.volume.replace('.', ''));
    closed += BigInt(day.realizedCost.replace('.', ''));
    profit += BigInt(day.cashProfit.replace('.', ''));
  }
  return {
    volume: missing ? null : Number(volume) / 100,
    roi: closed > 0n ? Number(profit) / Number(closed) : null,
  };
}

export function manualDayEntries(rows: Entry[], criteria: CalendarFilters): DayEntry[] {
  return rows.flatMap((row) => {
    const bet = row.bet;
    if (
      !bet ||
      (criteria.tipster && manualTipster(bet.tipsterId) !== criteria.tipster) ||
      (criteria.sport && !bet.selections.some((s) => calendarSport(s.sport) === criteria.sport))
    )
      return [];
    const unit = Number(bet.unitAmount);
    return [
      {
        key: manualTipster(bet.tipsterId),
        label: row.name,
        net: row.net,
        units: row.net !== null && unit > 0 ? row.net / unit : null,
        volume: row.cost,
        closed:
          row.cost === null || row.held === null || row.funding === 'unknown'
            ? null
            : row.cost - row.held,
        promo: row.funding === 'promo',
      },
    ];
  });
}

// A partial sale realizes only the corresponding cost. Stake on the remaining
// shares is still at risk and must not reduce the return on closed positions.
export function dayMetrics(entries: DayEntry[], units: boolean) {
  let volume = 0,
    closed = 0,
    cashNet = 0;
  let result: Result = undefined;
  let missing = false,
    missingCost = false;
  for (const entry of entries) {
    if (entry.volume === null) missing = true;
    else volume += entry.volume;
    if (entry.net === null) continue;
    result = addResults(result, units ? entry.units : entry.net);
    if (entry.promo) continue;
    if (entry.closed === null || entry.closed < 0) missingCost = true;
    else closed += entry.closed;
    cashNet += entry.net;
  }
  return {
    count: entries.length,
    volume: missing ? null : volume,
    roi: !missingCost && closed > 0 ? cashNet / closed : null,
    result,
  };
}

export function dayRanking(entries: DayEntry[], units: boolean) {
  const groups = new Map<string, DayEntry[]>();
  for (const row of entries) {
    const list = groups.get(row.key) ?? [];
    list.push(row);
    groups.set(row.key, list);
  }
  return [...groups]
    .map(([key, list]) => ({ key, label: list[0]!.label, ...dayMetrics(list, units) }))
    .sort(
      (a, b) =>
        (b.result ?? -Infinity) - (a.result ?? -Infinity) ||
        b.count - a.count ||
        a.label.localeCompare(b.label, 'pt-BR'),
    );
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
