import { it, expect } from 'vitest';
import { capitalReplay } from '../../packages/db/src/trial-capital.js';
import { tryEntry, type PickRow } from '../../apps/worker/src/polymarket-trial.js';
import type { CapitalQuote } from '../../packages/shared/src/trial-capital.js';
const rules = {
  stake: 5,
  minOdd: 1.15,
  maxOdd: 3.5,
  maxOddDrop: 0.15,
  paperCapital: 1000,
  paperUniverse: 1,
  autoSell999: 1,
  minExitPrice: 0,
  maxExposure: 0,
  maxOpen: 0,
  telegramChatId: 0,
};
const initial: PickRow = {
  name: 'A',
  wallet: 'w',
  token: 't',
  market: 'X',
  category: 'Y',
  side: 'A',
  signal: 1,
  slug: 'x',
  price: 0.5,
};
const book = {
  asset_id: 't',
  min_order_size: '5',
  asks: [
    { price: '0.5', size: '5' },
    { price: '0.52', size: '10' },
  ],
};
const fee = { rate: 0.04, exponent: 1 };
function quote(overrides: Partial<CapitalQuote> = {}): CapitalQuote {
  const quotes: CapitalQuote[] = [];
  tryEntry({ ...initial }, rules, { cash: 1, open: 0, exposure: 0 }, book, fee, 10, (v) =>
    quotes.push(v),
  );
  return { ...quotes[0]!, ...overrides };
}
it('prices the observed depth, share minimum and fees without changing the decision', () => {
  const q = quote();
  expect(q.fills).toHaveLength(2);
  expect(q.fills[0]).toEqual({ stake: 2.5, fees: 0.05, odd: 2 });
  expect(q.fills[1]!.odd).toBeLessThan(2);
  expect(q.fills[1]!.fees).toBeCloseTo(0.098);
  const p = { ...initial },
    account = { cash: 5, open: 1, exposure: 5 };
  const captures: CapitalQuote[] = [];
  tryEntry(p, { ...rules, maxOpen: 1 }, account, book, fee, 100, (q) => captures.push(q));
  expect(captures[0]).toMatchObject({ otherLimit: true, cash: 5 });
  expect(p.waitReason).toBe('Saldo virtual insuficiente');
  expect(account).toEqual({ cash: 5, open: 1, exposure: 5 });
  tryEntry({ ...initial }, rules, account, book, fee, 900001, (q) => captures.push(q));
  expect(captures).toHaveLength(1);
});
it('keeps the four scenarios apart, releases only confirmed proceeds and respects zero payouts', () => {
  const r = capitalReplay(5.1);
  const apply = (token: string, at: number, declined: boolean, payout: number | null = null) =>
    r.apply({ token, at, declined, payout, quote: payout === null ? quote() : null });
  apply('a', 10, false);
  apply('a', 11, true);
  apply('b', 12, true);
  expect(r.report().scenarios[2]).toMatchObject({
    open: 1,
    closed: 0,
    duplicates: 1,
    insufficient: 1,
  });
  apply('a', 20, false, 1);
  apply('c', 30, true);
  apply('b', 40, false, 0);
  const [low, mid, normal, free] = r.report().scenarios;
  expect(low).toMatchObject({ missing: 4, open: 0, closed: 0 });
  expect(mid).toMatchObject({ open: 1, closed: 2, duplicates: 1, insufficient: 0 });
  expect(normal).toMatchObject({
    open: 1,
    closed: 1,
    fromDeclines: 1,
    declinedClosed: 0,
    insufficient: 1,
  });
  expect(free).toMatchObject({
    open: 1,
    closed: 2,
    fromDeclines: 2,
    declinedClosed: 1,
    insufficient: 0,
  });
  expect(free!.declinedNet).toBeCloseTo(-5.098);
  expect(free!.peakFunding).toBeCloseTo(10.196);
  expect(free!.net).toBeCloseTo(normal!.net - 5.098);
});
it('removes only the funding constraint and never assumes unpriced entries', () => {
  const r = capitalReplay(0);
  for (const [i, q] of [quote({ maxExposure: 5 }), quote(), quote({ maxOpen: 1 })].entries())
    r.apply({ token: String(i), at: 10 + i, quote: q, declined: true, payout: null });
  expect(r.report().scenarios[3]).toMatchObject({ open: 1, limits: 2, fees: 0.098 });
  expect(r.report().scenarios[2]).toMatchObject({ open: 0, insufficient: 2, limits: 1 });
});
