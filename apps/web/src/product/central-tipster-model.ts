import { copySportOptions, type PolymarketFavorite } from '@stakeframe/shared';
import { by, rangeRows, shift, totals, type Entry } from './central-model.js';

export const periods = [
  ['all', 'Desde o início'],
  ['1', 'Hoje'],
  ['7', 'Últimos 7 dias'],
  ['30', 'Últimos 30 dias'],
  ['90', 'Últimos 90 dias'],
] as const;
export type Period = (typeof periods)[number][0];
export const groupKey = (r: Entry) => r.pm?.wallet.toLowerCase() || r.bet?.tipsterId || 'none';
export const periodEntries = (rows: Entry[], period: Period, today: string) =>
  period === 'all' ? rows : rangeRows(rows, shift(today, 1 - Number(period)), today);

export function sportScope(favorite: PolymarketFavorite) {
  return favorite.copySports == null
    ? 'Todos os mercados'
    : copySportOptions
        .filter(({ id }) => favorite.copySports?.includes(id))
        .map(({ label }) => label)
        .join(', ') || 'Sem esporte autorizado';
}

export function summarizeTipster(rows: Entry[]) {
  const m = totals(rows);
  const fills = rows.flatMap((r) => (r.pm?.signalOdd && r.odd ? [r.odd - r.pm.signalOdd] : []));
  const days = by(
    m.used.filter((r) => r.day),
    (r) => r.day,
  );
  return {
    ...m,
    rows,
    settled: rows.length - m.open - m.residual,
    realized: m.used.length ? m.net : null,
    diff: fills.length ? fills.reduce((sum, n) => sum + n, 0) / fills.length : null,
    positive: days.filter(([, group]) => group.reduce((sum, r) => sum + r.net!, 0) > 0).length,
    days: days.length,
  };
}

// Favorites are independent of the current date range. Keep removed wallets
// with history accessible and never infer copy status from a previous trade.
export function buildTipsters(
  rows: Entry[],
  favorites: PolymarketFavorite[],
  period: Period,
  today: string,
  sport: string,
) {
  const history = new Map(by(rows, groupKey));
  const roster = new Map(favorites.map((f) => [f.proxyWallet.toLowerCase(), f]));
  const ids = new Set([...roster.keys(), ...history.keys()]);
  return [...ids].map((id) => {
    const favorite = roster.get(id);
    const all = history.get(id) ?? [];
    const name = favorite?.userName.trim().replace(/^@+/, '') || all[0]?.name || id;
    const window = periodEntries(all, period, today);
    const selected = sport ? window.filter((r) => r.sport === sport) : window;
    return { id, name, favorite, all, window, stats: summarizeTipster(selected) };
  });
}

export type Tipster = ReturnType<typeof buildTipsters>[number];
export type Stat = Tipster['stats'];
// Compare equally long windows. Partial exits can change the realized value
// of an open position, so they must not change the comparison of final ROIs.
export function personalChange(rows: Entry[], period: Period, today: string, sport: string) {
  const length = period === 'all' ? 30 : Number(period);
  const closed = rows.filter(
    (r) => !r.open && !r.residual && r.net !== null && (!sport || sport === r.sport),
  );
  const summarize = (end: string) => {
    const start = shift(end, 1 - length);
    return { start, end, stats: summarizeTipster(rangeRows(closed, start, end)) };
  };
  const current = summarize(today);
  const previous = summarize(shift(today, -length));
  const recent = current.stats.roi;
  const before = previous.stats.roi;
  const change = recent === null || before === null ? null : (recent - before) * 100;
  const short = [current, previous].some(
    ({ stats }) => stats.settled < 10 || stats.days < Math.min(2, length),
  );
  return { length, current, previous, change, short };
}

export function orderTipsters(a: Tipster, b: Tipster, key: string) {
  if (key === 'name') return a.name.localeCompare(b.name, 'pt-BR');
  const value = (t: Tipster) => {
    if (key === 'count') return t.stats.rows.length;
    if (key === 'open') return t.stats.open;
    return key === 'roi' ? t.stats.roi : t.stats.realized;
  };
  const x = value(a),
    y = value(b);
  return (
    (x === null || y === null ? Number(x === null) - Number(y === null) : y - x) ||
    b.stats.rows.length - a.stats.rows.length ||
    a.name.localeCompare(b.name, 'pt-BR') ||
    a.id.localeCompare(b.id)
  );
}
