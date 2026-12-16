import { z } from 'zod';

const amounts = z.object({
  cash: z.number(),
  committed: z.number(),
  net: z.number(),
  fees: z.number(),
  cost: z.number(),
});
export const trialReconciliationSchema = z.object({
  checked: z.number().int().nonnegative(),
  incomplete: z.number().int().nonnegative(),
  divergent: z.number().int().nonnegative(),
  active: z.array(z.string()),
  flagged: z.array(z.string()),
  differences: z.array(z.enum(['cash', 'committed', 'net', 'fees', 'cost', 'counts'])),
  expected: amounts.nullable(),
});
type Reconciliation = z.infer<typeof trialReconciliationSchema>;
type Lot = {
  wallet: string;
  at?: number;
  settled?: number;
  stake?: number;
  odd?: number;
  entryFee?: number;
  fees?: number;
  pnl?: number;
  received?: number;
  lab?: { credits?: { at: number; gross: number; fee: number; shares: number }[] };
};
const differs = (a: number, b: number) => !Number.isFinite(a - b) || Math.abs(a - b) > 1e-6;
const amount = (v: number | undefined): v is number =>
  v !== undefined && Number.isFinite(v) && v >= 0;

// Rebuild proceeds from actual credits, never from the P&L used by the replay.
// A partially sold position is still reserved until final settlement.
export function reconcileTrialLot(p: Lot) {
  const done = p.settled != null;
  const credits = p.lab?.credits;
  if (
    !amount(p.stake) ||
    !p.stake ||
    !amount(p.odd) ||
    !p.odd ||
    !amount(p.at) ||
    !amount(p.entryFee) ||
    !amount(p.fees) ||
    !Array.isArray(credits) ||
    (done && (!credits.length || !amount(p.received) || !Number.isFinite(p.pnl)))
  )
    return;
  let gross = 0,
    fees = p.entryFee,
    shares = 0;
  for (const c of credits) {
    if (
      !c ||
      !amount(c.at) ||
      !amount(c.gross) ||
      !amount(c.fee) ||
      !amount(c.shares) ||
      c.at < p.at ||
      (done && c.at > p.settled!)
    )
      return;
    gross += c.gross;
    fees += c.fee;
    shares += c.shares;
  }
  const net = done ? gross - p.stake - fees : 0;
  const paid = p.stake + p.entryFee;
  const divergent =
    differs(gross, p.received ?? 0) ||
    differs(fees, p.fees) ||
    (done
      ? differs(shares, p.stake * p.odd) || differs(net, p.pnl!)
      : shares > p.stake * p.odd + 1e-6);
  return {
    divergent,
    net,
    fees,
    cost: done ? paid : 0,
    committed: done ? 0 : paid,
    cash: (done ? gross - (fees - p.entryFee) : 0) - paid,
  };
}

// One independent accumulator per shared bankroll. Never aggregate both groups.
export function trialReconciliation(capital: number) {
  const expected = { cash: capital, committed: 0, net: 0, fees: 0, cost: 0 };
  const active = new Set<string>(),
    flagged = new Set<string>();
  const fields = Object.keys(expected) as (keyof typeof expected)[];
  let checked = 0,
    divergent = 0,
    incomplete = 0,
    closed = 0;
  return {
    accept(p: Lot) {
      active.add(p.wallet);
      if (p.settled != null) closed++;
      const lot = reconcileTrialLot(p);
      if (!lot || lot.divergent) flagged.add(p.wallet);
      if (!lot) {
        incomplete++;
        return;
      }
      for (const key of fields) expected[key] += lot[key];
      if (lot.divergent) divergent++;
      else checked++;
    },
    finish(
      actual: z.infer<typeof amounts> & {
        entries: number;
        closed: number;
        accounted: number;
        considered: number;
      },
    ): Reconciliation {
      const differences: Reconciliation['differences'] = incomplete
        ? []
        : fields.filter((key) => differs(expected[key], actual[key]));
      if (
        actual.entries !== checked + incomplete + divergent ||
        closed !== actual.closed ||
        actual.accounted !== actual.considered
      )
        differences.push('counts');
      return {
        checked,
        incomplete,
        divergent,
        active: [...active],
        flagged: [...flagged],
        expected: incomplete ? null : expected,
        differences,
      };
    },
  };
}
