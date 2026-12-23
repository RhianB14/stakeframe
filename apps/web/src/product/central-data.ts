import { isTrialReceipt } from './polymarket-delivery.js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import {
  betPageSchema,
  polymarketProfileSchema,
  polymarketPaperStateSchema,
  telegramReceiptPageSchema,
  recommendationListSchema,
  type Bet,
  type TelegramReceipt,
  type RecommendationItem,
  type Workspace,
} from '@stakeframe/shared';
import { request } from './api.js';
import { positions, walletWindow, type Mark } from './central-model.js';

// A stalled fetch otherwise holds the shared query open across polling ticks.
function historyRead(signal: AbortSignal): RequestInit {
  return { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) };
}

async function readBets(signal: AbortSignal) {
  const items = new Map<string, Bet>();
  for (let page = 1; ; page++) {
    const data = await request(
      '/api/v1/bets?page=' + page + '&pageSize=100',
      betPageSchema,
      historyRead(signal),
    );
    for (const bet of data.items) items.set(bet.id, bet);
    if (items.size === data.total) return [...items.values()];
    if (!data.items.length || page * 100 >= data.total)
      throw new Error('O histórico mudou durante a leitura. Atualize a página.');
  }
}
async function readMarks(wallet: string, signal: AbortSignal) {
  const marks = new Map<string, Mark>(),
    resolved = new Set<string>(),
    cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const url: string =
      '/api/v1/polymarket/traders/' +
      wallet +
      '/positions?status=OPEN' +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const data = await request(url, polymarketProfileSchema, { signal });
    for (const p of data.positions) marks.set(p.tokenId, p);
    for (const p of data.resolvedPositions ?? []) resolved.add(p.tokenId);
    cursor = data.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('Paginação incompleta');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { marks, resolved };
}
async function receipts(signal: AbortSignal) {
  const list = new Map<string, TelegramReceipt>();
  for (let page = 1; page <= 5; page++) {
    const data = await request(
      '/api/v1/polymarket/telegram-receipts?mode=real&page=' + page,
      telegramReceiptPageSchema,
      { signal },
    );
    for (const r of data.items) list.set(r.key, r);
    if (!data.more) return [...list.values()];
  }
  // Include older delivery problems without paging through the entire sent history.
  const seenPages = new Set<string>();
  for (let page = 1; ; page++) {
    const data = await request(
      '/api/v1/polymarket/telegram-receipts?mode=real&issues=1&page=' + page,
      telegramReceiptPageSchema,
      { signal },
    );
    for (const r of data.items) list.set(r.key, r);
    if (!data.more) break;
    const first = data.items[0]?.key;
    if (!first || seenPages.has(first) || page >= 100000)
      throw new Error('Consulta de recibos incompleta.');
    seenPages.add(first);
  }
  return [...list.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
async function profiles(signal: AbortSignal) {
  const out = new Map<string, RecommendationItem>();
  for (let page = 1; ; page++) {
    const result = await request(
      '/api/v1/polymarket/recommendations?view=following&minPositions=0&limit=100&days=30&omitOptions=1&page=' +
        page,
      recommendationListSchema,
      { signal },
    );
    for (const row of result.items) out.set(row.wallet.toLowerCase(), row);
    if (page * 100 >= result.total || !result.items.length) break;
  }
  return out;
}
export const realLedgerQuery = {
  queryKey: ['product', 'polymarket-real-entries'],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    request('/api/v1/polymarket/paper-state', polymarketPaperStateSchema, historyRead(signal)),
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: 'always',
  retry: 1,
} as const;
export function useCentralLedger(enabled = true, interval = 15_000) {
  return useQuery({
    ...realLedgerQuery,
    enabled,
    refetchInterval: interval,
  });
}
function betsQuery(owner: string) {
  return {
    queryKey: ['product', 'central', 'bets', owner],
    queryFn: ({ signal }: { signal: AbortSignal }) => readBets(signal),
    retry: 1,
  };
}
export function useSearchBets(owner: string, enabled: boolean) {
  return useQuery({ ...betsQuery(owner), enabled, staleTime: 60_000, refetchOnWindowFocus: false });
}
export function useCentralData(owner: string, workspace: Workspace, tab: string, pm: boolean) {
  const ledger = useCentralLedger(true, pm ? 5_000 : 15_000);
  const state = ledger.data?.state;
  const scope = walletWindow(state);
  const bets = useQuery({
    ...betsQuery(owner),
    enabled: !pm,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: 60000,
    retry: 1,
  });
  // A version change refreshes the same account's list in place. A temporary
  // error must leave the last successful page and the user's filters mounted.
  const version = useRef(workspace.version);
  const { refetch } = bets;
  useEffect(() => {
    if (!pm && version.current !== workspace.version) void refetch();
    version.current = workspace.version;
  }, [pm, workspace.version, refetch]);
  const delivery = useQuery({
    queryKey: ['product', 'central', 'receipts', owner, scope.wallet, scope.from],
    queryFn: ({ signal }) => receipts(signal),
    enabled: pm && !scope.blocked && ['avisos', 'conciliacao', 'relatorio'].includes(tab),
    staleTime: 20000,
    refetchInterval: 60000,
    retry: 1,
  });
  const portfolio = useQuery({
    queryKey: ['product', 'central', 'marks', owner, scope.wallet, scope.from],
    queryFn: ({ signal }) => readMarks(scope.wallet!, signal),
    enabled:
      pm &&
      !!scope.wallet &&
      [
        'bot',
        'acompanhar',
        'conciliacao',
        'exposicao',
        'painel',
        'banca',
        'apostas',
        'relatorio',
        'tipsters',
        'ranking',
      ].includes(tab),
    staleTime: 30000,
    refetchInterval: 60000,
    retry: 1,
  });
  const ranking = useQuery({
    queryKey: ['product', 'central', 'profiles', owner],
    queryFn: ({ signal }) => profiles(signal),
    enabled: pm && (tab === 'ranking' || tab === 'tipsters'),
    staleTime: 120000,
    retry: 1,
  });
  const orders = new Set(positions(state).map((r) => r.orderId));
  const messages =
    !pm || scope.blocked
      ? undefined
      : delivery.data?.filter(
          (x) =>
            Date.parse(x.createdAt) >= scope.from &&
            (!x.orderId || orders.has(x.orderId)) &&
            !isTrialReceipt(x),
        );
  return { ledger, state, scope, bets, portfolio, ranking, delivery, messages };
}
export type CentralData = ReturnType<typeof useCentralData>;
