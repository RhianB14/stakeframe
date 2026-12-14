import type { TrialReport } from '@stakeframe/shared';
import { summarize, type Stat } from './trial-model.js';

type Figures = { open: number; closed: number; net: number; fees?: number };
export type Check = { label: string; value: number | undefined; expected: number; money: boolean };

// Compare only projections returned by a single report. A global cash balance
// cannot be compared to a category, nor a paginated list to all entries.
export function trialChecks(report: TrialReport, stats: Stat, category: string) {
  const checks: Check[] = [];
  const add = (label: string, value: number | undefined, expected: number, money = false) =>
    checks.push({ label, value, expected, money });
  function totals(label: string, v: Figures) {
    add(label + ' · abertas', v.open, stats.open);
    add(label + ' · encerradas', v.closed, stats.closed);
    add(label + ' · líquido', v.net, stats.net, true);
    add(label + ' · taxas', v.fees, stats.fees, true);
  }
  if (report.curve) {
    add(
      'Curva · encerradas',
      report.curve.reduce((n, p) => n + p.closed, 0),
      stats.closed,
    );
    add(
      'Curva · líquido',
      report.curve.reduce((n, p) => n + p.net, 0),
      stats.net,
      true,
    );
  }
  if (report.categories)
    totals(
      'Categorias',
      summarize(report.categories.filter((r) => !category || r.category === category)),
    );
  if (report.days) {
    const days = report.days;
    totals('Calendário', {
      open: days.reduce((n, r) => n + r.entries - r.closed, 0),
      closed: days.reduce((n, r) => n + r.closed, 0),
      net: days.reduce((n, r) => n + r.net, 0),
      fees: days.reduce((n, r) => n + r.fees, 0),
    });
  }
  if (!category && report.bank) {
    add('Banca · abertas', report.bank.open, stats.open);
    if (report.valuation) add('Banca · cotadas', report.bank.priced, report.valuation.priced);
  }
  return checks;
}
export function differs(c: Check) {
  return c.value !== undefined && Math.abs(c.value - c.expected) > (c.money ? 0.000001 : 0);
}
export function calendarTotals(data: TrialReport, period: string) {
  const rows = (data.days ?? []).filter((row) => row.day.startsWith(period));
  return rows.reduce(
    (total, row) => ({
      entries: total.entries + row.entries,
      closed: total.closed + row.closed,
      net: total.net + row.net,
      fees: total.fees + row.fees,
      fallback: total.fallback + row.fallback,
    }),
    { entries: 0, closed: 0, net: 0, fees: 0, fallback: 0 },
  );
}
