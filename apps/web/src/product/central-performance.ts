import type { Workspace } from '@stakeframe/shared';
import { by, rangeRows, shift, totals, type Entry } from './central-model.js';

export const horizons = [
  [1, 'Hoje'],
  [7, '7 dias'],
  [30, '30 dias'],
  [0, 'Tudo'],
] as const;
export type Horizon = (typeof horizons)[number][0];

export function reportWindow(rows: Entry[], today: string, days: Horizon) {
  const first = days
    ? shift(today, 1 - days)
    : rows.reduce((d, r) => (r.day && r.day < d ? r.day : d), today);
  const startBefore = days ? shift(first, -days) : null;
  const endBefore = shift(first, -1);
  const current = rangeRows(rows, first, today);
  const previous = startBefore ? totals(rangeRows(rows, startBefore, endBefore)) : null;
  const summary = totals(current);
  const amounts = new Map<string, number>();
  for (const r of summary.used) amounts.set(r.day, (amounts.get(r.day) ?? 0) + r.net!);
  const settled = [...amounts];
  const best = settled.reduce(
    (a, b) => (!a || b[1] > a[1] ? b : a),
    undefined as [string, number] | undefined,
  );
  const worst = settled.reduce(
    (a, b) => (!a || b[1] < a[1] ? b : a),
    undefined as [string, number] | undefined,
  );
  const points: number[] = [];
  if (settled.length) {
    let running = 0;
    points.push(0);
    for (let day = first; day <= today; day = shift(day, 1)) {
      running += amounts.get(day) ?? 0;
      points.push(running);
    }
  }
  return { current, previous, first, startBefore, endBefore, summary, points, best, worst };
}

export function tipsterKey(r: Entry) {
  return r.pm
    ? 'bot:' + r.pm.wallet.toLowerCase()
    : r.bet?.tipsterId
      ? 'manual:' + r.bet.tipsterId
      : '';
}
export function tipsterRanking(rows: Entry[]) {
  return by(rows, tipsterKey)
    .flatMap(([key, group]) => {
      const summary = totals(group);
      if (!key || !summary.used.length) return [];
      const latest = group.reduce((a, b) => (b.entered > a.entered ? b : a));
      return [{ key, name: latest.name, count: group.length, summary }];
    })
    .sort(
      (a, b) =>
        b.summary.net - a.summary.net ||
        b.summary.used.length - a.summary.used.length ||
        a.name.localeCompare(b.name, 'pt-BR'),
    );
}

export function bankHouses(rows: Entry[], accounts: Workspace['accounts']) {
  const indexed = new Map(by(rows, (r) => r.bet?.bookmakerId ?? ''));
  return accounts
    .map((account) => {
      const matches = account.bookmakerId ? (indexed.get(account.bookmakerId) ?? []) : [];
      return { account, matches, summary: totals(matches) };
    })
    .sort((a, b) => Number(b.account.balance) - Number(a.account.balance));
}
