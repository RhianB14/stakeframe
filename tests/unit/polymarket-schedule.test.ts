import { afterEach, expect, it, vi } from 'vitest';
import { createGameSchedule, lookupGameStarts } from '../../apps/api/src/polymarket-schedule.js';
import type { RealPosition } from '../../packages/shared/src/polymarket-trades.js';

afterEach(() => vi.unstubAllGlobals());

it('accepts the contract start and skips tokens shared across inconsistent rows', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json([
      { clobTokenIds: '["1","2"]', eventStartTime: '2026-12-18T00:00:00Z' },
      { clobTokenIds: '["2","3"]', eventStartTime: '2026-12-18T02:00:00Z' },
    ]),
  );
  expect([...(await lookupGameStarts(['1', '2']))]).toEqual([['1', '2026-12-18T00:00:00.000Z']]);
});

it('matches exact outcome tokens, including closed markets, and skips uncertain times', async () => {
  const fetchMarkets = vi.fn(async (url: URL) => {
    expect(url.searchParams.get('closed')).toBe('any');
    expect(url.searchParams.getAll('clob_token_ids')).toEqual(['11', '12', '13', '14', '15', '16']);
    return Response.json([
      { clobTokenIds: '["11","111"]', gameStartTime: '2026-12-10 09:00:00+00' },
      { clobTokenIds: '["12"]', events: [{ startTime: '2026-12-11T00:30:00Z' }] },
      { clobTokenIds: '["13"]', gameStartTime: '2026-12-10' },
      {
        clobTokenIds: '["14"]',
        gameStartTime: '2026-12-10T09:00:00Z',
        events: [{ startTime: '2026-12-10T10:00:00Z' }],
      },
      {
        clobTokenIds: '["15"]',
        startDate: '2026-12-08T00:00:00Z',
        endDate: '2026-12-10T00:00:00Z',
      },
      { clobTokenIds: 'broken', gameStartTime: '2026-12-10T09:00:00Z' },
    ]);
  });
  vi.stubGlobal('fetch', fetchMarkets);
  const result = await lookupGameStarts(['11', '12', '13', '14', '15', '16']);
  expect([...result]).toEqual([
    ['11', '2026-12-10T09:00:00.000Z'],
    ['12', '2026-12-11T00:30:00.000Z'],
  ]);
});

it('warms once without blocking the executor and leaves known start times untouched', async () => {
  const fetchMarkets = vi.fn(async () =>
    Response.json([
      {
        clobTokenIds: '["42","43"]',
        events: [{ slug: 'cs2-g2-nip' }],
        gameStartTime: '2026-12-10 09:00:00+00',
      },
    ]),
  );
  vi.stubGlobal('fetch', fetchMarkets);
  const schedule = createGameSchedule();
  const row: RealPosition = {
    id: 'entry',
    token: '42',
    market: 'G2 vs NIP',
    wallet: '',
    trader: 'Test',
    side: 'G2',
    at: Date.parse('2026-12-09T10:00:00Z'),
    odd: 2,
    stake: 5,
    shares: 10,
    orderId: 'a',
  };
  const previous = { startsAt: '2026-12-10T10:00:00Z', phase: 'pregame' as const };
  const entries = [
    row,
    { ...row, orderId: 'b', token: '0x2a' },
    { ...row, orderId: 'c', timing: previous, sport: 'Esporte manual' },
  ];
  schedule(entries);
  schedule(entries);
  expect(row.timing).toBeUndefined();
  await vi.waitFor(() => {
    schedule(entries);
    expect(row.timing).toEqual({ startsAt: '2026-12-10T09:00:00.000Z', phase: 'pregame' });
  });
  expect(row.sport).toBe('Counter-Strike 2');
  expect(entries[2]?.sport).toBe('Esporte manual');
  expect(entries[1]?.timing).toEqual(row.timing);
  expect(entries[2]?.timing).toEqual(previous);
  expect(fetchMarkets).toHaveBeenCalledTimes(1);
});
