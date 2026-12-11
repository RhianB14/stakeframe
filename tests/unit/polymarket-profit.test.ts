import { describe, expect, it, vi } from 'vitest';
import { createProfitReader, profitForWindow } from '../../apps/api/src/polymarket-profit.js';
import { polymarketProfitQuerySchema } from '../../packages/shared/src/index.js';

const wallet = '0x' + '1'.repeat(40);
const now = Date.UTC(2026, 6, 1, 12);
const hour = 3_600_000;
const point = (
  hours: number,
  tradePnl: string | null,
  economicPnl: string | null,
  feesPaid: string | null,
) => ({
  timestamp: now - hours * hour,
  tradePnl,
  economicPnl,
  feesPaid,
});

describe('Profit/Loss da carteira Polymarket', () => {
  it('preserva o valor bruto do gráfico e os campos líquidos da mesma leitura numa carteira nova', () => {
    const points = [
      point(24, '-10.75', '-14', '-3.25'),
      point(0, '-6.123456', '-10.873456', '-4.75'),
    ];
    for (const period of ['1w', '1m', 'max'] as const)
      expect(profitForWindow(wallet, period, points, { now, joinedAt: now - 25 * hour })).toEqual({
        wallet,
        period,
        asOf: now,
        tradePnl: -6.123456,
        economicPnl: -10.873456,
        feesPaid: -4.75,
      });
  });

  it('mede a variação de 1D pelos pontos publicados, incluindo frações e estornos', () => {
    const points = [point(23, '-17.125', '-19.625', '-2.5'), point(0, '-4.667', '-20.667', '-16')];
    const result = profitForWindow(wallet, '1d', points, {
      now: now + hour / 2,
      joinedAt: now - 30 * hour,
    });
    expect(result.tradePnl).toBeCloseTo(12.458, 6);
    expect(result.economicPnl).toBeCloseTo(-1.042, 6);
    expect(result.feesPaid).toBeCloseTo(-13.5, 6);
  });

  it('considera o início da janela para carteiras antigas e nunca subtrai o primeiro ponto em ALL', () => {
    const points = [point(708, '10', '9', '-1'), point(0, '15', '16', '-0.5')];
    expect(
      profitForWindow(wallet, '1m', points, { now: now + hour / 2, joinedAt: now - 800 * hour }),
    ).toMatchObject({
      tradePnl: 5,
      economicPnl: 7,
      feesPaid: 0.5,
    });
    expect(profitForWindow(wallet, 'max', points).tradePnl).toBe(15);
  });

  it('distingue zero de valores indisponíveis e recusa séries vazias ou fora de ordem', () => {
    const start = point(23, null, '2', '-1');
    const end = point(0, '4', '2', null);
    expect(
      profitForWindow(wallet, '1d', [start, end], {
        now: now + hour / 2,
        joinedAt: now - 30 * hour,
      }),
    ).toMatchObject({
      tradePnl: null,
      economicPnl: 0,
      feesPaid: null,
    });
    expect(profitForWindow(wallet, '1m', [point(0, '', null, '0')]).tradePnl).toBeNull();
    expect(() => profitForWindow(wallet, 'max', [])).toThrow();
    expect(() => profitForWindow(wallet, 'max', [end, start])).toThrow();
    expect(polymarketProfitQuerySchema.safeParse({ period: '1d', wallet }).success).toBe(false);
  });

  it('preserva a primeira operação de uma carteira nova e não inventa a abertura de uma carteira antiga', () => {
    const points = [point(23, '10', '9', '-1'), point(0, '15', '13', '-2')];
    const observed = { now: now + hour / 2, joinedAt: now - 23 * hour };
    expect(profitForWindow(wallet, '1d', points, observed).tradePnl).toBe(15);
    const partial = [point(22, '10', '9', '-1'), points[1]!];
    expect(
      profitForWindow(wallet, '1d', partial, { ...observed, joinedAt: now - 30 * hour }).tradePnl,
    ).toBeNull();
    expect(
      profitForWindow(wallet, '1d', points, { ...observed, joinedAt: null }).tradePnl,
    ).toBeNull();
  });

  it('reutiliza consultas por carteira e período e não guarda falhas', async () => {
    const load = vi.fn(async (address: string, period: '1d' | '1w' | '1m' | 'max') =>
      profitForWindow(address, period, [point(0, '5', '4', '-1')]),
    );
    const read = createProfitReader(load);
    load.mockRejectedValueOnce(new Error('indisponível'));
    await expect(read(wallet, '1m')).rejects.toThrow();
    await Promise.all([read(wallet, '1m'), read(wallet, '1m')]);
    await read(wallet, '1d');
    await read('0x' + '2'.repeat(40), '1m');
    expect(load).toHaveBeenCalledTimes(4);
  });
});
