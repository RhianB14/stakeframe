import { describe, expect, it } from 'vitest';
import type { TrialReport } from '../../packages/shared/src/index.js';
import { calendarTotals, differs, trialChecks } from '../../apps/web/src/product/trial-checks.js';
import { emptyStat } from '../../apps/web/src/product/trial-model.js';

const stats = { ...emptyStat(), open: 2, closed: 1, fees: 0.3, net: 4.9 };
const report: TrialReport = {
  seen: null,
  gaps: 0,
  total: 1,
  queued: 0,
  results: [],
  latest: [],
  categories: [{ ...stats, category: 'Futebol' }],
  days: [
    { day: '2026-04-30', entries: 2, closed: 1, net: 4.9, fees: 0.2, fallback: 1 },
    { day: '2026-05-01', entries: 1, closed: 0, net: 0, fees: 0.1, fallback: 0 },
  ],
  curve: [{ at: 1, closed: 1, net: 4.9 }],
  bank: { open: 2, priced: 1, free: 3, min: 3 },
  valuation: { priced: 1, openNet: -0.4, closedFees: 0.1, asOf: '2026-05-01T03:00:00Z' },
};
describe('trial report cross checks', () => {
  it('compares aggregates independently of the visible page, tolerating floating point drift and partial coverage', () => {
    const checks = trialChecks(report, stats, '');
    expect(checks).toHaveLength(12);
    expect(checks.filter(differs)).toEqual([]);
    const partial = trialChecks({ ...report, bank: { free: 3, min: 3 } }, stats, '');
    expect(partial.filter((c) => c.value === undefined)).toHaveLength(2);
    expect(partial.filter(differs)).toEqual([]);
  });
  it('pinpoints a missing settlement, a fee difference and an inconsistent valuation', () => {
    const checks = trialChecks(
      {
        ...report,
        curve: [],
        bank: { ...report.bank!, priced: 2 },
        days: report.days!.map((d) => ({ ...d, fees: d.fees + 0.01 })),
      },
      stats,
      '',
    );
    expect(checks.filter(differs).map((c) => c.label)).toEqual([
      'Curva · encerradas',
      'Curva · líquido',
      'Calendário · taxas',
      'Banca · cotadas',
    ]);
  });
  it('excludes the global cash account and other categories from scoped comparisons', () => {
    const checks = trialChecks(
      {
        ...report,
        bank: { ...report.bank!, open: 5 },
        categories: [...report.categories!, { ...stats, category: 'Tênis' }],
      },
      stats,
      'Futebol',
    );
    expect(checks).toHaveLength(10);
    expect(checks.filter(differs)).toEqual([]);
  });
  it('computes calendar totals for the month, a day or an empty period', () => {
    expect(calendarTotals(report, '2026-04')).toEqual({
      entries: 2,
      closed: 1,
      net: 4.9,
      fees: 0.2,
      fallback: 1,
    });
    expect(calendarTotals(report, '2026-05-01')).toEqual({
      entries: 1,
      closed: 0,
      net: 0,
      fees: 0.1,
      fallback: 0,
    });
    expect(calendarTotals(report, '2026-06')).toEqual({
      entries: 0,
      closed: 0,
      net: 0,
      fees: 0,
      fallback: 0,
    });
  });
});
