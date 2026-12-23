import { describe, expect, it } from 'vitest';
import {
  recommendationCompareQuerySchema,
  type PolymarketFavorite,
  type RealPosition,
} from '../../packages/shared/src/index.js';
import { pmEntries, type Snapshot } from '../../apps/web/src/product/central-model.js';
import {
  buildTipsters,
  orderTipsters,
  personalChange,
  sportScope,
} from '../../apps/web/src/product/central-tipster-model.js';

const at = Date.parse('2026-12-11T23:00:00Z');
const today = '2026-12-11';
const wallet = '0x' + 'a'.repeat(40);
const alt = '0x' + 'b'.repeat(40);
const row: RealPosition = {
  at,
  orderId: 'first',
  id: 'a',
  wallet,
  token: '1',
  market: 'Aurora × Central',
  side: 'Aurora',
  trader: 'Nome antigo',
  odd: 2,
  signalOdd: 1.9,
  stake: 5,
  shares: 10,
  entryFees: 0.1,
  timing: { startsAt: '2026-12-12T00:00:00Z', phase: 'pregame' },
  sport: 'Futebol',
};
const later: RealPosition = {
  ...row,
  id: 'b',
  orderId: 'later',
  token: '2',
  timing: { startsAt: '2026-12-13T04:00:00Z', phase: 'pregame' },
  sport: 'Basquete',
};
function entries(...list: RealPosition[]) {
  const state: Snapshot = {
    startedAt: null,
    settings: {},
    entries: [],
    real: { requestedAt: null, entries: list },
  };
  return pmEntries(state);
}
const favorite: PolymarketFavorite = {
  id: '00000000-0000-4000-8000-000000000001',
  userId: 'owner',
  proxyWallet: wallet,
  userName: 'Alpha',
  tipsPaused: true,
  createdAt: new Date(at).toISOString(),
};
describe('Minha carteira de tipsters', () => {
  it('compara períodos contíguos pelo jogo sem incluir parciais e outros esportes', () => {
    const [settled] = entries({ ...row, pnl: 4.9, settledAt: at });
    const recent = { ...settled!, day: '2026-12-05', net: -5.1 };
    const rows = [
      recent,
      { ...recent, day: '2026-12-04', net: 5.1 },
      { ...recent, day: '2026-12-01', sport: 'Basquete', net: 0 },
      { ...recent, day: '2026-12-05', open: true, net: 7 },
      { ...recent, day: '2026-12-11', residual: true, net: 3 },
      { ...recent, day: '2026-12-12', net: 8 },
    ];
    const compare = personalChange(rows, '7', today, 'Futebol');
    expect(compare.current.start).toBe('2026-12-05');
    expect(compare.previous.end).toBe('2026-12-04');
    expect(compare.current.stats.settled).toBe(1);
    expect(compare.previous.stats.settled).toBe(1);
    expect(compare.short).toBe(true);
    expect(compare.change).toBeCloseTo(-200);
    expect(personalChange([recent], '7', today, '').change).toBeNull();
    expect(personalChange(rows, 'all', today, '').length).toBe(30);
  });
  it('mantém favoritos sem entradas e atribui execuções pela carteira, mesmo com outro nome', () => {
    const rows = entries({ ...row, wallet: '0x' + 'A'.repeat(40) }, row, later, {
      ...row,
      wallet: alt,
      id: 'old',
      orderId: 'old',
    });
    const list = buildTipsters(
      rows,
      [favorite, { ...favorite, userName: 'Beta', proxyWallet: '0x' + 'c'.repeat(40) }],
      'all',
      today,
      '',
    );
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({
      name: 'Alpha',
      stats: { open: 2, settled: 0, realized: null, roi: null },
    });
    expect(list[1]?.stats.rows).toHaveLength(0);
    expect(list[1]?.stats.realized).toBeNull();
    expect(list[2]?.favorite).toBeUndefined();
    expect(list[2]?.id).toBe(alt);
  });
  it('filtra por esporte e data de jogo em Brasília e inclui custos apenas uma vez', () => {
    const rows = entries(
      { ...row, pnl: 4.9, settledAt: Date.parse('2026-12-12T04:00:00Z') },
      later,
    );
    const [tipster] = buildTipsters(rows, [favorite], '1', today, 'Futebol');
    expect(tipster?.window).toHaveLength(1);
    expect(tipster?.stats).toMatchObject({
      open: 0,
      settled: 1,
      realized: 4.9,
      positive: 1,
      days: 1,
    });
    expect(tipster?.stats.fees?.total).toBeCloseTo(0.1);
    expect(tipster?.stats.diff).toBeCloseTo(0.1);
    expect(buildTipsters(rows, [favorite], 'all', today, 'Basquete')[0]?.stats.open).toBe(1);
    expect(buildTipsters(rows, [favorite], '1', '2026-12-12', '')[0]?.stats.realized).toBeNull();
  });
  it('não trata ausência de resultado como um resultado melhor que uma perda', () => {
    const list = buildTipsters(
      entries({ ...row, pnl: -5.1, settledAt: at }),
      [favorite, { ...favorite, proxyWallet: alt }],
      'all',
      today,
      '',
    );
    for (const key of ['net', 'roi', 'count']) {
      expect([...list].reverse().sort((a, b) => orderTipsters(a, b, key))[0]?.id).toBe(wallet);
    }
    expect(sportScope(favorite)).toBe('Todos os mercados');
    expect(sportScope({ ...favorite, copySports: ['basketball'] })).toBe('Basquete');
  });
  it('limita a comparação de recomendações a quatro carteiras', () => {
    const ids = [1, 2, 3, 4, 5].map((n) => '0x' + String(n).repeat(40));
    expect(
      recommendationCompareQuerySchema.safeParse({ wallets: ids.slice(0, 4).join(',') }).success,
    ).toBe(true);
    expect(recommendationCompareQuerySchema.safeParse({ wallets: ids.join(',') }).success).toBe(
      false,
    );
  });
});
