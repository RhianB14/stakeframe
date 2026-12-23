import { describe, it, expect } from 'vitest';
import {
  compareSample,
  comparePeriod,
  validPairReport,
} from '../../apps/web/src/product/trial-pairs.js';
import { trialQuerySchema, trialReportSchema } from '../../packages/shared/src/index.js';
const wallet = '0x' + 'b'.repeat(40);
const signal = Date.parse('2026-12-01T02:00:00Z');
const sample = {
  wallet,
  signal,
  token: '1',
  market: 'Jogo',
  side: 'A',
  category: 'Tênis',
  at: signal + 1000,
  name: 'Exemplo',
  odd: 2,
  stake: 5,
  entryFee: 0.03,
};
const order = { wallet, signalAt: signal, side: 'A', orderId: '1', token: '1' };
describe('comparação de teste e real', () => {
  it('recusa página parcial, período divergente, troca de sessão e resposta limitada', () => {
    const scope = {
      wallet,
      category: sample.category,
      from: '2026-11-30',
      to: '2026-12-01',
      asOf: '2026-12-01T04:00:00Z',
      limited: false,
    };
    const report = trialReportSchema.parse({
      seen: null,
      total: 1,
      queued: 0,
      gaps: 0,
      results: [],
      matched: 1,
      latest: [sample],
      pairing: scope,
      started: '2026-11-28T12:00:00Z',
    });
    expect(
      trialQuerySchema.safeParse({ pairing: '1', wallet, pairFrom: scope.from, pairTo: scope.to })
        .success,
    ).toBe(true);
    expect(
      trialQuerySchema.safeParse({ pairing: '1', wallet, pairFrom: '2026-13-01' }).success,
    ).toBe(false);
    expect(validPairReport(report, wallet, sample.category, scope, report.started)).toBe(true);
    expect(validPairReport({ ...report, matched: 2 }, wallet, sample.category, scope)).toBe(false);
    expect(validPairReport(report, wallet, sample.category, { ...scope, to: '' })).toBe(false);
    expect(validPairReport(report, wallet, 'Futebol', scope)).toBe(false);
    expect(validPairReport(report, wallet, sample.category, scope, 'outra')).toBe(false);
    expect(
      validPairReport(
        { ...report, pairing: { ...scope, limited: true } },
        wallet,
        sample.category,
        scope,
      ),
    ).toBe(false);
  });
  it('não associa outro ciclo do mesmo sinal nem uma ordem duplicada com identidade divergente', () => {
    for (const conflict of [
      { ...order, token: '2' },
      { ...order, wallet: 'outra' },
      { ...order, side: 'B' },
    ])
      expect(compareSample(wallet, [sample], [order, conflict])[0]?.reason).toBe(
        'Associação ambígua',
      );
    expect(compareSample(wallet, [{ ...sample, repeatedSignal: true }], [order])[0]?.reason).toBe(
      'Associação ambígua',
    );
    expect(compareSample(wallet, [{ ...sample, side: '' }], [order])[0]?.reason).toBe(
      'Dados incompletos',
    );
  });
  it('distingue taxas ausentes de zero e compara resultado apenas em pares encerrados', () => {
    const real = {
      ...order,
      market: 'X',
      id: 'real',
      at: signal + 1200,
      stake: 5,
      odd: 1.8,
      shares: 9,
      trader: 'Exemplo',
    };
    const closed = { ...sample, settled: sample.at + 10000, pnl: 4.97 };
    const s = comparePeriod(
      wallet,
      [closed, { ...closed, token: '2' }, { ...sample, token: '3' }],
      [
        { ...real, pnl: 4, entryFees: 0 },
        { ...real, token: '2', orderId: '2' },
        { ...real, token: '3', orderId: '3', entryFees: 0.01, pnl: 3.99 },
      ],
    );
    expect(s).toMatchObject({
      matched: 3,
      fees: 2,
      settled: 1,
      trialNet: 4.97,
      realNet: 4,
      trialFees: 0.06,
      realFees: 0.01,
    });
    expect(s.meanOdd).toBeCloseTo(-0.2);
  });
  it('exige a mesma seleção, carteira e hora de sinal', () => {
    expect(compareSample(wallet, [sample], [order, order])[0]?.match).toEqual(order);
    for (const other of [
      { ...order, token: '2' },
      { ...order, wallet: 'outro' },
      { ...order, signalAt: sample.at },
      { ...order, side: 'B' },
    ]) {
      expect(compareSample(wallet, [sample], [other])[0]?.match).toBeUndefined();
    }
  });
  it('não associa duplicatas ambíguas ou dados incompletos', () => {
    expect(compareSample(wallet, [sample, sample], [order]).every((x) => !x.match)).toBe(true);
    expect(
      compareSample(wallet, [sample], [order, { ...order, orderId: '2' }])[0]?.reason,
    ).toContain('ambígua');
    expect(compareSample(wallet, [{ ...sample, token: undefined }], [order])[0]?.reason).toContain(
      'incompletos',
    );
  });
});
