import { describe, expect, it } from 'vitest';
import type { RealPosition } from '../../packages/shared/src/index.js';
import {
  bankHouses,
  reportWindow,
  tipsterRanking,
} from '../../apps/web/src/product/central-performance.js';
import { pmEntries, tickets, type Snapshot } from '../../apps/web/src/product/central-model.js';
import {
  botDayEntries,
  calendarComparison,
  calendarExtremes,
  clearCalendarFilters,
  dayMetrics,
  dayRanking,
  manualDayEntries,
} from '../../apps/web/src/product/calendar-model.js';
import { richBets, richWorkspace } from '../ux-capture/fixtures.js';

const day = '2026-12-11';
const order: RealPosition = {
  id: 'sample',
  orderId: '1',
  token: 'test',
  wallet: '0x' + 'a'.repeat(40),
  trader: 'Ana',
  market: 'A × B',
  at: Date.parse('2026-12-10T23:00:00Z'),
  eventDate: day,
  side: 'A',
  odd: 2,
  stake: 5,
  shares: 10,
  entryFees: 0.1,
};
const entries = (rows: RealPosition[]) =>
  pmEntries({
    startedAt: null,
    settings: {},
    entries: [],
    real: { requestedAt: null, entries: rows },
  } satisfies Snapshot);

describe('indicadores do painel e da banca', () => {
  it('compara períodos consecutivos pelo dia do jogo e preserva dias vazios e sem data', () => {
    const rows = entries([
      { ...order, pnl: 5 },
      { ...order, orderId: '2', eventDate: '2026-12-05', pnl: -1 },
      { ...order, orderId: '3', eventDate: '2026-12-04', pnl: 2 },
      { ...order, orderId: '4', eventDate: '2026-12-12', pnl: 99 },
    ]);
    const report = reportWindow([...rows, { ...rows[0]!, day: '', net: 500 }], day, 7);
    expect(report.previous?.net).toBe(2);
    expect(report.summary.net).toBe(4);
    expect(report.best).toEqual([day, 5]);
    expect(report.worst).toEqual(['2026-12-05', -1]);
    expect(report.points).toEqual([0, -1, -1, -1, -1, -1, -1, 4]);
    expect(reportWindow(rows, day, 0).previous).toBeNull();
    expect(reportWindow(entries([order]), day, 1).points).toEqual([]);
  });
  it('separa carteiras homônimas e agrupa nomes antigos sem incluir tipsters sem resultado', () => {
    const rows = entries([
      { ...order, pnl: 2 },
      { ...order, orderId: '2', trader: 'Ana 2', at: order.at + 1, pnl: 3 },
      { ...order, orderId: '3', wallet: '0x' + 'b'.repeat(40), pnl: 4 },
      { ...order, orderId: '4', wallet: '0x' + 'c'.repeat(40) },
    ]);
    expect(tipsterRanking(rows).map((r) => [r.name, r.count, r.summary.net])).toEqual([
      ['Ana 2', 2, 5],
      ['Ana', 1, 4],
    ]);
  });
  it('mantém a reserva separada dos bilhetes sem casa e agrupa as demais contas por ID', () => {
    const workspace = richWorkspace();
    const rows = tickets(richBets(), workspace);
    const houses = bankHouses(rows, workspace.accounts);
    for (const house of houses)
      expect(house.matches).toEqual(
        rows.filter(
          (r) => !!house.account.bookmakerId && r.bet?.bookmakerId === house.account.bookmakerId,
        ),
      );
  });
});
describe('indicadores do calendário', () => {
  it('compara a porção transcorrida com o mesmo número de dias sem usar datas futuras', () => {
    const dates = [null, '2024-03-01', '2024-03-02', '2024-03-03'];
    expect(calendarComparison(dates, '2024-03-02')).toEqual({
      current: ['2024-03-01', '2024-03-02'],
      previous: ['2024-02-28', '2024-02-29'],
    });
    expect(calendarExtremes(dates, [undefined, 0, undefined, -2])).toEqual({
      best: { date: '2024-03-01', value: 0 },
      worst: { date: '2024-03-03', value: -2 },
    });
  });
  it('não infla o custo realizado com uma posição aberta ou uma venda parcial', () => {
    const partial = { ...order, exit: { filled: 4, proceeds: 2.7, fingerprint: '1' } };
    const rows = botDayEntries(
      [
        partial,
        { ...order, orderId: '2' },
        { ...order, orderId: '3', reason: 'unused' },
        { ...order, eventDate: '2026-12-12' },
      ],
      day,
    );
    const ranking = dayRanking(rows, false);
    expect(ranking).toHaveLength(1);
    expect(ranking[0]?.volume).toBeCloseTo(10.2);
    expect(ranking[0]?.result).toBeCloseTo(0.66);
    expect(ranking[0]?.roi).toBeCloseTo(0.66 / 2.04);
    expect(dayMetrics(rows, true).result).toBeCloseTo(0.66 / 5.1);
  });
  it('preserva ausência de base e exclui o crédito promocional do ROI em dinheiro', () => {
    const first = tickets(richBets(), richWorkspace())[0]!;
    const rows = manualDayEntries(
      [{ ...first, bet: { ...first.bet!, unitAmount: null }, funding: 'promo', net: 10 }],
      clearCalendarFilters,
    );
    expect(dayMetrics(rows, true)).toMatchObject({ roi: null, result: null });
    expect(dayMetrics(rows, false)).toMatchObject({ roi: null, result: 10 });
    expect(
      dayMetrics([{ ...rows[0]!, promo: false, volume: null, closed: null }], false),
    ).toMatchObject({ roi: null, volume: null });
  });
});
