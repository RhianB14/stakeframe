import { createHash } from 'node:crypto';
import type { ClutchAlert } from '@stakeframe/shared';
import {
  classifyTrial,
  closeTrial,
  tryEntry,
  type PickRow,
  type Rules,
  type Trade,
  type marketData,
} from './polymarket-trial.js';

export const lifetime = 900_000;
export type Strategy = 'smart' | 'ai' | 'both';
export type Decision = PickRow & {
  strategy: Strategy;
  signalId: string;
  stage: 'queue' | 'open' | 'closed' | 'skipped';
  aiAt?: number;
  smartAt?: number;
  source?: string;
  sold?: number;
  probability?: number;
  confidence?: number;
  edge?: number;
  payout?: number;
  deadline: number;
};
export type Balance = { cash: number; open: number; exposure: number };
type MarketBook = Pick<Awaited<ReturnType<typeof marketData>>, 'books' | 'markets'>;
const normalized = (v: string) => v.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
export function resolveAlert(a: ClutchAlert, event: unknown): Decision {
  const p: Decision = {
    wallet: 'ai',
    name: 'CLUTCH',
    strategy: 'ai',
    signalId: String(a.id),
    signal: a.sent,
    aiAt: a.sent,
    deadline: a.sent + lifetime,
    token: '',
    market: a.slug,
    side: a.side,
    price: a.price,
    category: classifyTrial(a.slug, a.slug),
    slug: a.slug,
    probability: a.probability,
    confidence: a.confidence,
    stage: 'skipped',
    reason: 'Vencedor não identificado com segurança',
  };
  if (
    !event ||
    typeof event !== 'object' ||
    !('slug' in event) ||
    event.slug !== a.slug ||
    !('markets' in event) ||
    !Array.isArray(event.markets)
  )
    return p;
  const matches = event.markets.filter((m) => m?.sportsMarketType === 'moneyline');
  if (matches.length !== 1) return p;
  const m = matches[0];
  try {
    const sides: unknown = JSON.parse(m.outcomes),
      tokens: unknown = JSON.parse(m.clobTokenIds);
    if (
      !Array.isArray(sides) ||
      !Array.isArray(tokens) ||
      sides.length !== 2 ||
      tokens.length !== 2 ||
      !tokens.every((t) => typeof t === 'string' && /^\d{1,78}$/.test(t)) ||
      new Set(tokens).size !== 2 ||
      !sides.every((s) => typeof s === 'string') ||
      new Set(sides.map(normalized)).size !== 2
    )
      return p;
    const i = sides.map(normalized).indexOf(normalized(a.side));
    if (i < 0) return p;
    p.token = tokens[i]!;
    p.side = sides[i]!;
    p.market = typeof m.question === 'string' ? m.question : a.slug;
    p.category = classifyTrial(a.slug, p.market);
    if (m.closed || m.acceptingOrders === false) {
      p.reason = 'Mercado indisponível';
      return p;
    }
    delete p.reason;
    p.stage = 'queue';
  } catch {
    return p;
  }
  return p;
}

export function smartDecision(t: Trade): Decision {
  const signal = t.timestamp * 1000,
    source = t.proxy_wallet.toLowerCase();
  return {
    wallet: 'smart',
    name: 'Smart Money',
    strategy: 'smart',
    signal,
    smartAt: signal,
    deadline: signal + lifetime,
    source,
    signalId: createHash('sha256')
      .update(
        JSON.stringify([
          source,
          t.token_id,
          t.timestamp,
          t.id,
          t.transaction_hash,
          t.size,
          t.price,
        ]),
      )
      .digest('hex'),
    token: t.token_id,
    market: t.title ?? t.event_slug ?? '',
    side: t.outcome ?? '',
    slug: t.event_slug ?? '',
    price: t.price,
    category: classifyTrial(t.event_slug ?? '', t.title ?? ''),
    stage: 'queue',
  };
}

// Matching is based on the exact outcome token. Both observations must still be fresh.
// Never copy a previous fill or use the earlier quote as the execution price.
export function agreements(rows: Decision[], now: number) {
  const ai = rows.filter(
    (p) =>
      p.strategy === 'ai' &&
      p.token &&
      p.deadline > now &&
      p.signal <= now &&
      (p.stage === 'queue' || p.stage === 'open'),
  );
  const both: Decision[] = [];
  for (const s of rows) {
    if (
      s.strategy !== 'smart' ||
      s.sold ||
      s.deadline <= now ||
      s.signal > now ||
      s.stage === 'closed'
    )
      continue;
    for (const a of ai) {
      if (a.token !== s.token) continue;
      both.push({
        strategy: 'both',
        wallet: 'both',
        name: 'Concordância',
        signalId: a.signalId + '-' + s.signalId,
        token: a.token,
        side: a.side,
        market: a.market,
        slug: a.slug,
        category: a.category,
        signal: Math.max(a.signal, s.signal),
        deadline: Math.min(a.deadline, s.deadline),
        price: a.signal >= s.signal ? a.price : s.price,
        aiAt: a.signal,
        smartAt: s.signal,
        source: s.source!,
        probability: a.probability!,
        confidence: a.confidence!,
        stage: 'queue',
      });
    }
  }
  return both;
}
export function skip(p: Decision, reason: string) {
  p.stage = 'skipped';
  p.reason = reason;
  delete p.waitReason;
}
export function evaluate(p: Decision, r: Rules, account: Balance, data: MarketBook, now: number) {
  const market = data.markets.get(p.token),
    book = data.books.get(p.token);
  if (!p.start && market?.timing?.start) p.start = market.timing.start;
  if (p.stage === 'open') {
    if (market?.payout !== undefined) {
      p.payout = market.payout;
      closeTrial(p, now, market.payout);
    } else if (market && !market.closed && book && r.autoSell999 === 1)
      closeTrial(p, now, undefined, book, 0.999);
    if (p.settled) p.stage = 'closed';
    return;
  }
  if (p.stage !== 'queue') return;
  if (now >= p.deadline) return skip(p, 'Prazo encerrado · ' + (p.waitReason ?? '15 min'));
  if (p.sold) return skip(p, 'Carteira vendeu antes da entrada');
  if (market?.closed) return skip(p, 'Mercado encerrado');
  if (!market || !market.fee || !book) {
    p.waitReason = !market
      ? 'Aguardando mercado'
      : !book
        ? 'Aguardando ofertas'
        : 'Aguardando taxa';
    return;
  }
  delete p.waitReason;
  delete p.edge;
  const balance = { ...account },
    candidate = { ...p };
  tryEntry(candidate, r, balance, book, market.fee, now);
  if (!candidate.at || !candidate.odd || !candidate.stake) {
    if (candidate.waitReason?.startsWith('Liquidez insuficiente')) {
      p.waitReason = candidate.waitReason;
      return;
    }
    return skip(p, candidate.waitReason ?? 'Fora das regras de entrada');
  }
  if (p.probability !== undefined) {
    const unitCost =
      (candidate.stake + (candidate.entryFee ?? 0)) / (candidate.odd * candidate.stake);
    p.edge = (p.probability - unitCost) * 100;
    if (p.edge <= 1e-9) {
      p.waitReason = 'Sem vantagem após taxas';
      return;
    }
  }
  Object.assign(p, candidate, { stage: 'open' });
  delete p.waitReason;
  Object.assign(account, balance);
}
