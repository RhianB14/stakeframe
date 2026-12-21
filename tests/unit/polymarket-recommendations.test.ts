import { describe, expect, it, vi } from 'vitest';
import { createPolymarketRecommendationStore } from '../../packages/db/src/polymarket-recommendations.js';
import type { Database } from '../../packages/db/src/index.js';
import {
  calculateRecommendationHistory,
  classifyRecommendationMarket,
  recommendationFiltersSchema,
  recommendationLevel,
  recommendationMinimumPositions,
  summarizeRecommendationBot,
  type RecommendationMetrics,
  type RecommendationPosition,
} from '../../packages/shared/src/index.js';
import {
  eligiblePaperTrades,
  defaults,
} from '../../apps/web/src/product/polymarket-paper-engine.js';

const now = Date.parse('2026-12-08T18:00:00Z');
const ts = Math.floor(now / 1000);
const day = 86400;
const wallet = '0x' + 'a'.repeat(40);

it('compartilha apenas consultas de filtros compatíveis, descarta erros e limita idade e tamanho do cache', async () => {
  const query = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ rows: [] });
  const store = createPolymarketRecommendationStore({ pool: { query } } as unknown as Database);
  const scope = recommendationFiltersSchema.parse({});
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const pending = store.choices(scope);
    expect(store.choices(scope)).toBe(pending);
    await expect(pending).rejects.toThrow('timeout');
    await store.choices(scope);
    await store.choices({ ...scope, market: 'moneyline' });
    expect(query).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(now + 60_001);
    await store.choices(scope);
    expect(query).toHaveBeenCalledTimes(3);
    for (let n = 0; n < 12; n++) await store.choices({ ...scope, league: 'league-' + n });
    await store.choices(scope);
    expect(query).toHaveBeenCalledTimes(16);
  } finally {
    clock.mockRestore();
  }
});

const market = classifyRecommendationMarket(
  {
    title: 'Time A x Time B',
    eventSlug: 'esports-timea-timeb',
  },
  {
    tags: [{ slug: 'cs2', label: 'Counter-Strike 2' }],
    league: 'pgl',
    leagueLabel: 'PGL Major',
    marketType: 'moneyline',
  },
);
const entry = (tokenId: string, activityAt: number, pnl: number): RecommendationPosition => ({
  ...market,
  tokenId,
  activityAt,
  pnl,
  title: 'Time A × Time B',
  eventSlug: 'cs2-time-a-time-b',
  outcome: 'Time A',
  entryPrice: 0.5,
  entryCost: 10,
  currentPrice: null,
});

describe('métricas de recomendações da Polymarket', () => {
  it('distingue a indicação pelo tamanho da amostra, pelo resultado e pela consistência do recorte', () => {
    const metrics: RecommendationMetrics = {
      positions: recommendationMinimumPositions,
      profit: 250,
      invested: 1000,
      roi: 0.25,
      units: 5,
      drawdown: 2,
      positiveWeeks: 3,
      activeWeeks: 4,
      bestShare: 0.2,
      lastActivity: ts,
    };
    const level = (update: Partial<RecommendationMetrics>) =>
      recommendationLevel({ coverage: 'complete', metrics: { ...metrics, ...update } });

    expect(level({})).toBe('high');
    expect(level({ positiveWeeks: 2 })).toBe('moderate');
    expect(level({ positiveWeeks: 1, activeWeeks: 1 })).toBe('moderate');
    expect(level({ units: 0 })).toBe('low');
    expect(level({ profit: -1 })).toBe('low');
    expect(level({ positions: recommendationMinimumPositions - 1 })).toBe('insufficient');
    expect(recommendationLevel({ coverage: 'partial', metrics })).toBe('insufficient');
    for (const freshness of ['stale', 'unknown', 'previous'] as const) {
      expect(recommendationLevel({ coverage: 'complete', freshness, metrics })).toBe(
        'insufficient',
      );
    }
    expect(recommendationLevel({ coverage: 'complete', metrics: null })).toBe('insufficient');
  });

  it('deduplica por posição e usa a liga e o mercado informados na origem', () => {
    expect(market).toMatchObject({
      category: 'ESPORTS',
      sport: 'cs2',
      league: 'pgl',
      market: 'moneyline',
    });
    const rows = [
      entry('1', ts - 18 * day, 10),
      entry('1', ts - 10 * day, 5),
      entry('2', ts - 9 * day, -2),
      entry('3', ts - 2 * day, 3),
    ];
    const summaries = calculateRecommendationHistory(rows, {
      now,
      coveredFrom: ts - 18 * day,
      exhausted: false,
      ordered: true,
      openPositions: [entry('open', ts - 5, 100)],
    });
    const history = summaries.find(
      (row) =>
        row.days === 14 &&
        row.category === 'ESPORTS' &&
        row.sport === 'cs2' &&
        row.league === 'pgl' &&
        row.market === 'moneyline',
    );
    expect(history).toMatchObject({
      complete: true,
      metrics: {
        positions: 3,
        profit: 6,
        invested: 30,
        roi: 0.2,
        drawdown: 0.2,
        lastActivity: ts - 5,
      },
    });
    expect(history?.metrics.units).toBeCloseTo(0.6);
    expect(summaries.find((row) => row.days === 60 && row.category === 'OVERALL')).toMatchObject({
      complete: false,
    });
  });

  it('compara decisões reais com pares de odds e taxas conhecidas', () => {
    const openAt = now - 60_000;
    const accepted = {
      id: 'accepted',
      orderId: 'order',
      token: 'one',
      wallet,
      market: 'Final',
      side: 'Sim',
      trader: 'Alpha',
      at: openAt,
      executedAt: openAt,
      signalAt: openAt - 12_000,
      stake: 4,
      odd: 2.1,
      signalOdd: 2.2,
      entryFees: 0.05,
      shares: 8,
      settledAt: now,
      pnl: 4,
    };
    const bot = summarizeRecommendationBot(
      {
        requestedAt: null,
        entries: [accepted],
        rejected: [
          { ...accepted, id: 'rejected', reason: 'Liquidez insuficiente' },
          { ...accepted, reason: 'Tentativa anterior' },
          { ...accepted, id: 'unknown-market', token: 'other', reason: 'Odd' },
        ],
      },
      wallet,
      recommendationFiltersSchema.parse({ league: 'pgl', days: 14 }),
      (token) => (token === 'one' ? market : undefined),
      now,
    );
    expect(bot).toMatchObject({
      signals: 2,
      confirmed: 1,
      rejected: 1,
      reasons: [{ reason: 'Liquidez insuficiente', count: 1 }],
      oddsSamples: 1,
      meanLatencySeconds: 12,
      knownEntryFees: 0.05,
      realizedCount: 1,
      realizedPnl: 4,
    });
    expect(bot.meanOddChange).toBeCloseTo(-0.1);
  });

  it('ignora sinais anteriores à ativação individual e preserva favoritos antigos', () => {
    const first = {
      id: 'one',
      tokenId: 'token-1',
      wallet,
      timestamp: ts - 120,
      market: 'Final',
      eventSlug: '',
      outcome: 'Sim',
      side: 'BUY' as const,
      price: 0.5,
      quantity: 12,
      tags: [],
      exposure: null,
    };
    const next = { ...first, id: 'two', tokenId: 'token-2', timestamp: ts - 1 };
    const state = { startedAt: now - 240_000, entries: [], settings: defaults };
    expect(
      eligiblePaperTrades(
        state,
        [first, next],
        new Map([[wallet, { userName: 'Tipster', copyEnabledAt: now - 80_000 }]]),
      ).map((row) => row.id),
    ).toEqual(['two']);
    expect(
      eligiblePaperTrades(state, [first, next], new Map([[wallet, { userName: 'Tipster' }]])).map(
        (row) => row.id,
      ),
    ).toEqual(['one', 'two']);
  });
});
