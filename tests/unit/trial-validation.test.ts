import { describe, expect, it } from 'vitest';
import { riskBook, brDay, eventKey, type Observation } from '../../packages/db/src/trial-risk.js';
import { simulate, strategies } from '../../packages/db/src/trial-strategies.js';
import {
  trialSelectionTiming,
  reconcileTrialLot,
  trialReconciliation,
  trialQuerySchema,
  type TrialGroup,
} from '../../packages/shared/src/index.js';
import { trialDigest, selectionAlert } from '../../apps/worker/src/trial-reports.js';
import { trialMarkets } from '../../apps/worker/src/trial-markets.js';

const base = Date.parse('2026-12-13T02:59:00Z');
function pick(change: Partial<Observation> = {}): Observation {
  return {
    wallet: 'alice',
    name: 'A',
    token: '1',
    market: 'Yandex vs Liquid - Game 2 Winner',
    side: 'Liquid',
    slug: 'dota-yandex-liquid',
    category: 'Dota 2',
    at: base,
    signal: base - 2000,
    stake: 5,
    entryFee: 0.1,
    fees: 0.1,
    price: 0.5,
    odd: 2,
    ...change,
  };
}
const loss = pick({ pnl: -5.1, settled: base + 1000, received: 0 });
const win = pick({ pnl: 4.7, settled: base + 1000, received: 10, fees: 0.3 });
const credit = { at: base + 1000, gross: 10, shares: 10, fee: 0.2, kind: 'Tipster' };
const recorded = {
  ...win,
  lab: {
    credits: [credit],
    seen: base,
    quotes: [],
    attempts: 1,
    minOdd: 1,
    maxOdd: 5,
    drop: 0.1,
    snapshot: '1',
    capacity: 1,
    bookAt: base,
  },
};
describe('shared Top 20 reconciliation', () => {
  it('reserves partial credits, audits fees and never spends a blocked purchase', () => {
    const s = simulate('top20', 11, new Set(['alice', 'bob', 'carl']));
    s.push(recorded);
    s.push(
      pick({
        token: '2',
        wallet: 'bob',
        received: 2,
        fees: 0.15,
        lab: {
          ...recorded.lab,
          credits: [{ ...credit, gross: 2, fee: 0.05, shares: 2 }],
        },
      }),
    );
    s.push({ ...recorded, token: '3', wallet: 'carl', at: base + 500 });
    const r = s.finish();
    expect(r).toMatchObject({
      entries: 2,
      rejectedCash: 1,
      closed: 1,
      reconciliation: {
        checked: 2,
        divergent: 0,
        incomplete: 0,
        active: ['alice', 'bob'],
        flagged: [],
        differences: [],
      },
    });
    expect(r.reconciliation?.expected?.cash).toBeCloseTo(10.6);
    expect(r.reconciliation?.expected?.fees).toBeCloseTo(0.45);
    expect(r.reconciliation?.expected?.net).toBeCloseTo(4.7);
    expect(r.reconciliation?.expected?.committed).toBeCloseTo(5.1);
  });
  it('flags offsetting errors per lot even when the totals agree', () => {
    const s = simulate('previous', 1000, new Set(['alice', 'bob']));
    s.push({ ...recorded, pnl: 4.8 });
    s.push({ ...recorded, wallet: 'bob', token: 'other', pnl: 4.6 });
    expect(s.finish().reconciliation).toMatchObject({
      divergent: 2,
      flagged: ['alice', 'bob'],
      differences: [],
    });
    const broken = simulate('top20', 1000, new Set(['alice']));
    broken.push({ ...recorded, fees: 0.2, pnl: 4.8 });
    expect(broken.finish().reconciliation).toMatchObject({
      divergent: 1,
      differences: ['cash', 'net', 'fees'],
    });
  });
  it('requires evidence even at zero, verifies losses, and checks scenario accounting', () => {
    expect(reconcileTrialLot(loss)).toBeUndefined();
    expect(reconcileTrialLot({ ...loss, lab: { credits: [] } })).toBeUndefined();
    expect(
      reconcileTrialLot({ ...loss, lab: { credits: [{ ...credit, at: base - 100 }] } }),
    ).toBeUndefined();
    expect(
      reconcileTrialLot({ ...loss, lab: { credits: [{ ...credit, fee: 0, gross: 0 }] } }),
    ).toMatchObject({ net: -5.1, divergent: false });
    const c = trialReconciliation(1000);
    c.accept(recorded);
    expect(
      c.finish({
        entries: 1,
        closed: 1,
        considered: 2,
        accounted: 1,
        cost: 5.1,
        fees: 0.3,
        net: 4.7,
        committed: 0,
        cash: 1000,
      }).differences,
    ).toEqual(['cash', 'counts']);
  });
  it('alerts once for a common member, ignores the old signal and other members', () => {
    const p = { ...recorded, slug: 'event', name: 'A', pnl: 9 };
    const text = trialDigest(
      [p, { ...p, wallet: 'bob' }, { ...p, signal: base - 6000 }],
      base - 3000,
      base + 2000,
      'hourly',
      3,
      1000,
      0,
      0,
      {
        url: 'local',
        queued: 0,
        skipped: 0,
        selection: {
          captured: base - 3000,
          date: '2026-12-12',
          version: 1,
          selected: ['alice'],
          old: ['alice'],
          url: 'local',
        },
      },
    ).join('');
    expect(text).toContain('1 com divergência · 0 sem dados suficientes');
  });
});
describe('trial validation', () => {
  const condition = '0x' + 'c'.repeat(64);
  const market = {
    conditionId: condition,
    clobTokenIds: '["1","2"]',
    events: [{ slug: 'dota-yandex-liquid-more-markets' }],
  };
  it('verifies the token and event independently, rejecting conflicting metadata', () => {
    const metadata = trialMarkets([market], ['1'], base);
    expect([...metadata]).toEqual([
      ['1', { condition, observed: base, event: 'dota-yandex-liquid', other: '2' }],
    ]);
    expect(trialMarkets([market, market], ['1'], base).size).toBe(0);
    expect(trialMarkets([{ ...market, clobTokenIds: '["1","1"]' }], ['1'], base).size).toBe(0);
    expect(trialMarkets([{ ...market, clobTokenIds: 'bad' }], ['1'], base).size).toBe(0);
    const multiple = trialMarkets(
      [{ ...market, events: [{ slug: 'aa' }, { slug: 'bb' }], clobTokenIds: '["1","2","3"]' }],
      ['1'],
      base,
    );
    expect(multiple.get('1')).toEqual({ observed: base });
  });
  it('limits offset to unsold shares, excludes closed bets and keeps credit and fees separate', () => {
    const book = riskBook(base + 3000);
    const pair = trialMarkets([market], ['1', '2'], base);
    book.push(
      pick({ auditMarket: pair.get('1')!, filled: 7, received: 4, fees: 0.2, feeRate: 0.03 }),
    );
    book.push(
      pick({
        token: '2',
        side: 'Yandex',
        auditMarket: pair.get('2')!,
        feeRate: 0,
        entryFee: 0,
        fees: 0,
      }),
    );
    book.push(win);
    const { risk, events, totals } = book.finish();
    expect(risk).toMatchObject({ pairs: 1, identified: 2, offset: 3, incomplete: 0 });
    expect(risk.atRisk).toBeCloseTo(6.2);
    expect(events[0]!.risk).toEqual(risk);
    expect(totals).toMatchObject({ net: 4.7, feeEstimated: 1, feeFree: 1, partial: 4 });
  });
  it('never offsets other wallets, markets, events, non-reciprocal tokens or future evidence', () => {
    for (const change of [
      { wallet: 'bob' },
      { slug: 'other' },
      { auditMarket: { observed: base, condition: 'other', other: '1' } },
      { auditMarket: { observed: base, condition, other: '3' } },
      { auditMarket: { observed: base + 1, condition, other: '1' } },
      { received: 2 },
    ]) {
      const book = riskBook(base);
      book.push(pick({ auditMarket: { observed: base, condition, other: '2' } }));
      book.push(
        pick({ token: '2', auditMarket: { observed: base, condition, other: '1' }, ...change }),
      );
      expect(book.finish().risk).toMatchObject({ pairs: 0, offset: 0 });
    }
  });
  it('retains risk on unidentified events, flags missing fees and caps offsets at cost', () => {
    const book = riskBook(base);
    book.push(pick({ slug: '', fees: Number.NaN }));
    book.push(pick({ slug: '', token: '3', fees: 0.3 }));
    book.push(pick({ odd: 4, auditMarket: { observed: base, condition, other: '2' } }));
    book.push(pick({ odd: 4, token: '2', auditMarket: { observed: base, condition, other: '1' } }));
    const { risk } = book.finish();
    expect(risk.incomplete).toBe(1);
    expect(risk.offset).toBeCloseTo(10.2);
    expect(risk.atRisk - risk.offset).toBeCloseTo(5.3);
  });
  it('separates settled entry and exit costs from partial credits, incomplete and stale quotes', () => {
    const book = riskBook(base + 400000);
    for (const p of [
      loss,
      win,
      pick({ received: 3, fees: 0.2, exitQuote: { at: base + 399000, price: 0.6, proceeds: 3 } }),
      pick({ exitQuote: { at: base, price: 0.8, proceeds: 8 } }),
      pick({ fees: NaN, slug: '' }),
    ])
      book.push(p);
    const { totals: t, events } = book.finish();
    expect(t).toMatchObject({
      entries: 5,
      closed: 2,
      open: 3,
      priced: 1,
      gross: 0,
      missing: 1,
      unlinked: 1,
      mismatch: 0,
    });
    expect(t.net).toBeCloseTo(-0.4);
    expect(t.marked).toBeCloseTo(0.8);
    expect(t.buyFees).toBeCloseTo(0.2);
    expect(t.sellFees).toBeCloseTo(0.2);
    expect(t.openFees).toBeCloseTo(0.3);
    expect(events).toHaveLength(1);
  });
  it('groups maps and opposite sides without joining unrelated events', () => {
    const b = riskBook(base + 4000);
    for (let i = 0; i < 382; i++)
      b.push({
        ...loss,
        wallet: String(i % 270),
        token: String(i % 3),
        slug: i % 2 ? loss.slug! : 'dota-yandex-liquid-more-markets',
      });
    const d = b.finish();
    expect(d.events[0]).toMatchObject({ entries: 382, wallets: 270, sides: 3 });
    expect(eventKey(pick({ slug: '' }))).toBe('');
  });
  it('ranks by seven explanatory factors, breaking ties deterministically and flagging gross reversals', () => {
    const b = riskBook(base + 60000);
    for (const wallet of ['z', 'a'])
      for (let i = 0; i < 20; i++) b.push({ ...win, wallet, slug: String(i), token: String(i) });
    b.push({ ...loss, wallet: 'k', received: 5.05, pnl: -0.05 });
    const d = b.finish();
    expect(d.eligible).toBe(2);
    expect(d.lossByFees).toBe(1);
    expect(d.portfolio.map((r) => r.wallet)).toEqual(['a', 'z', 'k']);
    expect(d.portfolio[0]).toMatchObject({ score: 50, legacy: 50, days: 1, goodDays: 1 });
    expect(d.portfolio[0]?.points).toHaveLength(7);
    expect(d.portfolio[2]?.score).toBeNull();
  });
  it('keeps partial linkage conservative and ignores the current BRT day', () => {
    const b = riskBook(base + 60000);
    for (let i = 0; i < 20; i++) b.push({ ...win, slug: i < 10 ? '' : String(i) });
    b.push({ ...loss, at: base + 60000, settled: base + 60000 });
    const row = b.finish().portfolio[0]!;
    expect(row.score).toBe(50);
    expect(row.days).toBe(1);
    expect(row.unlinked).toBe(10);
    expect(row.diversity).toBeCloseTo(1 - (11 ** 2 + 10) / 21 ** 2);
    expect(row.drawdownRate).toBeCloseTo(5.1 / 1094);
  });
  it('requires a prior observation for confirmation and never reuses an exhausted price snapshot', () => {
    const a = simulate('confirm', 100, undefined),
      b = simulate('pool', 100, undefined);
    for (const [i, ms] of [0, 0, 1000].entries()) {
      const p = {
        ...win,
        wallet: String(i),
        at: base + ms,
        lab: {
          snapshot: i === 1 ? 'b' : 'a',
          seen: base - 1,
          attempts: 1,
          quotes: [],
          credits: [],
          minOdd: 1,
          maxOdd: 5,
          drop: 0.1,
        },
      };
      a.push(p);
      b.push(p);
    }
    expect(a.finish()).toMatchObject({ entries: 1, blocked: 2 });
    expect(b.finish()).toMatchObject({ entries: 2, rejectedBook: 1 });
  });
  it('blocks only the affected league and applies a separate position limit', () => {
    const s = strategies(1000, [0, 0, 0, 0, 0, 0, 0, 6, 2], undefined, '', new Map());
    for (const [i, sport] of ['nba', 'nba', 'nhl', 'nfl', ''].entries())
      s.push(pick({ token: String(i), slug: sport ? sport + '-event-' + i : '' }));
    expect(s.finish().scenarios.find((sc) => sc.name === 'limits')).toMatchObject({
      entries: 2,
      blocked: 2,
      missing: 1,
      causes: [0, 0, 0, 0, 0, 0, 0, 1, 1],
    });
  });
  it('reports only new signals in a fixed group and keeps inactive members', () => {
    const result = trialDigest(
      [
        { ...win, slug: 'event', name: 'A', signal: base - 100 },
        { ...loss, slug: 'event', name: 'B', wallet: 'bob', signal: base - 8000 },
      ],
      base - 200,
      base + 2000,
      'hourly',
      2,
      1000,
      0,
      0,
      {
        url: 'local',
        queued: 0,
        skipped: 0,
        selection: {
          captured: base - 200,
          date: '2026-12-12',
          version: 1,
          selected: ['alice', 'bob'],
          old: ['bob'],
          url: 'local',
        },
      },
    ).join('');
    expect(result).toContain('Top 20 novo (2) · 1 entrada · 1 encerrada');
    expect(result).toContain('Top 20 anterior (1) · 0 entradas · 0 encerradas');
  });
  it('caps exposures until settlement and applies the daily stop only in its BRT day', () => {
    const sim = simulate('limits', 50, undefined, [6, 0, 0, 0, 0, 5, 0]);
    sim.push(loss);
    sim.push(pick({ token: '2', at: base + 500 }));
    sim.push(pick({ token: '3', at: base + 2000 }));
    sim.push(pick({ token: '4', at: base + 60000 }));
    expect(sim.finish()).toMatchObject({
      entries: 2,
      closed: 1,
      blocked: 2,
      causes: [1, 0, 0, 0, 0, 1, 0, 0, 0],
    });
    expect(brDay(base + 60000)).toBe(brDay(base) + 1);
  });
  it('respects event identity, orderbook depth, expiration, cash and prior timing', () => {
    const event = simulate('event', 10, undefined),
      all = simulate('pool', 10, undefined),
      btc = simulate('btc', 100, undefined);
    event.push(win);
    event.push({ ...loss, token: '2' });
    event.push({ ...loss, slug: '' });
    expect(event.finish()).toMatchObject({ entries: 1, blocked: 1, missing: 1 });
    all.push(win);
    all.push(loss);
    expect(all.finish().rejectedCash).toBe(1);
    const depth = simulate('pool', 100, undefined);
    depth.push(win);
    depth.push(loss);
    expect(depth.finish().rejectedBook).toBe(1);
    btc.push({ ...win, round: base - 300000 });
    btc.push(loss);
    expect(btc.finish()).toMatchObject({ entries: 0, blocked: 1, missing: 1 });
  });
  it('excludes pre-cut signals even if filled later and retains inactive members', () => {
    const group = {
      captured: base - 100,
      old: ['bob'],
      selected: ['alice', 'bob'],
      specialists: [],
    } as unknown as TrialGroup;
    const s = strategies(100, [], group, '', new Map());
    s.push(loss);
    s.push({ ...win, signal: base - 50 });
    const r = s.finish();
    expect(r.excluded).toBe(1);
    expect(r.forward[1]).toMatchObject({ wallet: 'bob', entries: 0 });
    expect(r.scenarios.find((v) => v.name === 'top20')).toMatchObject({
      entries: 1,
      members: 2,
      membersActive: 1,
    });
    expect(r.scenarios.find((v) => v.name === 'previous')?.entries).toBe(0);
  });
  it('audits unmatched depth, blocked capital and the best event without spending hypothetical returns', () => {
    const s = simulate('pool', 6, undefined);
    s.push(win);
    s.push({ ...loss, token: '2', at: base + 500 });
    s.push({ ...loss, token: '3', slug: 'another', at: base + 2000, settled: base + 2100 });
    s.push(pick({ token: '4', at: base + 3000 }));
    const result = s.finish();
    expect(result).toMatchObject({
      entries: 3,
      closed: 2,
      rejectedCash: 1,
      audit: {
        considered: 4,
        withoutBook: 4,
        unverifiedEntries: 3,
        skippedClosed: 1,
        skippedNet: -5.1,
        skippedCost: 5.1,
      },
    });
    expect(result.audit!.committed).toBeCloseTo(5.1);
    expect(result.audit!.withoutBestEvent).toBeCloseTo(-5.1);
    expect(result.cash).toBeCloseTo(0.5);
  });

  it('compares the same book across groups without reusing volume within a scenario', () => {
    const selected = Array.from({ length: 50 }, (_, i) => 'w' + i);
    const group = {
      captured: base - 5000,
      selected,
      old: ['w1', 'w49'],
      specialists: [],
    } as unknown as TrialGroup;
    const s = strategies(1000, [], group, '', new Map(), true);
    const lab = {
      snapshot: 'snap',
      capacity: 1,
      bookAt: base,
      seen: base - 2,
      attempts: 1,
      quotes: [],
      credits: [],
      minOdd: 1,
      maxOdd: 5,
      drop: 0.1,
    };
    s.push({ ...loss, wallet: 'w0' });
    s.push({ ...win, wallet: 'w1', lab });
    s.push({ ...win, wallet: 'w2', lab });
    s.push({ ...win, wallet: 'w49', lab: { ...lab, bookAt: base + 1 } });
    const result = s.finish();
    expect(result.forward).toHaveLength(50);
    expect(result.forward[49]).toMatchObject({ rank: 50, old: 2, entries: 1 });
    expect(result.scenarios.find((r) => r.name === 'top20')).toMatchObject({
      entries: 1,
      missing: 1,
      rejectedBook: 1,
      net: 4.7,
      audit: { considered: 3, withoutBook: 1, unverifiedEntries: 0 },
    });
    expect(result.scenarios.find((r) => r.name === 'previous')).toMatchObject({
      entries: 1,
      missing: 1,
      net: 4.7,
    });
    expect(result.scenarios.find((r) => r.name === 'top50')).toMatchObject({
      entries: 1,
      missing: 2,
      rejectedBook: 1,
    });
  });
  it('validates limits and separates old positions in the digest', () => {
    expect(
      trialQuerySchema.safeParse({ validation: '1', caps: '-1,0,0,0,0,0,0,0,0' }).success,
    ).toBe(false);
    const body = trialDigest(
      [
        { ...win, name: 'A', slug: 'event' },
        { ...loss, at: base + 500, slug: 'event', name: 'B' },
      ],
      base + 200,
      base + 2000,
      'hourly',
      2,
      1000,
      0,
      0,
    ).join('');
    expect(body).toContain('Entradas anteriores encerradas agora · 1');
    expect(body).toContain('Bruto das encerradas');
  });
});

describe('daily selection timing in Brasília', () => {
  const cut = Date.parse('2026-12-16T03:00:00Z'),
    hour = 3600000,
    created = cut - hour;
  it('distinguishes the first day, grace, missing, captured and paused runs', () => {
    expect(trialSelectionTiming(cut - 1, created, true)).toMatchObject({
      expected: '2026-12-15',
      state: 'first',
    });
    expect(trialSelectionTiming(cut + 600000, created, true, cut - 1).state).toBe('pending');
    expect(trialSelectionTiming(cut + 600001, created, true, cut - 1).state).toBe('overdue');
    expect(trialSelectionTiming(cut + hour, created, true, cut + 600000).state).toBe('ready');
    expect(trialSelectionTiming(cut + hour, created, false).state).toBe('paused');
  });
  it('warns on missing hourly closes and reports recovery once', () => {
    expect(selectionAlert(created, cut, cut + hour)).toContain('em atraso');
    expect(selectionAlert(cut, cut, cut + hour)).toBe('');
    expect(selectionAlert(created, cut, cut + hour, cut + 300000)).toBe('');
    const late = cut + hour + 300000;
    const notice = selectionAlert(created, cut + hour, cut + 2 * hour, late);
    expect(notice).toContain('01:05 BRT');
    const nextDay = cut + 24 * hour;
    expect(selectionAlert(created, nextDay - hour, nextDay, nextDay - 60000)).toContain(
      '23:59 BRT',
    );
    expect(selectionAlert(created, nextDay - hour, nextDay)).toContain('16/12/2026');
    expect(selectionAlert(created, cut + 2 * hour, cut + 3 * hour, late)).toBe('');
    const messages = trialDigest([], cut + hour, cut + 2 * hour, 'hourly', 2, 1000, 0, 0, {
      url: 'https://example.org',
      queued: 0,
      skipped: 0,
      selectionWarning: notice,
    });
    expect(messages.join(' ')).toContain(notice);
  });
});
