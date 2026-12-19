import { trialDigest } from '../../apps/worker/src/trial-reports.js';
import {
  classifyTrial,
  confirmTrialExits,
  closeTrial,
  tryEntry,
  type PickRow,
} from '../../apps/worker/src/polymarket-trial.js';
import { expect, it } from 'vitest';
import { createDatabase } from '../../packages/db/src/index.js';
import { hasFinalResolution } from '../../apps/api/src/polymarket-alerts-routes.js';
import { positionState } from '../../packages/shared/src/polymarket-trades.js';
import {
  reconciliation,
  totals,
  rangeRows,
  type Entry,
} from '../../apps/web/src/product/central-model.js';
import {
  paperBalance,
  defaults,
  applyPaperEntries,
  paperStats,
  type State,
} from '../../apps/web/src/product/polymarket-paper-engine.js';

it('keeps the extended restore deadline off the production database', async () => {
  const db = createDatabase('postgresql://localhost/unused');
  try {
    expect(db.pool.options).toMatchObject({ statement_timeout: 3000, query_timeout: 5000 });
    expect(db.createMigrationClient()).toMatchObject({
      connectionParameters: { statement_timeout: 30000, query_timeout: 35000 },
    });
    expect(db.createMigrationClient('snapshot')).toMatchObject({
      connectionParameters: {
        statement_timeout: 600000,
        query_timeout: 605000,
        lock_timeout: 10000,
      },
    });
    expect(() => db.createMigrationClient('restore')).toThrow('INVALID_RESTORE_TARGET');
  } finally {
    await db.close();
  }
});
it('allows cold table scans on the isolated restore client with bounded lock waits', async () => {
  const db = createDatabase('postgresql://restore-postgres:5432/stakeframe');
  const redirected = createDatabase('postgresql://restore-postgres:5432/stakeframe?host=postgres');
  try {
    expect(() => redirected.createMigrationClient('restore')).toThrow('INVALID_RESTORE_TARGET');
    expect(db.createMigrationClient('restore')).toMatchObject({
      connectionParameters: {
        statement_timeout: 900000,
        query_timeout: 905000,
        lock_timeout: 10000,
      },
    });
    expect(db.createMigrationClient('snapshot')).toMatchObject({
      connectionParameters: { statement_timeout: 600000, query_timeout: 605000 },
    });
  } finally {
    await redirected.close();
    await db.close();
  }
});
it('accepts closed, resolved markets and rejects contested or unavailable resolutions', () => {
  expect(hasFinalResolution({ closed: true, resolutionStatus: 'resolved' })).toBe(true);
  expect(hasFinalResolution({ closed: true, umaResolutionStatus: 'RESOLVED' })).toBe(true);
  expect(
    hasFinalResolution({
      closed: true,
      umaResolutionStatus: 'disputed',
      resolutionStatus: 'resolved',
    }),
  ).toBe(false);
  expect(hasFinalResolution({ closed: false, resolutionStatus: 'resolved' })).toBe(false);
  expect(hasFinalResolution({ closed: true })).toBe(false);
});
it('keeps fractions separate, preserves results and deduplicates pending checks', () => {
  const base = { odd: 2, stake: 5, shares: 10 };
  expect(positionState(base)).toBe('open');
  expect(positionState({ ...base, exit: { filled: 9.99, proceeds: 1, fingerprint: 'x' } })).toBe(
    'open',
  );
  expect(positionState({ ...base, exit: { filled: 9.997, proceeds: 1, fingerprint: 'x' } })).toBe(
    'residual',
  );
  expect(positionState({ ...base, pnl: -5 })).toBe('settled');
  const rows = [
    {
      day: '2026-12-11',
      net: null,
      cost: 5,
      held: 5,
      open: true,
      pm: { token: 'A', exitPending: true },
    },
    { day: '', net: -2, held: 0.002, cost: 5, residual: true },
    { day: '2026-12-14', net: 3, held: 0, cost: 5, pm: { token: 'B', pnl: 3, exitPending: true } },
  ] as unknown as Entry[];
  expect(totals(rows)).toMatchObject({ held: 5.002, net: 1, hit: 1, open: 1, residual: 1 });
  expect(rangeRows(rows, '2026-12-01', '2026-12-12')).toEqual([rows[0]]);
  expect(reconciliation(rows, new Set(['A', 'B']), new Map()).review).toEqual([rows[0]]);
});
it('charges fees to the virtual balance and only credits filled partial sales once', () => {
  const state: State = { settings: { ...defaults, paperCapital: 10 }, entries: [], startedAt: 1 };
  const trades = ['1', '2'].map((id) => ({
    id,
    wallet: 'abc',
    timestamp: 1,
    market: 'M',
    eventSlug: '',
    tokenId: id,
    outcome: 'yes',
    side: 'BUY' as const,
    price: 0.5,
    quantity: 10,
    tags: [],
    exposure: null,
    fee: { rate: 0.04, exponent: 1 },
  }));
  const books = new Map(
    trades.map((t) => [
      t.id,
      { asset_id: t.id, min_order_size: '1', asks: [{ price: '0.5', size: '100' }], bids: [] },
    ]),
  );
  const result = applyPaperEntries(state, trades, new Map([['abc', { userName: 'x' }]]), books);
  expect(result.entries[1]?.reason).toContain('Saldo simulado');
  expect(paperBalance(result).cash).toBe(4.9);
  const row = result.entries[0]!;
  row.exit = { filled: 1, proceeds: 0.4, fingerprint: 'a' };
  expect(paperBalance(result).cash).toBe(5.3);
  row.pnl = -4.7;
  expect(paperBalance(result).cash).toBe(5.3);
  expect(paperStats(result.entries)).toMatchObject([{ closed: 1, open: 0, cost: 5.1, net: -4.7 }]);
});

it('identifies Bitcoin five minute markets only from the specific slug and accounts for both fees', () => {
  expect(classifyTrial('btc-updown-5m-123', 'BTC')).toBe('Bitcoin · 5 min');
  expect(classifyTrial('btc-updown-15m-123', 'BTC')).toBe('Bitcoin');
  const row: PickRow = {
    wallet: 'alice',
    name: 'Alice',
    token: '1',
    market: 'BTC',
    side: 'Sim',
    category: 'Bitcoin · 5 min',
    slug: 'btc-updown-5m-123',
    signal: 1,
    price: 0.5,
  };
  const book = {
    asset_id: '1',
    min_order_size: '1',
    asks: [{ price: '0.5', size: '50' }],
    bids: [{ price: '0.7', size: '50' }],
  };
  const account = { cash: 1000, open: 0, exposure: 0 };
  const rules = { ...defaults, paperCapital: 1000, paperUniverse: 1 };
  tryEntry(row, rules, account, book, { rate: 0.04, exponent: 1 }, 900001);
  expect(row.at).toBeUndefined();
  tryEntry(row, rules, account, book, { rate: 0.04, exponent: 1 }, 1000);
  expect(account.cash).toBe(994.9);
  closeTrial(row, 2000, undefined, book);
  expect(row.fees).toBeCloseTo(0.184);
  expect(row.pnl).toBeCloseTo(1.816);
  closeTrial(row, 3000, 0);
  expect(row.pnl).toBeCloseTo(1.816);
});
it('follows a later page of closures, preserving unconfirmed exits on incomplete reads', async () => {
  const pick: PickRow = {
    wallet: 'abc',
    name: 'A',
    token: '51',
    market: 'M',
    side: 'yes',
    category: 'Test',
    slug: 'm',
    signal: 1000,
    price: 0.5,
    at: 2100,
    lastSell: 4200,
  };
  const pending = { ...pick, token: '52' };
  const signal = new AbortController().signal;
  const cursors: (string | null)[] = [];
  const readPage: typeof fetch = async (input) => {
    const params = new URL(String(input)).searchParams;
    const cursor = params.get('cursor');
    cursors.push(cursor);
    const data = cursor
      ? [{ proxy_wallet: 'abc', token_id: '51', last_event_at: 4 }]
      : Array.from({ length: 50 }, (_, i) => ({
          proxy_wallet: 'abc',
          token_id: String(i + 1),
          last_event_at: 5,
        }));
    return Response.json({ data, pagination: { next_cursor: 'next' } });
  };
  await confirmTrialExits('abc', [pick, pending], 130000, signal, readPage);
  expect(cursors).toEqual([null, 'next']);
  expect(pick.exit).toBe(true);
  expect(pending.lastSell).toBe(4200);
  await confirmTrialExits('abc', [pending], 130000, signal, async () =>
    Response.json({ data: [], pagination: { next_cursor: null } }),
  );
  expect(pending.lastSell).toBeUndefined();
  expect(pending.exit).toBeUndefined();
});
it('splits Telegram batches, excludes the next boundary and labels midnight in Brasília', () => {
  const end = Date.parse('2026-12-13T03:00:00Z');
  const rows: PickRow[] = Array.from({ length: 100 }, (_, i) => ({
    name: 'Nome',
    wallet: 'w' + i,
    token: '1',
    market: 'BTC',
    side: 'Alta',
    category: 'Bitcoin · 5 min',
    slug: 'btc',
    price: 0.5,
    signal: end - 1000,
    odd: 2,
    stake: 5,
    entryFee: 0.1,
    fees: 0.1,
    at: end - i,
    settled: end - i,
    pnl: -5.1,
  }));
  const batch = trialDigest(rows, end - 300000, end, 'entry', 2, 1000, 0, 0);
  expect(batch.length).toBeGreaterThan(1);
  expect(batch.every((m) => m.length < 4096 && m.includes('99 entradas'))).toBe(true);
  const daily = trialDigest(rows, end - 86400000, end, 'daily', 2, 1000, 0, 0)[0]!;
  expect(daily).toContain('12/12/2026');
  expect(daily).toContain('Encerradas 99');
  expect(daily).toContain('Bitcoin · 5 min');
  expect(daily).toContain('504,90');
});
