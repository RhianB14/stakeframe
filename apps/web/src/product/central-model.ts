import { recommendationSportOf } from './polymarket-sports.js';
import {
  cents,
  signalSourceSchema,
  displayedGameTime,
  positionBalance,
  positionState,
  positionCost,
  positionEntryTime,
  positionEventDate,
  positionRealized,
  portfolioResult,
  saoPauloDate,
  tradingFees,
  type Bet,
  type RealPosition,
  type Workspace,
  type PolymarketPaperStateUpdate,
  type PolymarketProfile,
} from '@stakeframe/shared';
export type Snapshot = PolymarketPaperStateUpdate['state'];
export type Mark = PolymarketProfile['positions'][number];
export type Currency = 'BRL' | 'USD';
export interface Entry {
  id: string;
  day: string;
  time: number | null;
  entered: number;
  name: string;
  event: string;
  choice: string;
  sport: string;
  league: string;
  source: string;
  house: string;
  coin: Currency;
  odd: number | null;
  cost: number | null;
  held: number | null;
  net: number | null;
  fee: number | null;
  open: boolean;
  residual?: boolean;
  archived: boolean;
  game: string;
  pm?: RealPosition;
  bet?: Bet;
  funding?: 'cash' | 'promo' | 'hybrid' | 'unknown';
}
export const channels = [...signalSourceSchema.options, 'Telegram · Bilhetes', 'Web', 'Importação'];
export const dateOf = (ts: number) => saoPauloDate(new Date(ts));
export const stamp = (ts: number) =>
  new Date(ts).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
export function shift(date: string, n: number) {
  const t = new Date(date + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
export const format = (n: number | null | undefined, c: Currency = 'USD') =>
  n == null
    ? '—'
    : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: c }).format(
        Math.abs(n) < 0.005 ? 0 : n,
      );
export const pct = (n: number | null | undefined) =>
  n == null ? '—' : (n * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%';
const leagueCodes: Record<string, string> = {
  nba: 'NBA',
  nhl: 'NHL',
  nfl: 'NFL',
  mlb: 'MLB',
  ucl: 'Champions League',
  epl: 'Premier League',
  lal: 'La Liga',
  cbb: 'NCAA',
  cfb: 'NCAA',
};
export function walletWindow(state: Snapshot | null | undefined) {
  const sync = state?.bankroll?.sync;
  // entry.wallet identifies the trader, never the account. Only use a known account epoch.
  const start = state?.settings.bankrollImportFrom;
  const blocked = sync?.issue === 'wallet-changed';
  // The cash importer can start later than the first trade after a manual deposit.
  const from = start && start > 0 ? start : (sync?.from ?? 0);
  return { wallet: blocked ? undefined : sync?.wallet.toLowerCase(), blocked, from };
}
export function activeQueue(state: Snapshot | null | undefined, now = Date.now()) {
  const { wallet, from } = walletWindow(state);
  return (
    state?.real?.liquidityQueue?.filter(
      (q) => q.account.toLowerCase() === wallet && q.queuedAt >= from && q.expiresAt > now,
    ) ?? []
  );
}
export function positions(state: Snapshot | null | undefined) {
  const { from, blocked } = walletWindow(state);
  return !state?.real || blocked
    ? []
    : state.real.entries.filter((r) => !r.reason && positionEntryTime(r) >= from);
}
// Keep raw duplicates available only to the reconciliation screen.
export function uniquePositions(state: Snapshot | null | undefined) {
  const seen = new Set<string>();
  return positions(state).filter((row) => {
    if (seen.has(row.orderId)) return false;
    seen.add(row.orderId);
    return true;
  });
}

export function realEntryDetails(state: Snapshot | null | undefined, row: RealPosition, slug = '') {
  const annotation = state?.real?.annotations?.[row.orderId];
  return {
    timing: displayedGameTime(row.timing, annotation?.startsAt),
    manualTime: Boolean(annotation?.startsAt),
    displayLabel: annotation?.label || row.market,
    displaySport:
      annotation?.sport ||
      row.sport ||
      recommendationSportOf({ eventSlug: slug, title: row.market })?.label ||
      '',
    note: annotation?.note || '',
    source: annotation?.signalSource ?? row.signalSource ?? 'Bot automatizado',
    sourceOverride: annotation?.signalSource ?? null,
    archived: annotation?.archived ?? false,
  };
}

export function pmEntries(
  state: Snapshot | null | undefined,
  marks: Map<string, Mark> = new Map(),
): Entry[] {
  return uniquePositions(state).flatMap((r) => {
    const slug = marks.get(r.token)?.eventSlug ?? '';
    const {
      timing,
      displayLabel: event,
      displaySport,
      source,
      archived,
    } = realEntryDetails(state, r, slug);
    const day = positionEventDate({ timing, eventDate: r.eventDate }) ?? '';
    const game = slug.match(/^(.+?-\d{4}-\d{2}-\d{2})/)?.[1] || slug || r.market;
    const bal = positionBalance(r);
    return [
      {
        id: r.orderId,
        pm: r,
        day,
        time: timing ? Date.parse(timing.startsAt) : null,
        entered: positionEntryTime(r),
        name: r.trader || r.wallet,
        event,
        choice: r.side,
        sport: displaySport || 'Sem esporte',
        league: leagueCodes[slug.split('-')[0] ?? ''] || 'Sem campeonato',
        source,
        house: 'Polymarket',
        coin: 'USD' as const,
        odd: r.odd,
        cost: positionCost(r),
        held: bal.cost,
        net: positionRealized(r) ?? null,
        fee: tradingFees([r]).total,
        open: positionState(r) === 'open',
        residual: bal.residual,
        archived,
        game: game + '|' + day,
      },
    ];
  });
}
export function tickets(bets: Bet[], workspace: Workspace, trash: string[] = []): Entry[] {
  const labels = new Map(workspace.catalog.map((c) => [c.id, c.name]));
  const bin = new Set(trash);
  const credits = new Map(workspace.freebets.map((f) => [f.id, f.amount]));
  return bets
    .filter((b) => b.state !== 'cancelled')
    .map((b) => {
      // Finance attributes a multiple to the last game, only once all dates are known.
      const dated = b.selections
        .filter((s) => s.eventAt || s.eventDate)
        .map((s) => ({
          choice: s,
          day: s.eventAt ? dateOf(Date.parse(s.eventAt)) : s.eventDate!,
          time: s.eventAt ? Date.parse(s.eventAt) : null,
        }));
      const event =
        dated.length === b.selections.length
          ? dated
              .sort(
                (a, b) => a.day.localeCompare(b.day) || (a.time ?? Infinity) - (b.time ?? Infinity),
              )
              .at(-1)
          : undefined;
      const s = event?.choice ?? b.selections[0];
      const open = b.state === 'open';
      const cost = b.stake == null ? null : Number(b.stake);
      // Match finance-transaction: only a full promotional credit has zero cash at risk.
      const credit = b.freebetId ? credits.get(b.freebetId) : undefined;
      const funding: Entry['funding'] = !b.freebetId
        ? 'cash'
        : credit == null || b.stake == null
          ? 'unknown'
          : cents(credit) === cents(b.stake)
            ? 'promo'
            : 'hybrid';
      const partial =
        open &&
        (Number(b.returnAmount) !== 0 ||
          Number(b.profit) !== 0 ||
          (b.remaining != null && cost != null && Number(b.remaining) < cost));
      return {
        id: b.id,
        bet: b,
        coin: 'BRL' as const,
        entered: Date.parse(b.placedAt),
        time: event?.time ?? null,
        day: event?.day ?? '',
        name: labels.get(b.tipsterId ?? '') ?? 'Sem tipster',
        house: labels.get(b.bookmakerId ?? '') ?? 'Sem casa',
        event: s?.event || 'Bilhete #' + b.ticketNumber,
        choice:
          (s?.selection ?? '') + (b.selections.length > 1 ? ' +' + (b.selections.length - 1) : ''),
        game: (s?.event ?? b.id) + '|' + (event?.day ?? ''),
        sport: s?.sport || 'Sem esporte',
        league: 'Sem campeonato',
        source:
          b.channel === 'telegram'
            ? 'Telegram · Bilhetes'
            : b.channel === 'web'
              ? 'Web'
              : b.channel === 'import'
                ? 'Importação'
                : 'Origem pendente',
        odd: b.odds === null ? null : Number(b.odds),
        cost,
        funding,
        held:
          !open || funding === 'promo'
            ? 0
            : funding === 'unknown'
              ? null
              : b.remaining === null
                ? cost
                : Number(b.remaining),
        net: open && !partial ? null : Number(b.profit),
        fee: null,
        open,
        archived: bin.has(b.id),
      };
    });
}
export function by<T>(rows: T[], fn: (r: T) => string) {
  const g = new Map<string, T[]>();
  for (const r of rows) {
    const key = fn(r);
    if (!g.has(key)) g.set(key, []);
    g.get(key)!.push(r);
  }
  return [...g];
}
export function totals(rows: Entry[]) {
  const used = rows
    .filter((r) => r.net !== null)
    .sort(
      (a, b) =>
        Number(!a.day) - Number(!b.day) ||
        a.day.localeCompare(b.day) ||
        (a.time ?? Infinity) - (b.time ?? Infinity) ||
        a.entered - b.entered,
    );
  let net = 0,
    peak = 0,
    dip = 0,
    w = 0,
    l = 0,
    wins = 0,
    losses = 0,
    winRun = 0,
    lossRun = 0,
    cashNet = 0,
    cost = 0,
    held = 0,
    volume = 0,
    open = 0;
  let missing = false;
  const units = new Set(rows.map((r) => r.coin));
  if (units.size > 1) throw Error('Separe as moedas antes de calcular os totais.');
  for (const r of rows) {
    if (r.cost === null || r.held === null || r.funding === 'unknown') missing = true;
    volume += r.cost ?? 0;
    held += r.held ?? 0;
    if (r.open) open++;
  }
  const series = [0];
  for (const r of used) {
    net += r.net!;
    if (r.funding !== 'promo') {
      cashNet += r.net!;
      cost += (r.cost ?? 0) - (r.held ?? 0);
    }
    peak = Math.max(peak, net);
    dip = Math.max(dip, peak - net);
    series.push(net);
    if (r.open || r.residual) continue;
    if (r.net! > 0) wins++;
    if (r.net! < 0) losses++;
    w = r.net! > 0 ? w + 1 : 0;
    l = r.net! < 0 ? l + 1 : 0;
    winRun = Math.max(w, winRun);
    lossRun = Math.max(l, lossRun);
  }
  const pm = rows.flatMap((r) => (r.pm ? [r.pm] : []));
  const fees = pm.length ? tradingFees(pm) : null;
  return {
    net,
    series,
    peak,
    dip,
    lossRun,
    winRun,
    open,
    residual: rows.filter((r) => r.residual).length,
    used,
    missing,
    volume,
    held,
    roi: !missing && cost > 0 ? cashNet / cost : null,
    hit: wins + losses ? wins / (wins + losses) : null,
    fees,
  };
}
export function account(
  state: Snapshot | null | undefined,
  w: Workspace,
  coin: Currency,
  rows: Entry[],
) {
  const bank = state?.bankroll,
    real = state?.real,
    balances = real?.balances,
    wm = walletWindow(state);
  const pm = coin === 'USD',
    sum = totals(rows);
  const value = pm ? (wm.blocked ? null : (balances?.portfolio ?? null)) : Number(w.bankroll);
  const cash = pm ? (wm.blocked ? null : (balances?.available ?? null)) : Number(w.available);
  const profit = pm ? portfolioResult(bank, value) : sum.net;
  const float = profit === null ? null : profit - sum.net;
  return {
    sum,
    value,
    cash,
    profit,
    float,
    positions: pm ? (wm.blocked ? null : (balances?.positionsValue ?? null)) : Number(w.exposure),
    seen: pm ? balances?.checkedAt : null,
  };
}
export function rangeRows(rows: Entry[], start: string, end: string) {
  return rows.filter((r) => r.day && r.day >= start && r.day <= end);
}
export function overlap(rows: Entry[]) {
  return by(
    rows.filter((r) => r.open),
    (r) => r.game,
  )
    .filter(([, list]) => new Set(list.map((r) => r.pm?.wallet || r.name)).size > 1)
    .map(([key, list]) => ({
      key,
      list,
      opposite: by(list, (r) => r.pm?.market || r.event).some(
        ([, a]) => new Set(a.map((r) => r.choice)).size > 1,
      ),
    }));
}

export function entryStatus(r: Entry) {
  return r.residual ? 'Saldo residual' : r.open ? 'Aberta' : 'Encerrada';
}

export function reconciliation(rows: Entry[], resolved?: Set<string>, marks?: Map<string, Mark>) {
  const pending = rows.filter(
    ({ pm }) =>
      pm &&
      pm.pnl === undefined &&
      (pm.exitPending ||
        pm.saleChecks?.some(
          (c) => c.status === 'pending' && !pm.sales?.some((s) => s.orderId === c.orderId),
        )),
  );
  const closing = rows.filter(
    (r) => r.open && r.pm && (r.pm.marketResolvedAt || resolved?.has(r.pm.token)),
  );
  const untracked = rows.filter(
    (r) =>
      r.open && r.pm && marks && resolved && !marks.has(r.pm.token) && !resolved.has(r.pm.token),
  );
  const redeem = rows.filter(
    (r) => r.pm && r.pm.pnl === undefined && resolved?.has(r.pm.token) && !r.pm.redemptionTx,
  );
  const review = [...new Set([...closing, ...pending, ...untracked, ...redeem])];
  return { closing, pending, untracked, redeem, review };
}
