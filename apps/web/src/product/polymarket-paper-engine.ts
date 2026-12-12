import type {
  polymarketTradeFeedSchema,
  polymarketPaperBooksSchema,
  RealBankroll,
  PolymarketLiquidityWait,
  RealPosition,
} from '@stakeframe/shared';
import { paperBookFill, paperBookExit, type PaperFee } from './polymarket-paper-fill.js';
import { recommendationSportOf } from './polymarket-sports.js';

type Trade = ReturnType<typeof polymarketTradeFeedSchema.parse>['trades'][number];
type Book = ReturnType<typeof polymarketPaperBooksSchema.parse>[number];
type Trader = { userName: string; copyEnabledAt?: number | undefined };

export const defaults = {
  // Zero keeps legacy paper sessions unlimited. Real execution never draws from this balance.
  paperCapital: 0,
  paperUniverse: 0,
  stake: 5,
  minOdd: 1.15,
  maxOdd: 3,
  maxOpen: 0,
  maxExposure: 0,
  maxOddDrop: 0,
  reinforcementMin: 0,
  maxPositionStake: 10,
  minExitPrice: 0,
  autoSell999: 0,
  telegramChatId: 0,
  telegramTestAt: 0,
  telegramEntry: 1,
  telegramClose: 1,
  telegramHourly: 1,
  telegramMidnight: 1,
};
export const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
export const odds = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
export type LogEvent = { at: number; title: string; detail?: string; lines?: string[] };
export type Entry = {
  feeSchedule?: PaperFee | undefined;
  entryFees?: number | undefined;
  eventDate?: string | undefined;
  timing?: { startsAt: string; phase: 'pregame' | 'live' | 'unknown' } | undefined;
  id: string;
  token: string;
  wallet: string;
  market: string;
  sport?: string | undefined;
  side: string;
  trader: string;
  at: number;
  odd: number;
  stake: number;
  reason?: string;
  executionAttempts?: number;
  decisionAt?: number;
  ruleAtDecision?: Pick<
    typeof defaults,
    'stake' | 'minOdd' | 'maxOdd' | 'maxOpen' | 'maxExposure' | 'maxOddDrop'
  >;
  pnl?: number;
  settledAt?: number;
  settlementLoggedAt?: number;
  exitPending?: boolean;
  exit?: { filled: number; proceeds: number; fingerprint: string };
  lastEntryAt?: number;
};
export type State = {
  bankroll?: RealBankroll;
  settings: typeof defaults;
  startedAt: number | null;
  entries: Entry[];
  real?: {
    checkedAt?: number;
    buyingPower?: number;
    balances?: {
      checkedAt: number;
      available: number | null;
      portfolio: number | null;
      positionsValue?: number | null;
    };
    rejected?: Entry[];
    blockedSignals?: Entry[];
    liquidityQueue?: PolymarketLiquidityWait[];
    annotations?: Record<
      string,
      { label: string; sport: string; note: string; startsAt?: string | null | undefined }
    >;
    closedOnly?: boolean;
    requestedAt: number | null;
    issue?: string;
    entries: (Entry & {
      shares: number;
      orderId: string;
      signalOdd?: number;
      signalAt?: number;
      executedAt?: number;
      confirmedAt?: number;
      sales?: RealPosition['sales'];
      received?: number;
      marketResolvedAt?: number;
      resolvedLoss?: true;
      closeReason?: 'auto-sell-999';
      targetSale?: { at: number; orderId: string; shares: number; received: number };
      closeOrderId?: string;
      manualSales?: RealPosition['manualSales'];
      redemptionTx?: string;
    })[];
  };
  log?: LogEvent[];
  reinforcementSeen?: string[];
  reinforcementPending?: Record<string, number>;
};

export function shortTipster(name: string) {
  const address = name.match(/^0x[\da-f]{40}/i)?.[0];
  if (address) return address.slice(0, 8) + '…' + address.slice(-4);
  return name.length > 26 ? name.slice(0, 23) + '…' : name;
}

export function eligiblePaperTrades(
  snapshot: State,
  trades: Trade[],
  traders: ReadonlyMap<string, Trader>,
) {
  const startedAt = snapshot.startedAt;
  if (startedAt === null) return [];
  const snapshotSeen = new Set([
    ...snapshot.entries.map((entry) => entry.id),
    ...(snapshot.reinforcementSeen ?? []),
  ]);
  const copied = new Map(
    snapshot.entries
      .filter((entry) => !entry.reason)
      .map((entry) => [entry.wallet.toLowerCase() + ':' + entry.token, entry]),
  );
  return [...trades]
    .sort((a, b) => a.timestamp - b.timestamp)
    .filter((trade) => {
      const trader = traders.get(trade.wallet.toLowerCase());
      if (
        !trader ||
        trade.side !== 'BUY' ||
        trade.price <= 0 ||
        trade.timestamp * 1000 < Math.max(startedAt, trader.copyEnabledAt ?? startedAt) ||
        snapshotSeen.has(trade.id)
      )
        return false;
      const prior = copied.get(trade.wallet.toLowerCase() + ':' + trade.tokenId);
      return (
        !prior ||
        (snapshot.settings.reinforcementMin > 0 &&
          prior.pnl === undefined &&
          prior.stake < snapshot.settings.maxPositionStake)
      );
    });
}

export function paperBalance(state: Pick<State, 'settings' | 'entries'>) {
  const initial = state.settings.paperCapital ?? 0;
  let cash = initial;
  for (const entry of state.entries) {
    if (entry.reason) continue;
    cash += entry.pnl ?? (entry.exit?.proceeds ?? 0) - entry.stake - (entry.entryFees ?? 0);
  }
  return { initial, cash: Math.round(cash * 1e8) / 1e8 };
}

export function paperStats(entries: Entry[]) {
  const data = new Map<
    string,
    {
      wallet: string;
      name: string;
      open: number;
      closed: number;
      net: number;
      cost: number;
      wins: number;
    }
  >();
  for (const row of entries) {
    if (row.reason) continue;
    const wallet = row.wallet.toLowerCase();
    const item = data.get(wallet) ?? {
      wallet,
      name: row.trader,
      open: 0,
      closed: 0,
      net: 0,
      cost: 0,
      wins: 0,
    };
    if (row.pnl === undefined) item.open++;
    else {
      item.cost += row.stake + (row.entryFees ?? 0);
      item.closed++;
      if (row.pnl > 0) item.wins++;
      item.net += row.pnl;
    }
    data.set(wallet, item);
  }
  return [...data.values()].sort(
    (a, b) =>
      Number(!a.closed) - Number(!b.closed) ||
      b.net - a.net ||
      b.closed - a.closed ||
      a.wallet.localeCompare(b.wallet),
  );
}

export function applyPaperEntries(
  current: State,
  trades: Trade[],
  traders: ReadonlyMap<string, Trader>,
  books: ReadonlyMap<string, Book>,
): State {
  const balance = paperBalance(current);
  const entries = [...current.entries];
  const seen = new Set(entries.map((entry) => entry.id));
  const reinforcementSeen = new Set(current.reinforcementSeen ?? []);
  const pending = { ...current.reinforcementPending };
  const log = [...(current.log ?? [])];
  const positions = new Map(
    entries.flatMap((entry, index) =>
      entry.reason ? [] : [[entry.wallet.toLowerCase() + ':' + entry.token, index] as const],
    ),
  );
  let open = entries.filter((entry) => !entry.reason && entry.pnl === undefined).length;
  let exposure = entries.reduce(
    (total, entry) =>
      !entry.reason && entry.pnl === undefined
        ? total + Math.round((entry.stake + (entry.entryFees ?? 0)) * 100)
        : total,
    0,
  );
  let changed = false;
  for (const trade of trades) {
    if (seen.has(trade.id) || reinforcementSeen.has(trade.id)) continue;
    const wallet = trade.wallet.toLowerCase();
    const selection = wallet + ':' + trade.tokenId;
    const priorIndex = positions.get(selection);
    const prior = priorIndex === undefined ? undefined : entries[priorIndex];
    const { minOdd, maxOdd, maxOpen, maxExposure, maxOddDrop, reinforcementMin, maxPositionStake } =
      current.settings;
    let stake = current.settings.stake;
    if (prior) {
      if (
        prior.pnl !== undefined ||
        prior.exitPending ||
        reinforcementMin <= 0 ||
        prior.stake >= maxPositionStake
      )
        continue;
      stake = Math.min(
        stake,
        (Math.round(maxPositionStake * 100) - Math.round(prior.stake * 100)) / 100,
      );
      if (stake <= 0) continue;
      reinforcementSeen.add(trade.id);
      changed = true;
      pending[selection] = (pending[selection] ?? 0) + trade.price * trade.quantity;
      if (pending[selection] + 1e-9 < reinforcementMin) continue;
    }
    const book = books.get(trade.tokenId);
    const odd = 1 / trade.price;
    const minAfterDrop = maxOddDrop > 0 ? odd - maxOddDrop : 0;

    const fill = book
      ? paperBookFill(
          book.asks,
          stake,
          Number(book.min_order_size),
          minOdd,
          maxOdd,
          minAfterDrop,
          trade.fee,
        )
      : { reason: 'Livro de ofertas indisponível para esta seleção.' };
    const stakeCents = Math.round((stake + (fill.fees ?? 0)) * 100);
    let reason = fill.reason;
    if (!reason && balance.initial > 0 && stake + (fill.fees ?? 0) > balance.cash + 1e-9)
      reason = 'Saldo simulado insuficiente.';
    if (!reason && !prior && maxOpen > 0 && open >= maxOpen)
      reason = 'Limite de posições abertas atingido.';
    if (!reason && maxExposure > 0 && exposure + stakeCents > Math.round(maxExposure * 100)) {
      reason = 'Limite de exposição simultânea atingido.';
    }
    changed = true;
    seen.add(trade.id);
    const appliedOdd = fill.odd ?? odd;
    if (prior && priorIndex !== undefined && !reason) {
      const totalStake = prior.stake + stake;
      entries[priorIndex] = {
        ...prior,
        stake: totalStake,
        entryFees: (prior.entryFees ?? 0) + (fill.fees ?? 0),
        feeSchedule: trade.fee ?? prior.feeSchedule,
        lastEntryAt: trade.timestamp * 1000,
        odd: (prior.stake * prior.odd + stake * appliedOdd) / totalStake,
      };
      delete pending[selection];
      log.push({
        at: trade.timestamp * 1000,
        title: 'Reforço simulado',
        detail: shortTipster(prior.trader) + ' · ' + prior.market + ' · ' + prior.side,
        lines: [
          'Stake adicional ' + currency.format(stake) + ' · Odd ' + odds.format(appliedOdd),
          'Stake acumulada ' + currency.format(totalStake),
        ],
      });
    } else {
      entries.push({
        id: trade.id,
        token: trade.tokenId,
        wallet: trade.wallet,
        market: trade.market,
        timing: trade.timing,
        eventDate: trade.eventDate,
        feeSchedule: trade.fee,
        entryFees: fill.fees,
        sport: recommendationSportOf({ eventSlug: trade.eventSlug, title: trade.market })?.label,
        side: trade.outcome,
        trader: traders.get(wallet)?.userName || trade.wallet,
        at: trade.timestamp * 1000,
        odd: appliedOdd,
        stake,
        ...(reason ? { reason } : {}),
      });
      if (!reason) {
        positions.set(selection, entries.length - 1);
        open += 1;
      }
    }
    if (!reason) {
      exposure += stakeCents;
      balance.cash -= stake + (fill.fees ?? 0);
    }
  }
  return changed
    ? {
        ...current,
        entries,
        log: log.slice(-500),
        reinforcementSeen: [...reinforcementSeen],
        reinforcementPending: pending,
      }
    : current;
}

export function applyPaperSettlements(
  current: State,
  at: number,
  resolutions: ReadonlyMap<string, { payout: number; at?: number }>,
  exits: ReadonlySet<string>,
  books: ReadonlyMap<string, Book>,
): State {
  const log = [...(current.log ?? [])];
  let changed = false;
  const entries = current.entries.map((entry) => {
    if (entry.reason || entry.pnl !== undefined) return entry;
    const shares = entry.stake * entry.odd;
    const remaining = shares - (entry.exit?.filled ?? 0);
    const resolution = resolutions.get(entry.id);
    if (resolution) {
      changed = true;
      return {
        ...entry,
        pnl:
          (entry.exit?.proceeds ?? 0) +
          remaining * resolution.payout -
          entry.stake -
          (entry.entryFees ?? 0),
        settledAt: resolution.at ?? at,
        settlementLoggedAt: at,
      };
    }
    if (current.startedAt === null || !exits.has(entry.id)) return entry;
    const book = books.get(entry.token);
    const fill = book?.bids
      ? paperBookExit(
          book.bids,
          remaining,
          Number(book.min_order_size),
          current.settings.minExitPrice,
          entry.feeSchedule,
        )
      : null;
    if (!fill || entry.exit?.fingerprint === fill.fingerprint) {
      if (entry.exitPending) return entry;
      changed = true;
      log.push({
        at,
        title: 'Saída aguardando liquidez',
        detail: shortTipster(entry.trader) + ' · ' + entry.market + ' · ' + entry.side,
      });
      return { ...entry, exitPending: true };
    }
    changed = true;
    const exit = {
      filled: (entry.exit?.filled ?? 0) + fill.filled,
      proceeds: (entry.exit?.proceeds ?? 0) + fill.proceeds,
      fingerprint: fill.fingerprint,
    };
    if (shares - exit.filled <= 1e-9) {
      return {
        ...entry,
        exit,
        pnl: exit.proceeds - entry.stake - (entry.entryFees ?? 0),
        settledAt: at,
        settlementLoggedAt: at,
      };
    }
    log.push({
      at,
      title: 'Saída parcial simulada',
      detail: shortTipster(entry.trader) + ' · ' + entry.market + ' · ' + entry.side,
      lines: [
        'Cotas vendidas ' + odds.format(fill.filled),
        'Cotas restantes ' + odds.format(shares - exit.filled),
      ],
    });
    return { ...entry, exit, exitPending: true };
  });
  return changed ? { ...current, entries, log: log.slice(-500) } : current;
}
