import { createHash } from 'node:crypto';
import { btcRound, paperBookExit, paperBookFill, type EntryAudit } from '@stakeframe/shared';
import type { PickRow, Trade, Rules, Book } from './polymarket-trial.js';

type Sale = { sold: number; net: number; last?: string };
export type Audit = EntryAudit & {
  snapshot?: string;
  leader?: { quantity: number; fraction: number; ids: string[]; latest: number };
  target?: Sale;
  follow?: Sale;
};

export function startAudit(p: PickRow, r: Rules, seen: number) {
  const round = btcRound(p.slug);
  p.lab = {
    seen,
    attempts: 0,
    quotes: [],
    credits: [],
    minOdd: r.minOdd,
    maxOdd: r.maxOdd,
    drop: r.maxOddDrop,
    ...(round ? { round } : {}),
  };
}

// Only the lots actually observed since the signal are known. Never infer the
// leader's inventory from the follower's stake. Overlapping feed pages repeat.
export function observeLots(p: PickRow, trades: Trade[], complete: boolean) {
  const a = p.lab;
  if (!a || a.officialAt || a.incomplete || a.followNet !== undefined) return;
  if (!complete) {
    a.incomplete = true;
    return;
  }
  const state = (a.leader ??= { quantity: 0, fraction: 0, ids: [], latest: 0 });
  for (const t of trades) {
    const at = t.timestamp * 1000;
    if (at < p.signal) continue;
    const key = digest(
      JSON.stringify([t.transaction_hash, t.id, t.timestamp, t.side, t.size, t.price]),
    );
    if (state.ids.includes(key)) continue;
    const qty = Number(t.size);
    if (
      !(qty > 0 && Number.isFinite(qty)) ||
      (!t.transaction_hash && !t.id) ||
      state.ids.length >= 128 ||
      at < state.latest
    ) {
      a.incomplete = true;
      break;
    }
    state.ids.push(key);
    state.latest = at;
    if (t.side === 'BUY') state.quantity += qty;
    else {
      if (state.quantity + 1e-8 < qty || state.quantity <= 0) {
        a.incomplete = true;
        break;
      }
      state.fraction += (1 - state.fraction) * Math.min(1, qty / state.quantity);
      state.quantity = Math.max(0, state.quantity - qty);
    }
  }
  if (!state.ids.length) a.incomplete = true;
}

function digest(s: string) {
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}
export function entryDepth(p: PickRow, book: Book, when: number) {
  const a = p.lab;
  if (!a || !p.stake || !p.odd) return;
  a.bookAt = when;
  const asks = book.asks
    .map((v) => [Number(v.price), Number(v.size)] as const)
    .filter(([price, size]) => price > 0 && price <= 1 && size > 0)
    .sort((l, r) => l[0] - r[0] || l[1] - r[1]);
  // Only another full fill at precisely the same price may reuse this quote.
  // A sweep through multiple price levels consumes the whole observed opportunity.
  const price = asks[0]?.[0];
  if (price) {
    const volume = asks.reduce((s, [v, q]) => (v === price ? s + v * q : s), 0);
    a.capacity = Math.max(1, Math.floor((volume + 1e-9) / p.stake));
    a.snapshot = digest(JSON.stringify(asks.filter(([v]) => v <= 1 / p.odd! + 1e-9)));
  }
}
export function shadowQuote(p: PickRow, book: Book, when: number) {
  const a = p.lab;
  if (!a || !p.at || !p.stake || !p.fee || a.officialAt || when <= p.at) return;
  if (a.round && when >= a.round + 300000) return;
  for (const seconds of [5, 15, 30, 60]) {
    const late = when - p.at - seconds * 1000;
    if (late < 0 || late >= 10000 || a.quotes.some((q) => q.seconds === seconds)) continue;
    const f = paperBookFill(
      book.asks,
      p.stake,
      Number(book.min_order_size),
      a.minOdd,
      a.maxOdd,
      a.drop > 0 ? 1 / p.price - a.drop : 0,
      p.fee,
    );
    a.quotes.push({
      seconds,
      at: when,
      ...(f.odd
        ? { cost: (p.stake + (f.fees ?? 0)) / (p.stake * f.odd) }
        : { reason: f.reason ?? 'Sem oferta' }),
    });
  }
}

// These are independent exits from the SAME entry. No branch can change the
// primary position or send an order. Payout zero is an actual resolution.
export function shadowExit(
  p: PickRow,
  book: Book | undefined,
  payout: number | undefined,
  at: number,
  min: number,
) {
  const a = p.lab;
  if (!a || !p.at || !p.stake || !p.odd || !p.fee || a.officialAt) return;
  const shares = p.stake * p.odd,
    cost = p.stake + (p.entryFee ?? 0);
  if (payout !== undefined) {
    a.payout = payout;
    a.officialAt = at;
    a.holdNet = shares * payout - cost;
  }
  for (const mode of ['target', 'follow'] as const) {
    const row = (a[mode] ??= { sold: 0, net: 0 });
    const field = mode === 'target' ? 'targetNet' : 'followNet';
    if (a[field] !== undefined) continue;
    const fraction = mode === 'target' || p.exit ? 1 : (a.leader?.fraction ?? 0);
    const requested = shares * fraction - row.sold;
    if (payout === undefined && requested > 1e-9 && book?.bids) {
      const fill = paperBookExit(
        book.bids,
        requested,
        Number(book.min_order_size),
        mode === 'target' ? 0.999 : min,
        p.fee,
      );
      if (fill && row.last !== digest(fill.fingerprint)) {
        row.sold += fill.filled;
        row.net += fill.proceeds;
        row.last = digest(fill.fingerprint);
      }
    }
    if (payout !== undefined || row.sold >= shares - 1e-9)
      a[field] = row.net + Math.max(0, shares - row.sold) * (payout ?? 0) - cost;
  }
  if (a.officialAt) {
    delete a.leader;
    delete a.target;
    delete a.follow;
  }
}

export function auditCredit(
  p: PickRow,
  at: number,
  before: { filled: number; received: number; fees: number },
  official: boolean,
) {
  if (!p.lab || !p.stake || !p.odd) return;
  const shares = (official ? p.stake * p.odd : (p.filled ?? 0)) - before.filled;
  if (shares > 1e-9)
    p.lab.credits.push({
      at,
      shares,
      gross: (p.received ?? 0) - before.received,
      fee: (p.fees ?? 0) - before.fees,
      kind: official ? 'Resolução' : p.exit ? 'Tipster' : '99,9¢',
    });
}
