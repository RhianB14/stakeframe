import { describe, expect, it } from 'vitest';
import type { RealPosition } from '../../packages/shared/src/index.js';
import {
  calendarDates,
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
