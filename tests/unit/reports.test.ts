import { describe, expect, it } from 'vitest';
import { csvCell } from '../../packages/db/src/reports.js';
import {
  financialTimelineQuerySchema,
  financialTimelineSchema,
  reportQuerySchema,
  formatReportBRL,
} from '../../packages/shared/src/index.js';
import { reportRange } from '../../packages/db/src/report-query.js';

describe('report boundaries and spreadsheet safety', () => {
  it.each([
    '=1+1',
    '+SUM(A1)',
    '-1+2',
    '@SUM(A1)',
    '  =1',
    '\tformula',
    '\rformula',
    '\nformula',
    '\u0000 =1',
  ])('escapes untrusted spreadsheet text %j', (value) => {
    expect(csvCell(value)).toBe(`"'${value}"`);
  });
  it('preserves legitimate signed numeric values and quotes text with commas and newlines', () => {
    expect(csvCell('-10.00', true)).toBe('"-10.00"');
    expect(csvCell('Aurora, "Central"\nResultado')).toBe('"Aurora, ""Central""\nResultado"');
    expect(csvCell(null)).toBe('""');
  });
  it('supports aggregate values beyond single movement limits without float rounding', () => {
    expect(formatReportBRL('99999999999999999999999999.99')).toBe(
      'R$ 99.999.999.999.999.999.999.999.999,99',
    );
    expect(formatReportBRL('-0.01')).toBe('−R$ 0,01');
  });
  it('uses equal length previous windows and rejects reversed/unbounded periods', () => {
    expect(
      reportRange(reportQuerySchema.parse({ from: '2024-03-01', to: '2024-03-31' })),
    ).toMatchObject({
      days: 31,
      previousFrom: '2024-01-30',
      previousTo: '2024-02-29',
      granularity: 'day',
    });
    expect(() =>
      reportRange(reportQuerySchema.parse({ from: '2026-10-01', to: '2026-09-01' })),
    ).toThrow();
    expect(() =>
      reportRange(reportQuerySchema.parse({ from: '1000-01-01', to: '2026-09-01' })),
    ).toThrow();
  });
});

describe('financial timeline contract', () => {
  it('accepts one-day and 366-day inclusive São Paulo date ranges', () => {
    expect(financialTimelineQuerySchema.parse({ from: '2024-01-01', to: '2024-01-01' })).toEqual({
      from: '2024-01-01',
      to: '2024-01-01',
    });
    expect(financialTimelineQuerySchema.parse({ from: '2024-01-01', to: '2024-12-31' })).toEqual({
      from: '2024-01-01',
      to: '2024-12-31',
    });
  });

  it.each([
    { from: '2024-02-30', to: '2024-03-01' },
    { from: '2024-02-02', to: '2024-02-01' },
    { from: '2024-01-01', to: '2025-01-01' },
  ])('rejects invalid or over-limit date range %j', (query) => {
    expect(financialTimelineQuerySchema.safeParse(query).success).toBe(false);
  });

  it('parses zero-count days and exact decimal group amounts', () => {
    const result = financialTimelineSchema.parse({
      from: '2024-01-01',
      to: '2024-01-02',
      timeZone: 'America/Sao_Paulo',
      generatedAt: '2024-01-03T00:00:00.000Z',
      version: 1,
      days: [
        {
          date: '2024-01-01',
          groups: [],
          netLiquidCashChange: '0.00',
          openingBalanceChange: '0.00',
        },
        {
          date: '2024-01-02',
          groups: [
            {
              kind: 'deposit',
              movementCount: 1,
              cashIn: '10.25',
              cashOut: '0.00',
              netCashChange: '10.25',
            },
          ],
          netLiquidCashChange: '10.25',
          openingBalanceChange: '0.00',
        },
      ],
    });
    expect(result.days).toHaveLength(2);
    expect(result.days[0]?.groups).toEqual([]);
    expect(result.days[1]?.groups[0]).toMatchObject({ cashIn: '10.25', cashOut: '0.00' });
  });

  it('rejects floating-point monetary values', () => {
    expect(
      financialTimelineSchema.safeParse({
        from: '2024-01-01',
        to: '2024-01-01',
        timeZone: 'America/Sao_Paulo',
        generatedAt: '2024-01-03T00:00:00.000Z',
        version: 1,
        days: [
          {
            date: '2024-01-01',
            groups: [
              {
                kind: 'deposit',
                movementCount: 1,
                cashIn: 1.23,
                cashOut: '0.00',
                netCashChange: '1.23',
              },
            ],
            netLiquidCashChange: '1.23',
            openingBalanceChange: '0.00',
          },
        ],
      }).success,
    ).toBe(false);
  });
});
