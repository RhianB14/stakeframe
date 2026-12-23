import { describe, it, expect } from 'vitest';
import {
  centralFilterSetSchema,
  centralPreferencesPatchSchema,
  centralFilterLimit,
  centralSavedFilterSchema,
} from '../../packages/shared/src/index.js';
import { filterKeys, mergeLegacyFilters } from '../../apps/web/src/product/central-filter-views.js';
const view = centralSavedFilterSchema.parse({
  name: 'Tênis',
  rules: { status: 'open', sport: 'Tênis', tipster: '', house: '', from: '', to: '' },
  extra: { min: '1.5', max: '2.5', source: '' },
  search: 'Aurora',
});
describe('central filter views', () => {
  it('retains case-insensitive address isolation and the precise legacy key', () => {
    const wallet = '0x' + 'A'.repeat(40);
    expect(filterKeys('A', 'USD', wallet)).toEqual({
      scope: 'USD:' + wallet.toLowerCase(),
      local: 'stakeframe.filters.v1.registro.A.USD.' + wallet.toLowerCase(),
    });
    expect(filterKeys('A', 'BRL', wallet)).toEqual({
      scope: 'BRL',
      local: 'stakeframe.filters.v1.registro.A.BRL.geral',
    });
    expect(filterKeys('A', 'USD').scope).not.toBe(filterKeys('B', 'USD', wallet).scope);
    expect(filterKeys('A', 'USD').local).not.toBe(filterKeys('B', 'USD').local);
  });
  it('merges identical, conflicting and invalid records without overwriting another view', () => {
    const other = { ...view, search: 'Central' };
    const { views, pending } = mergeLegacyFilters([view], [view, other, { name: 'invalid' }]);
    expect(views).toEqual([view, { ...other, name: 'Tênis (2)' }]);
    expect(pending).toEqual([{ name: 'invalid' }]);
    expect(mergeLegacyFilters(views, [other]).views).toEqual(views);
    expect(
      mergeLegacyFilters(
        Array.from({ length: centralFilterLimit }, (_, i) => ({ ...view, name: 'F' + i })),
        [view],
      ).pending,
    ).toEqual([view]);
  });
  it('rejects invalid scopes, dates, odds, duplicate names and multi-wallet writes', () => {
    const set = { scope: 'BRL', revision: 0, views: [view] };
    expect(centralFilterSetSchema.safeParse({ ...set, scope: 'USD:0x1' }).success).toBe(false);
    expect(
      centralFilterSetSchema.safeParse({ ...set, views: [view, { ...view, name: 'tênis' }] })
        .success,
    ).toBe(false);
    expect(
      centralSavedFilterSchema.safeParse({ ...view, extra: { ...view.extra, max: '1' } }).success,
    ).toBe(false);
    expect(
      centralSavedFilterSchema.safeParse({
        ...view,
        rules: { ...view.rules, from: '2026-06-04', to: '2026-06-01' },
      }).success,
    ).toBe(false);
    expect(
      centralPreferencesPatchSchema.safeParse({ filterSets: [set, { ...set, scope: 'USD' }] })
        .success,
    ).toBe(false);
  });
});
