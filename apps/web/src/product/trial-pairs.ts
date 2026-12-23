import {
  TRIAL_PAIR_LIMIT,
  positionRealized,
  positionState,
  type TrialReport,
  type RealPosition,
} from '@stakeframe/shared';

type Sample = TrialReport['latest'][number];
type Identity = Pick<RealPosition, 'orderId' | 'token' | 'wallet' | 'signalAt' | 'side'>;
function key(wallet: string | undefined, token: string | undefined, signal: number | undefined) {
  if (!wallet || !token?.trim() || !signal || !Number.isSafeInteger(signal) || signal <= 0)
    return '';
  return JSON.stringify([wallet.toLowerCase(), token, signal]);
}

// A token is a specific outcome. Match the signal time, never the later execution time.
export function compareSample<T extends Identity>(wallet: string, rows: Sample[], real: T[]) {
  const owner = wallet.toLowerCase();
  const candidates = new Map<string, Map<string, T>>();
  const references = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const r of real) {
    const k = key(r.wallet, r.token, r.signalAt);
    const before = references.get(r.orderId);
    if (before !== undefined && before !== k) conflicts.add(r.orderId);
    references.set(r.orderId, k);
    if (!k || r.wallet.toLowerCase() !== owner) continue;
    const orders = candidates.get(k) ?? new Map<string, T>();
    const prior = orders.get(r.orderId);
    if (prior && prior.side.trim().toLowerCase() !== r.side.trim().toLowerCase())
      conflicts.add(r.orderId);
    orders.set(r.orderId, r);
    candidates.set(k, orders);
  }
  const keys = rows.map((r) => key(r.wallet, r.token, r.signal));
  const repeated = new Set<string>(),
    seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) repeated.add(k);
    seen.add(k);
  }
  return rows.map((sample, i) => {
    const k = keys[i]!;
    const orders = candidates.get(k);
    const single = orders?.values().next().value;
    const missing =
      !k ||
      sample.wallet?.toLowerCase() !== owner ||
      !sample.side.trim() ||
      (single && (!single.side.trim() || !single.orderId.trim()));
    const ambiguous =
      sample.repeatedSignal ||
      repeated.has(k) ||
      (orders?.size ?? 0) > 1 ||
      (single && conflicts.has(single.orderId)) ||
      (single && single.side.trim().toLowerCase() !== sample.side.trim().toLowerCase());
    const reason = missing
      ? 'Dados incompletos'
      : ambiguous
        ? 'Associação ambígua'
        : !single
          ? 'Sem par na carteira'
          : '';
    return { sample, match: reason ? undefined : single, reason };
  });
}

export type PairRange = { from: string; to: string };
export function validPairReport(
  report: TrialReport,
  wallet: string,
  category: string,
  range: PairRange,
  started?: string,
) {
  const scope = report.pairing;
  return (
    !!scope &&
    (!started || started === report.started) &&
    scope.wallet === wallet.toLowerCase() &&
    scope.category === (category || null) &&
    scope.from === (range.from || null) &&
    scope.to === (range.to || null) &&
    !scope.limited &&
    report.latest.length === report.matched &&
    report.latest.length <= TRIAL_PAIR_LIMIT &&
    report.latest.every(
      (r) => r.wallet?.toLowerCase() === scope.wallet && (!category || r.category === category),
    )
  );
}

export function comparePeriod(wallet: string, samples: Sample[], real: RealPosition[]) {
  const rows = compareSample(wallet, samples, real);
  let matched = 0,
    missing = 0,
    ambiguous = 0,
    unmatched = 0,
    odd = 0,
    fees = 0,
    trialFees = 0,
    realFees = 0,
    settled = 0,
    trialNet = 0,
    realNet = 0,
    fallback = 0;
  for (const { sample, match, reason } of rows) {
    if (!sample.start) fallback++;
    if (!match) {
      if (reason === 'Dados incompletos') missing++;
      else if (reason === 'Associação ambígua') ambiguous++;
      else unmatched++;
      continue;
    }
    matched++;
    odd += match.odd - sample.odd;
    if (match.entryFees !== undefined) {
      fees++;
      trialFees += sample.entryFee;
      realFees += match.entryFees;
    }
    const net = positionRealized(match);
    if (
      sample.pnl !== undefined &&
      sample.settled !== undefined &&
      positionState(match) === 'settled' &&
      net !== undefined
    ) {
      settled++;
      trialNet += sample.pnl;
      realNet += net;
    }
  }
  return {
    rows,
    matched,
    missing,
    ambiguous,
    unmatched,
    meanOdd: matched ? odd / matched : null,
    fees,
    trialFees,
    realFees,
    settled,
    trialNet,
    realNet,
    fallback,
  };
}
