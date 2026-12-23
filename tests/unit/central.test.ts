import { describe, expect, it } from 'vitest';
import {
  type RealPosition,
  positionBalance,
  positionRealized,
  portfolioResult,
} from '../../packages/shared/src/index.js';
import {
  diagnostics,
  equitySeries,
  hourlyGrid,
} from '../../apps/web/src/product/central-telemetry.js';
import { richBets, richWorkspace } from '../ux-capture/fixtures.js';
import {
  account,
  activeQueue,
  by,
  overlap,
  pmEntries,
  rangeRows,
  shift,
  tickets,
  totals,
  walletWindow,
  type Snapshot,
} from '../../apps/web/src/product/central-model.js';

const at = Date.parse('2026-12-11T23:00:00Z');
const wallet = '0x' + 'a'.repeat(40);
const row: RealPosition = {
  at,
  orderId: 'first',
  id: 'a',
  wallet: '0x' + 'b'.repeat(40),
  token: '1',
  market: 'Aurora × Central',
  side: 'Aurora',
  trader: 'Teste',
  odd: 2,
  stake: 5,
  shares: 10,
  entryFees: 0.1,
  timing: { startsAt: '2026-12-12T00:00:00Z', phase: 'pregame' },
};
function state(entries: RealPosition[] = [row]): Snapshot {
  return {
    startedAt: null,
    settings: {},
    entries: [],
    bankroll: { initial: 50, sync: { wallet, from: at }, movements: [] },
    real: {
      requestedAt: null,
      entries,
      balances: { checkedAt: at, available: 50, positionsValue: 3, portfolio: 53 },
    },
  };
}
describe('central web', () => {
  it('permite corrigir a origem sem perder o canal gravado com a ordem', () => {
    const s = state([{ ...row, signalSource: 'Pomet Chasing' }]);
    expect(pmEntries(s)[0]?.source).toBe('Pomet Chasing');
    const tag = { label: '', sport: '', note: '' };
    s.real!.annotations = { first: { ...tag, signalSource: 'BOT DO FM' } };
    expect(pmEntries(s)[0]?.source).toBe('BOT DO FM');
    s.real!.annotations = { first: { ...tag, signalSource: null } };
    expect(pmEntries(s)[0]?.source).toBe('Pomet Chasing');
  });
  it('exclui relógios invertidos, separa as janelas e ignora leituras de outra carteira', () => {
    const s = state([
      { ...row, signalAt: at, observedAt: at + 300, decisionAt: at + 1000, confirmedAt: at + 1600 },
      { ...row, orderId: '2', signalAt: at, observedAt: at - 100, confirmedAt: at + 2000 },
    ]);
    const metrics = diagnostics(s, at + 2000);
    expect(metrics.latency[0]?.current).toEqual({ count: 1, median: 300, p90: 300 });
    expect(metrics.latency[3]?.current).toEqual({ count: 2, median: 1800, p90: 2000 });
    expect(diagnostics(s, at + 86403000).latency[3]?.previous.count).toBe(2);
    s.real!.dailyEquity = {
      wallet: '0x' + 'b'.repeat(40),
      samples: [{ day: '2026-12-11', checkedAt: at, portfolio: 9, available: 2 }],
    };
    expect(equitySeries(s)).toEqual([]);
    s.real!.dailyEquity.wallet = wallet;
    expect(equitySeries(s)).toHaveLength(1);
  });
  it('agrupa às 21h de Brasília na faixa de odd 2 sem contar horários desconhecidos nem abertas', () => {
    const entry = pmEntries(state())[0]!;
    const closed = { ...entry, open: false, residual: false, net: 3 };
    const grid = hourlyGrid([entry, closed, { ...closed, time: null }]);
    expect(grid.included).toBe(1);
    expect(grid.cells[5]?.[2]).toEqual([closed]);
  });
  it('usa a data de início em Brasília, mesmo quando a liquidação foi no dia seguinte', () => {
    const s = state([{ ...row, pnl: 4.9, settledAt: Date.parse('2026-12-12T04:00:00Z') }]);
    const list = pmEntries(s);
    expect(list[0]?.day).toBe('2026-12-11');
    expect(totals(rangeRows(list, '2026-12-11', '2026-12-11')).net).toBe(4.9);
    expect(rangeRows(list, '2026-12-12', '2026-12-12')).toHaveLength(0);
    s.real!.annotations = {
      first: {
        startsAt: '2026-12-12T04:01:00Z',
        label: '',
        sport: 'Futebol',
        note: '',
        archived: true,
      },
    };
    expect(pmEntries(s)[0]).toMatchObject({
      day: '2026-12-12',
      sport: 'Futebol',
      archived: true,
      net: 4.9,
    });
    expect(shift('2024-03-01', -1)).toBe('2024-02-29');
  });
  it('preserva a exposição e o resultado de uma venda parcial, deduplicando ordens', () => {
    const partial = { ...row, exit: { filled: 4, proceeds: 2.7, fingerprint: '1' } };
    const list = pmEntries(
      state([partial, partial, { ...row, orderId: 'ignored', reason: 'unused' }]),
    );
    const result = totals(list);
    expect(list).toHaveLength(1);
    expect(result.held).toBeCloseTo(positionBalance(partial).cost);
    expect(result.net).toBeCloseTo(positionRealized(partial)!);
    expect(result.roi).toBeCloseTo(0.66 / 2.04);
    expect(result.fees?.total).toBeCloseTo(0.1);
    expect(result.open).toBe(1);
  });
  it('isola o período de carteira, bloqueia a troca pendente e não confunde tipster com titular', () => {
    const s = state([{ ...row, at: at - 1, orderId: 'old' }, row]);
    expect(walletWindow(s).wallet).toBe(wallet);
    expect(pmEntries(s)).toHaveLength(1);
    const report = account(s, richWorkspace(), 'USD', pmEntries(s));
    expect(report.profit).toBe(portfolioResult(s.bankroll, 53));
    expect(report.float).toBe(3);
    s.bankroll!.sync!.issue = 'wallet-changed';
    expect(pmEntries(s)).toEqual([]);
    expect(account(s, richWorkspace(), 'USD', [])).toMatchObject({
      value: null,
      cash: null,
      profit: null,
      positions: null,
    });
  });
  it('conta na fila apenas sinais vigentes da carteira ativa', () => {
    const s = state();
    const trade = {
      wallet: row.wallet,
      id: '1',
      eventSlug: 'demo',
      tokenId: '1',
      timestamp: at,
      side: 'BUY' as const,
      price: 0.5,
      quantity: 5,
      outcome: 'Aurora',
      market: row.market,
      tags: [],
      exposure: null,
    };
    const q = { trade, account: wallet, queuedAt: at, expiresAt: at + 60000 };
    s.real!.liquidityQueue = [
      q,
      { ...q, account: row.wallet },
      { ...q, expiresAt: at },
      { ...q, queuedAt: at - 100 },
    ];
    expect(activeQueue(s, at)).toEqual([q]);
    expect(activeQueue(s, at + 60000)).toEqual([]);
  });
  it('distingue compras, posições e seleções opostas', () => {
    const list = pmEntries(
      state([row, { ...row, orderId: 'second', trader: 'B', wallet: '0x' + 'd'.repeat(40) }]),
    );
    expect(totals(list).open).toBe(2);
    expect(by(list, (r) => r.pm!.token)).toHaveLength(1);
    expect(overlap(list)[0]?.opposite).toBe(false);
    list[1]!.choice = 'Central';
    expect(overlap(list)[0]?.opposite).toBe(true);
  });
  it('separa crédito integral, híbrido e dinheiro na exposição e no ROI', () => {
    const w = richWorkspace();
    const promo = {
      ...richBets()[0]!,
      freebetId: w.freebets[0]!.id,
      stake: '40.00',
      remaining: '40.00',
    };
    const hybrid = {
      ...promo,
      id: richBets()[1]!.id,
      stake: '100.00',
      remaining: '60.00',
      profit: '5.00',
      returnAmount: '45.00',
    };
    const pure = tickets([promo], w);
    expect(pure[0]).toMatchObject({ funding: 'promo', held: 0, open: true, cost: 40, net: null });
    expect(totals(pure)).toMatchObject({ open: 1, held: 0, volume: 40, roi: null });
    const mixed = tickets(
      [
        { ...promo, state: 'settled', remaining: '0.00', profit: '20.00', returnAmount: '20.00' },
        hybrid,
      ],
      w,
    );
    expect(mixed[1]).toMatchObject({ funding: 'hybrid', held: 60, open: true });
    expect(totals(mixed)).toMatchObject({ net: 25, held: 60, roi: 0.125 });
    const unavailable = tickets([promo], { ...w, freebets: [] });
    expect(unavailable[0]?.held).toBeNull();
    expect(totals(unavailable).missing).toBe(true);
  });
  it('atribui a múltipla ao último jogo em Brasília e exige todas as datas', () => {
    const input = richBets()[0]!;
    const leg = input.selections[0]!;
    const legs = [
      { ...leg, eventAt: '2026-12-13T01:00:00.000Z' },
      { ...leg, eventAt: '2026-12-10T22:00:00.000Z' },
    ];
    const one = tickets([{ ...input, selections: legs }], richWorkspace());
    expect(one).toHaveLength(1);
    expect(one[0]?.day).toBe('2026-12-12');
    expect(
      tickets(
        [{ ...input, selections: [legs[0]!, { ...leg, eventAt: null, eventDate: null }] }],
        richWorkspace(),
      )[0]?.day,
    ).toBe('');
  });
  it('bilhete do Telegram permanece em reais e arquivar preserva o valor', () => {
    const input = { ...richBets()[0]!, channel: 'telegram' as const };
    const list = tickets([input], richWorkspace(), [input.id]);
    expect(list[0]).toMatchObject({
      coin: 'BRL',
      archived: true,
      source: 'Telegram · Bilhetes',
      cost: 100,
      held: 100,
      net: null,
    });
    expect(totals(list).volume).toBe(100);
    expect(() => totals([...pmEntries(state()), ...list])).toThrow(/moedas/);
  });
});
