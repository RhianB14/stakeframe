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
it('observes a smaller feasible stake only in the audit, leaving the queue intact', () => {
  const p = { ...initial },
    a = { cash: 6, open: 0, exposure: 0 };
  const thin = { ...book, asks: book.asks.slice(0, 1) };
  tryEntry(p, rules, a, thin, fee, 123, () => {
    throw Error('unexpected purchase');
  });
  expect(p.waitReason).toMatch(/Liquidez/);
  expect(p.alternative).toEqual({ at: 123, stake: 2.5, cause: 'liquidity', odd: 2, fees: 0.05 });
  tryEntry(p, rules, a, thin, fee, 124, () => {});
  expect(p.alternative?.at).toBe(123);
  expect(a.cash).toBe(6);
  tryEntry(p, rules, a, book, fee, 125, () => {});
  expect(p.alternative).toBeUndefined();
  expect(p.at).toBe(125);
});
it('isolates the upper odds cap, retaining fees, stake, risk and available cash', () => {
  const wide = { ...book, asks: [{ price: '0.2', size: '100' }] };
  for (const [cash, open, expected] of [
    [5, 0, false],
    [6, 1, false],
    [6, 0, true],
  ] as const) {
    const p = { ...initial };
    const a = { cash, open, exposure: 0 };
    tryEntry(p, { ...rules, maxOpen: 1 }, a, wide, fee, 10, () => {});
    expect(p.waitReason).toMatch(/Odd acima/);
    expect(!!p.alternative).toBe(expected);
    if (expected)
      expect(p.alternative).toMatchObject({ at: 10, stake: 5, cause: 'odds', odd: 5, fees: 0.16 });
    expect(p.at).toBeUndefined();
    expect(a).toEqual({ cash, open, exposure: 0 });
  }
});
it('records no theoretical return for insufficient depth or a failed minimum', () => {
  for (const asks of [[], [{ price: '0.5', size: '2' }]]) {
    const p = { ...initial };
    tryEntry(p, rules, { cash: 30, open: 0, exposure: 0 }, { ...book, asks }, fee, 20, () => {});
    expect(p.alternative).toBeUndefined();
  }
});
it('keeps the worst funded price for audit only, even when the average would pass', () => {
  const p = { ...initial };
  const cash = { cash: 7, exposure: 0, open: 0 };
  const ladder = {
    ...book,
    asks: [
      { price: '0.5', size: '9' },
      { price: '0.625', size: '10' },
    ],
  };
  tryEntry(p, rules, cash, ladder, fee, 150, () => {
    throw Error('should not enter');
  });
  expect(p.auditFill).toMatchObject({ at: 150, stake: 5, floor: 1.6 });
  expect(p.auditFill?.odd).toBeCloseTo(1.96);
  expect(p.waitReason).toMatch(/Liquidez/);
  expect(cash).toEqual({ cash: 7, exposure: 0, open: 0 });
  const short = { ...initial };
  tryEntry(short, rules, { ...cash, cash: 5 }, ladder, fee, 150, () => {});
  expect(short.auditFill).toBeUndefined();
  tryEntry(p, rules, cash, book, fee, 160, () => {});
  expect(p.auditFill).toBeUndefined();
  expect(p.at).toBe(160);
});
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
