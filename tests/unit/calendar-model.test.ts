import { describe, expect, it } from 'vitest';
import type { RealPosition } from '../../packages/shared/src/index.js';
import {
  calendarDates,
  calendarPerformance,
  botMonthMetrics,
  manualMonthMetrics,
  calendarScope,
  clearCalendarFilters,
  calendarPolymarketResults,
  groupGames,
  distinctBets,
  type AgendaItem,
} from '../../apps/web/src/product/calendar-model.js';

const item: AgendaItem = {
  betId: 'one',
  betReference: 'Manual',
  bookmaker: 'Casa',
  betState: 'open',
  scheduleStatus: 'scheduled',
  selection: {
    id: 'one',
    event: 'G2 × NIP',
    sport: 'Counter-Strike 2',
    eventDate: '2026-12-10',
    eventAt: '2026-12-10T09:00:00Z',
    dateStatus: 'confirmed',
    market: 'Vencedor',
    selection: 'G2',
  },
};

describe('agenda de apostas', () => {
  it('uses realized cash instead of open stakes or a mean of daily ROI percentages', () => {
    const rows = [
      { date: '2026-11-30', volume: '1000.00', realizedCost: '1000.00', cashProfit: '1000.00' },
      { date: '2026-12-01', volume: '200.00', realizedCost: '40.00', cashProfit: '20.00' },
      { date: '2026-12-09', volume: '60.00', realizedCost: '60.00', cashProfit: '-10.00' },
    ];
    expect(manualMonthMetrics(rows, '2026-12')).toEqual({ volume: 260, roi: 0.1 });
    expect(manualMonthMetrics([], '2026-12')).toEqual({ volume: 0, roi: null });
    expect(manualMonthMetrics(undefined, '2026-12')).toEqual({ volume: null, roi: null });
    expect(
      manualMonthMetrics(
        [...rows, { date: '2026-12-23', volume: null, realizedCost: '0.00', cashProfit: '0.00' }],
        '2026-12',
      ),
    ).toEqual({ volume: null, roi: 0.1 });
  });
  it('preserves partial-sale fees once and excludes undated, rejected and next-month orders', () => {
    const row: RealPosition = {
      id: 'p',
      orderId: 'first',
      token: 'abc',
      wallet: 'a',
      market: 'A vs B',
      side: 'A',
      trader: 'A',
      at: 1,
      shares: 10,
      odd: 2,
      stake: 5,
      entryFees: 0.1,
    };
    const opened = { ...row, orderId: 'open', eventDate: '2026-12-30' };
    const partial = {
      ...row,
      timing: { startsAt: '2027-01-01T00:30:00Z', phase: 'pregame' as const },
      exit: { filled: 4, proceeds: 2.7, fingerprint: 'part' },
    };
    const month = botMonthMetrics(
      [
        partial,
        opened,
        row,
        { ...opened, orderId: 'reject', reason: 'skipped' },
        { ...opened, orderId: 'next', eventDate: '2027-01-01' },
      ],
      '2026-12',
    );
    expect(month.volume).toBeCloseTo(10.2);
    expect(month.roi).toBeCloseTo(0.66 / 2.04);
    expect(botMonthMetrics([opened], '2026-12').roi).toBeNull();
  });
  it('keeps separate wallets with the same name and accepts a renamed tipster', () => {
    const scope = calendarScope({ ...clearCalendarFilters, tipster: 'bot:0xaf', sport: 'tênis' });
    const row = { wallet: '0xAF', trader: 'Alpha', displaySport: ' Tênis ' };
    expect(scope.manual).toBe(false);
    expect(scope.matchesBot(row)).toBe(true);
    expect(scope.matchesBot({ ...row, trader: 'Beta' })).toBe(true);
    expect(scope.matchesBot({ ...row, wallet: '0xff' })).toBe(false);
    expect(scope.matchesBot({ ...row, displaySport: 'Basquete' })).toBe(false);
    const other = calendarScope({ ...clearCalendarFilters, tipster: 'manual:none' });
    expect(other.bot).toBe(false);
    expect(other.matchesBot(row)).toBe(false);
  });
  it('aligns weekly totals to the grid, separates currencies and ends the curve at the last result', () => {
    const dates = calendarDates('2026-12', '2026-12-01', true);
    const general = new Map([
      ['2026-12-05', { money: 100, units: 2 }],
      ['2026-12-06', { money: -50, units: -1 }],
    ]);
    const bot = new Map([
      ['2026-12-05', { money: -5, units: -1 }],
      ['2026-12-31', { money: 10, units: 2 }],
    ]);
    const money = calendarPerformance(dates, general, bot, false);
    expect(money.series[0]?.weeks).toEqual([100, -50, undefined, undefined, undefined]);
    expect(money.series[1]?.weeks).toEqual([-5, undefined, undefined, undefined, 10]);
    expect(money.series[0]?.points.at(-1)).toEqual({ day: 6, value: 50 });
    expect(money.heat[dates.indexOf('2026-12-05')]).toBe('');
    expect(money.heat[dates.indexOf('2026-12-06')]).toContain('sf-negative');
    const units = calendarPerformance(dates, general, bot, true);
    expect(units.series[0]?.weeks).toEqual([1, -1, undefined, undefined, 2]);
    expect(units.series[0]?.points.at(-1)).toEqual({ day: 31, value: 2 });
  });
  it('distinguishes a missing unit basis from a flat result and an empty week', () => {
    const dates = calendarDates('2026-12', '2026-12-01', true);
    const general = new Map([
      ['2026-12-01', { money: 0, units: 0 }],
      ['2026-12-06', { money: 15, units: null }],
    ]);
    const units = calendarPerformance(dates, general, new Map(), true);
    expect(units.series[0]?.weeks).toEqual([0, null, undefined, undefined, undefined]);
    expect(units.series[0]?.points).toHaveLength(0);
  });
  it('shows adjacent months for a whole week but leaves the month grid aligned', () => {
    expect(calendarDates('2026-12', '2026-12-31', false)).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    const dates = calendarDates('2028-02', '2028-02-29', true);
    expect(dates.slice(0, 3)).toEqual([null, null, '2028-02-01']);
    expect(dates.at(-1)).toEqual('2028-02-29');
  });
  it('groups matching games without double-counting the same ticket or mixing start times', () => {
    const games = groupGames([
      item,
      { ...item, selection: { ...item.selection, id: 'leg2' } },
      {
        ...item,
        orderId: 'bot1',
        selection: {
          ...item.selection,
          id: 'bot1',
          event: 'Counter-Strike: G2 vs NIP (BO3) - Map 1 Winner',
        },
      },
      {
        ...item,
        orderId: 'bot2',
        selection: { ...item.selection, id: 'bot2', eventAt: '2026-12-10T13:00:00Z' },
      },
    ]);
    expect(games).toHaveLength(2);
    expect(games[0]!.items).toHaveLength(3);
    expect(distinctBets(games[0]!.items)).toBe(2);
  });
  it('uses historical stake and the São Paulo game day when settlement occurs the next day', () => {
    const row: RealPosition = {
      id: 'a',
      orderId: 'a',
      wallet: 'a',
      token: '1',
      market: 'game',
      side: 'A',
      trader: 'A',
      at: 1,
      shares: 10,
      odd: 2,
      stake: 4.9,
      pnl: 2.5,
      timing: { startsAt: '2027-01-01T00:00:00Z', phase: 'pregame' },
      settledAt: Date.parse('2027-01-01T04:00:00Z'),
      ruleAtDecision: {
        stake: 5,
        minOdd: 1,
        maxOdd: 3,
        maxOpen: 10,
        maxExposure: 100,
        maxOddDrop: 0,
      },
    };
    const result = calendarPolymarketResults(
      [
        row,
        { ...row, ruleAtDecision: undefined, entryFees: 0.1, pnl: -5 },
        { ...row, reason: 'blocked' },
        { ...row, pnl: undefined },
        { ...row, timing: undefined, eventDate: '2027-01-01' },
        { ...row, timing: undefined },
      ],
      '2026-12',
    );
    expect(result.daily.get('2026-12-31')).toEqual({ money: -2.5, units: -0.5 });
    expect(result.total).toBe(-2.5);
    expect(result.daily.get('2027-01-01')).toEqual({ money: 2.5, units: 0.5 });
  });
});
