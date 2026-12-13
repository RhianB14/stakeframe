import { expect, it } from 'vitest';
import {
  agreements,
  evaluate,
  lifetime,
  resolveAlert,
  smartDecision,
} from '../../apps/worker/src/clutch-engine.js';
import { clutchBatchSchema } from '../../packages/shared/src/clutch-trial.js';

const sent = 1_800_000_000_000;
const alert = {
  id: 7,
  sent,
  slug: 'a-vs-b',
  side: 'Alpha',
  probability: 0.62,
  confidence: 4,
  price: 0.61,
};
const market = {
  sportsMarketType: 'moneyline',
  closed: false,
  acceptingOrders: true,
  question: 'Alpha vs Beta',
  outcomes: '["Beta","Alpha"]',
  clobTokenIds: '["222","111"]',
};
const ai = () => resolveAlert(alert, { slug: alert.slug, markets: [market] });
const smart = (time: number, token = '111') =>
  smartDecision({
    proxy_wallet: '0x' + 'a'.repeat(40),
    token_id: token,
    timestamp: time / 1000,
    title: 'Alpha vs Beta',
    event_slug: alert.slug,
    side: 'BUY',
    outcome: 'Alpha',
    price: 0.61,
  });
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
const levels = (price: string, size = '50') => ({
  markets: new Map([
    ['111', { closed: false, fee: { rate: 0.05, exponent: 1 }, payout: undefined }],
  ]),
  books: new Map([
    ['111', { asset_id: '111', min_order_size: '1', asks: [{ price, size }], bids: [] }],
  ]),
});

it('requires a unique winner market, exact outcome and event slug', () => {
  expect(ai()).toMatchObject({ stage: 'queue', token: '111' });
  for (const markets of [
    [market, market],
    [{ ...market, sportsMarketType: 'child_moneyline' }],
    [{ ...market, outcomes: '["Alpha","Alpha"]' }],
    [{ ...market, clobTokenIds: '["111","111"]' }],
    [{ ...market, outcomes: '["Alpha junior","Beta"]' }],
  ]) {
    expect(resolveAlert(alert, { slug: alert.slug, markets }).stage).toBe('skipped');
  }
  expect(resolveAlert(alert, { slug: 'wrong', markets: [market] }).stage).toBe('skipped');
  expect(
    clutchBatchSchema.safeParse({ sampled: sent, alerts: [{ ...alert, slug: '../path' }] }).success,
  ).toBe(false);
  expect(
    clutchBatchSchema.safeParse({ sampled: sent, alerts: [alert], userId: 'other' }).success,
  ).toBe(false);
});
it('requires the same token with two live signals in either order, ignoring an earlier sale', () => {
  for (const dt of [30000, -30000]) {
    const s = smart(sent + dt);
    const result = agreements([ai(), s], sent + 35000);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      strategy: 'both',
      signal: sent + Math.max(dt, 0),
      deadline: sent + Math.min(dt, 0) + lifetime,
    });
    expect(agreements([ai(), { ...s, sold: sent + 32000 }], sent + 35000)).toHaveLength(0);
  }
  expect(
    agreements(
      [
        resolveAlert(alert, { slug: alert.slug, markets: [{ ...market, closed: true }] }),
        smart(sent),
      ],
      sent + 1,
    ),
  ).toEqual([]);
  expect(agreements([ai(), smart(sent, '222')], sent + 1)).toEqual([]);
  expect(agreements([ai(), smart(sent + 1000)], sent)).toEqual([]);
  expect(agreements([ai(), smart(sent + 1000)], sent + lifetime)).toEqual([]);
});
it('recalculates the net edge on every quote and charges cash only once', () => {
  const p = ai(),
    a = { cash: 1000, open: 0, exposure: 0 };
  evaluate(p, rules, a, levels('0.61'), sent + 3000);
  expect(p).toMatchObject({ stage: 'queue', waitReason: 'Sem vantagem após taxas' });
  expect(p.edge).toBeLessThan(0);
  expect(a.cash).toBe(1000);
  evaluate(p, rules, a, levels('0.60'), sent + 4000);
  expect(p).toMatchObject({ stage: 'open', entryFee: 0.1 });
  expect(p.edge).toBeCloseTo(0.8);
  expect(a.cash).toBeCloseTo(994.9);
  evaluate(p, rules, a, levels('0.60'), sent + 5000);
  expect(a.open).toBe(1);
  expect(a.cash).toBeCloseTo(994.9);
});
it('never simulates an expired, illiquid, sold or unfunded signal', () => {
  const a = { cash: 1000, open: 0, exposure: 0 },
    p = ai();
  evaluate(p, rules, a, levels('0.60', '1'), sent + 4000);
  expect(p.waitReason).toMatch(/Liquidez/);
  evaluate(p, rules, a, levels('0.60'), sent + lifetime);
  expect(p.stage).toBe('skipped');
  const s = smart(sent);
  s.sold = sent + 10;
  evaluate(s, rules, a, levels('0.60'), sent + 11);
  expect(s.stage).toBe('skipped');
  const b = ai();
  evaluate(b, rules, { ...a, cash: 5 }, levels('0.60'), sent + 1);
  expect(b.reason).toMatch(/Saldo/);
  expect(a.cash).toBe(1000);
});
