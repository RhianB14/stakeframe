import {
  accountWebSettingsResponseSchema,
  centralFilterLimit,
  centralFilterSetSchema,
  centralSavedFilterSchema,
  type CentralFilterSet,
  type CentralPreferences,
  type CentralSavedFilter,
} from '@stakeframe/shared';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiFailure, request } from './api.js';

export function filterKeys(owner: string, coin: 'BRL' | 'USD', wallet?: string) {
  const address = coin === 'USD' ? (wallet?.toLowerCase() ?? '') : 'geral';
  return {
    scope: coin === 'USD' && address ? 'USD:' + address : coin,
    local: ['stakeframe.filters.v1.registro', owner, coin, address].join('.'),
  };
}

type FilterValue = Omit<CentralSavedFilter, 'name'>;
export function sameFilter(a: FilterValue, b: FilterValue) {
  return (
    a.search === b.search &&
    a.extra.source === b.extra.source &&
    a.extra.min === b.extra.min &&
    a.extra.max === b.extra.max &&
    (Object.keys(a.rules) as (keyof FilterValue['rules'])[]).every(
      (key) => a.rules[key] === b.rules[key],
    )
  );
}

export function mergeLegacyFilters(existing: CentralSavedFilter[], legacy: unknown[]) {
  const views = [...existing];
  const pending: unknown[] = [];
  for (const raw of legacy) {
    const parsed = centralSavedFilterSchema.safeParse(raw);
    if (!parsed.success) {
      pending.push(raw);
      continue;
    }
    const filter = parsed.data;
    let name = filter.name;
    let index = 2;
    // A retry after a lost response must recognize the same renamed filter.
    for (;;) {
      const match = views.find((v) => v.name.toLowerCase() === name.toLowerCase());
      if (!match) {
        if (views.length >= centralFilterLimit) pending.push(raw);
        else views.push({ ...filter, name });
        break;
      }
      if (sameFilter(match, filter)) break;
      const suffix = ' (' + index++ + ')';
      name = filter.name.slice(0, 32 - suffix.length) + suffix;
    }
  }
  return { views, pending };
}

function readLegacy(key: string) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const source: unknown = JSON.parse(raw);
    if (
      !source ||
      typeof source !== 'object' ||
      !('views' in source) ||
      !Array.isArray(source.views)
    )
      return null;
    return { raw, values: source.views as unknown[] };
  } catch {
    return null;
  }
}

export function useAccountFilters({
  owner,
  coin,
  wallet,
  save,
}: {
  owner: string;
  coin: 'BRL' | 'USD';
  wallet: string | undefined;
  save: (patch: CentralPreferences) => Promise<unknown>;
}) {
  const { scope, local } = filterKeys(owner, coin, wallet);
  const account = useQuery({
    queryKey: ['product', 'account-web-settings', owner],
    queryFn: ({ signal }) =>
      request('/api/v1/account/web-settings', accountWebSettingsResponseSchema, { signal }),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    retry: false,
  });
  const current: CentralFilterSet = account.data?.central?.filterSets?.find(
    (set) => set.scope === scope,
  ) ?? { scope, revision: 0, views: [] };
  const [legacy, setLegacy] = useState(() => readLegacy(local));
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState('');
  const [failure, fail] = useState('');
  const attempted = useRef(false);
  const waiting = !!legacy && !attempted.current;
  async function commit(next: CentralFilterSet, message: string) {
    const validated = centralFilterSetSchema.safeParse(next);
    if (!validated.success) {
      fail('Confira os campos, o nome e o limite de ' + centralFilterLimit + ' filtros por banca.');
      return false;
    }
    setBusy(true);
    notify('');
    fail('');
    try {
      const result = accountWebSettingsResponseSchema.parse(
        await save({ filterSets: [validated.data] }),
      );
      const persisted = result.central?.filterSets?.find((item) => item.scope === scope);
      if (
        !persisted ||
        persisted.revision !== current.revision + 1 ||
        JSON.stringify({ ...persisted, revision: current.revision }) !==
          JSON.stringify(validated.data)
      )
        throw Error('SAVE_NOT_CONFIRMED');
      notify(message);
      return true;
    } catch (error) {
      const conflict = error instanceof ApiFailure && error.status === 409;
      fail(
        conflict
          ? 'Os filtros mudaram em outro navegador. Confira a lista atualizada e tente novamente.'
          : 'Não foi possível confirmar a sincronização dos filtros. Tente novamente.',
      );
      await account.refetch();
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function migrate() {
    if (!legacy || busy) return;
    attempted.current = true;
    const { views, pending } = mergeLegacyFilters(current.views, legacy.values);
    if (
      views.length !== current.views.length &&
      !(await commit({ ...current, views }, 'Filtros deste navegador sincronizados com a conta.'))
    )
      return;
    try {
      if (localStorage.getItem(local) !== legacy.raw) {
        setLegacy(readLegacy(local));
        return;
      }
      if (pending.length) localStorage.setItem(local, JSON.stringify({ views: pending }));
      else localStorage.removeItem(local);
      setLegacy(pending.length ? readLegacy(local) : null);
      if (pending.length)
        fail(
          'Alguns filtros antigos ficaram neste navegador por problema de formato ou limite de espaço.',
        );
    } catch {
      fail('Filtros sincronizados. O navegador manteve a cópia local.');
    }
  }
  useEffect(() => {
    if (account.isSuccess && !account.isFetching && legacy && !attempted.current) void migrate();
  }, [account.isSuccess, account.isFetching, legacy]);
  return {
    current,
    busy: busy || waiting || !account.data,
    notice,
    failure,
    commit,
    retry: legacy ? migrate : null,
    unavailable: account.isError,
    refresh: () => void account.refetch(),
  };
}
