import { recommendationSportOf, recommendationSports } from './polymarket-sports.js';
import { LoadingStatus } from '../components/ui/loading-status.js';
import { useSavedFilter } from './saved-filter.js';
import { Button } from '../components/ui/button.js';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useEffect, useState } from 'react';
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  POLYMARKET_RANKING_MAX_LIMIT,
  POLYMARKET_GLOBAL_FILTER_LABELS,
  POLYMARKET_GLOBAL_FILTERS,
  POLYMARKET_GLOBAL_SORT_LABELS,
  POLYMARKET_GLOBAL_SORTS,
  polymarketFavoriteCreatedSchema,
  polymarketFavoriteRemovedSchema,
  polymarketExposureStake,
  polymarketFavoritesResponseSchema,
  polymarketRankingSchema,
  polymarketRecentVolumeSchema,
  polymarketProfileSchema,
  type PolymarketProfile,
  type LeaderboardTimePeriod,
  formatExactDecimal,
  rankingSampleLabel,
  type PolymarketGlobalFilter,
  type PolymarketGlobalSort,
} from '@stakeframe/shared';
import { localPolymarketGlobal } from './polymarket-global-data.js';
import {
  globalView,
  type GlobalCardView,
  type GlobalMetricView,
} from './polymarket-global-view.js';
import { ApiFailure, request } from './api.js';

import { ProductErrorIcon } from './product-error-icon.js';

const rankingPageSizes = [3, 6, 12, 24, 48, 96];
const rankingPageSizeKey = 'stakeframe.polymarket.ranking.page-size';

function readRankingPageSize() {
  try {
    const saved = Number(window.localStorage.getItem(rankingPageSizeKey));
    return rankingPageSizes.includes(saved) ? saved : 12;
  } catch {
    return 12;
  }
}

function saveRankingPageSize(size: number) {
  try {
    window.localStorage.setItem(rankingPageSizeKey, String(size));
  } catch {
    // The selection still applies during this visit if storage is unavailable.
  }
}

const periodLabels = {
  DAY: '24 horas',
  WEEK: '7 dias',
  MONTH: '30 dias',
  ALL: 'Todo o período',
} as const;

const cardAmount = new Intl.NumberFormat('pt-BR', {
  notation: 'compact',
  maximumFractionDigits: 2,
});

function compactUsd(amount: string) {
  return `US$ ${cardAmount.format(Number(amount))}`;
}

const ROI_TRADER_BATCH = 80;
const ROI_HISTORY_PAGE_LIMIT = 16;
const ROI_CONCURRENCY = 4;

type RecommendationCategory = 'OVERALL' | 'SPORTS' | 'ESPORTS';

type UnitHistory = {
  roi: number;
  profit: number;
  unitsWon: number;
  invested: number;
  positions: number;
  drawdown: number;
  positiveWeeks: number;
  activeWeeks: number;
  bestShare: number | null;
  collectedAt: number;
};

function summarizeUnitHistory(
  rows: PolymarketProfile['positions'],
  roi: number,
  profit: number,
  unitsWon: number,
  invested: number,
): UnitHistory {
  const weeks = new Map<number, number>();
  let balance = 0;
  let peak = 0;
  let drawdown = 0;
  let grossGains = 0;
  let bestTrade = 0;
  const ordered = [...rows].sort(
    (a, b) => (a.activityAt ?? 0) - (b.activityAt ?? 0) || a.tokenId.localeCompare(b.tokenId),
  );
  for (const row of ordered) {
    const result = row.pnl! / row.entryCost!;
    balance += result;
    peak = Math.max(peak, balance);
    drawdown = Math.max(drawdown, peak - balance);
    grossGains += Math.max(0, result);
    bestTrade = Math.max(bestTrade, result);
    const week = Math.floor(((row.activityAt ?? 0) + 3 * 86_400) / (7 * 86_400));
    weeks.set(week, (weeks.get(week) ?? 0) + result);
  }
  return {
    roi,
    profit,
    unitsWon,
    invested,
    positions: rows.length,
    drawdown,
    positiveWeeks: [...weeks.values()].filter((value) => value > 0).length,
    activeWeeks: weeks.size,
    bestShare: grossGains > 0 ? bestTrade / grossGains : null,
    collectedAt: Date.now(),
  };
}
type RoiResult = number | UnitHistory | null | 'incomplete' | 'error';
const roiWalletKey = (
  wallet: string,
  start?: number,
  category?: RecommendationCategory,
  sport?: string,
) => ['polymarket', 'realized-roi-wallet', wallet, start, category, sport];

async function realizedRoi(
  wallet: string,
  signal: AbortSignal,
  start?: number,
  category: RecommendationCategory = 'OVERALL',
  sport?: string,
): Promise<RoiResult> {
  const cursors = new Set<string>();
  const positions = new Map<string, PolymarketProfile['positions'][number]>();
  let cursor: string | undefined;
  for (let page = 0; page < ROI_HISTORY_PAGE_LIMIT && !signal.aborted; page += 1) {
    const params = new URLSearchParams({ status: 'CLOSED' });
    if (cursor) params.set('cursor', cursor);
    if (start !== undefined) params.set('start', String(start));
    const {
      positions: batch,
      nextCursor,
      snapshot,
    } = await request(
      `/api/v1/polymarket/traders/${wallet}/positions?${params}`,
      polymarketProfileSchema,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
    );
    if (!start && !cursor && snapshot?.complete) return snapshot.roi;
    for (const row of batch) {
      if (start !== undefined && (row.activityAt === null || row.activityAt < start)) continue;
      if (category !== 'OVERALL') {
        const modality = recommendationSportOf(row);
        if (modality?.category !== category || (sport && modality.id !== sport)) continue;
      }
      const previous = positions.get(row.tokenId);
      if (!previous || (row.activityAt ?? -1) > (previous.activityAt ?? -1))
        positions.set(row.tokenId, row);
    }
    if (!nextCursor) {
      let pnl = 0;
      let cost = 0;
      let unitsWon = 0;
      for (const row of positions.values()) {
        if (row.pnl === null || row.entryCost === null || row.entryCost <= 0) return null;
        pnl += row.pnl;
        cost += row.entryCost;
        if (start) unitsWon += row.pnl / row.entryCost;
      }
      const roi = pnl / cost;
      if (cost <= 0 || !Number.isFinite(roi) || !Number.isFinite(unitsWon)) return null;
      return start !== undefined
        ? summarizeUnitHistory([...positions.values()], roi, pnl, unitsWon, cost)
        : roi;
    }
    if (cursors.has(nextCursor)) return 'incomplete';
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return 'incomplete';
}
function useRealizedRoi(
  wallets: string[],
  enabled: boolean,
  start?: number,
  category?: RecommendationCategory,
  sport?: string,
) {
  const client = useQueryClient();
  const staleTime = 30 * 60_000;
  const observed = useQueries({
    queries: (enabled ? wallets : []).map((wallet) => ({
      queryKey: roiWalletKey(wallet, start, category, sport),
      enabled: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        realizedRoi(wallet, signal, start, category, sport),
    })),
  });
  const batch = useQuery({
    queryKey: ['polymarket', 'realized-roi', wallets, start, category, sport],
    enabled: enabled && wallets.length > 0,
    staleTime,
    retry: false,
    queryFn: async ({ signal }) => {
      let index = 0;
      const results: Record<string, RoiResult> = {};
      async function loadWallets() {
        while (!signal.aborted && index < wallets.length) {
          const wallet = wallets[index++]!;
          const key = roiWalletKey(wallet, start, category, sport);
          const cached = client.getQueryState<RoiResult>(key);
          if (
            cached?.data !== undefined &&
            cached.data !== 'error' &&
            Date.now() - cached.dataUpdatedAt < staleTime
          ) {
            results[wallet] = cached.data;
            continue;
          }
          try {
            const value = await realizedRoi(wallet, signal, start, category, sport);
            if (!signal.aborted) {
              results[wallet] = value;
              client.setQueryData(key, value);
            }
          } catch {
            if (!signal.aborted) {
              results[wallet] = 'error';
              client.setQueryData(key, 'error');
            }
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(ROI_CONCURRENCY, wallets.length) }, loadWallets),
      );
      return results;
    },
  });
  const data: Record<string, number | null> = {};
  const statuses: Record<string, RoiResult> = {};
  const unitHistories: Record<string, UnitHistory> = {};
  wallets.forEach((wallet, index) => {
    const cached = observed[index]?.data;
    const value = cached === undefined ? batch.data?.[wallet] : cached;
    if (value === undefined) return;
    statuses[wallet] = value;
    if (typeof value === 'number' || value === null) data[wallet] = value;
    else if (typeof value === 'object') {
      unitHistories[wallet] = value;
      data[wallet] = value.roi;
    }
  });
  return { ...batch, data, statuses, unitHistories };
}

const recommendationCandidateLimit = 100;
const recommendationDisplayLimit = 24;
const recommendationVolumeConcurrency = 4;
const recommendationMinPositions = 20;
const recommendationCategories = [
  { value: 'OVERALL', label: 'Todos' },
  { value: 'SPORTS', label: 'Esportes' },
  { value: 'ESPORTS', label: 'E-sports' },
] as const;

export function PolymarketRecommendationsPage() {
  const client = useQueryClient();
  const [savedCategory, setCategory] = useSavedFilter<
    (typeof recommendationCategories)[number]['value']
  >('pm-recommendations.category', 'OVERALL');
  const category = recommendationCategories.some(({ value }) => value === savedCategory)
    ? savedCategory
    : 'OVERALL';
  const [savedSport, setSport] = useSavedFilter('pm-recommendations.sport', '');
  const sportOptions = recommendationSports.filter(
    (sport) => category === 'OVERALL' || sport.category === category,
  );
  const selectedSport = sportOptions.find((sport) => sport.id === savedSport);
  const rankingCategory = selectedSport?.category ?? category;
  const [savedDays, setDays] = useSavedFilter<14 | 30 | 60>('pm-recommendations.period', 30);
  const days = savedDays === 14 || savedDays === 60 ? savedDays : 30;
  const utcDay = Math.floor(Date.now() / 86_400_000);
  const start = (utcDay - days + 1) * 86_400;
  const sources = useQueries({
    queries: (['PNL', 'VOL'] as const).map((orderBy) => ({
      queryKey: ['polymarket', 'ranking', rankingCategory, orderBy, 'MONTH'],
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const params = new URLSearchParams({
          category: rankingCategory,
          timePeriod: 'MONTH',
          orderBy,
          limit: String(POLYMARKET_RANKING_MAX_LIMIT),
        });
        return request(`/api/v1/polymarket/ranking?${params}`, polymarketRankingSchema, { signal });
      },
      staleTime: 60_000,
    })),
  });
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema, { signal }),
  });
  const [profitSource, volumeSource] = sources;
  const candidateLoading = sources.some((source) => source.isPending) || favorites.isPending;
  const candidateErrors = [...sources, favorites].filter((source) => source.isError);
  const missingRanking = sources.some((source) => source.data?.series.available === false);
  const matched = new Set(
    [...(profitSource?.data?.rows ?? []), ...(volumeSource?.data?.rows ?? [])].map((trader) =>
      trader.proxyWallet.toLowerCase(),
    ),
  );
  const favoriteCandidates = (favorites.data?.favorites ?? []).filter(
    (trader) => rankingCategory === 'OVERALL' || matched.has(trader.proxyWallet.toLowerCase()),
  );
  const candidatesByWallet = new Map<string, { proxyWallet: string; userName: string }>(
    favoriteCandidates.map((trader) => [trader.proxyWallet.toLowerCase(), trader] as const),
  );
  const candidateLists = [profitSource?.data?.rows ?? [], volumeSource?.data?.rows ?? []];
  for (
    let rank = 0;
    rank < Math.max(...candidateLists.map((rows) => rows.length)) &&
    candidatesByWallet.size < recommendationCandidateLimit;
    rank += 1
  ) {
    for (const rows of candidateLists) {
      const trader = rows[rank];
      if (trader && candidatesByWallet.size < recommendationCandidateLimit) {
        const wallet = trader.proxyWallet.toLowerCase();
        if (!candidatesByWallet.has(wallet)) candidatesByWallet.set(wallet, trader);
      }
    }
  }
  const candidates = [...candidatesByWallet.values()];
  const volumeStaleTime = 5 * 60_000;
  const volumeCandidates = rankingCategory === 'OVERALL' ? candidates : [];
  const volumeKeys = volumeCandidates.map(({ proxyWallet }) => [
    'polymarket',
    'recent-volume',
    proxyWallet,
    days,
    utcDay,
  ]);
  const volumeStates = volumeKeys.map((key) => client.getQueryState(key));
  let volumeSlots =
    recommendationVolumeConcurrency -
    volumeStates.filter((state) => state?.fetchStatus === 'fetching').length;
  const volumeQueries = volumeCandidates.map(({ proxyWallet }, index) => {
    const queryKey = volumeKeys[index]!;
    const state = volumeStates[index];
    const fresh = state?.status === 'success' && Date.now() - state.dataUpdatedAt < volumeStaleTime;
    const enabled =
      !candidateLoading &&
      (state?.fetchStatus === 'fetching' ||
        (!fresh && state?.status !== 'error' && volumeSlots-- > 0));
    return {
      queryKey,
      enabled,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request(
          `/api/v1/polymarket/traders/${proxyWallet}/recent-volume?days=${days}`,
          polymarketRecentVolumeSchema,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) },
        ),
      staleTime: volumeStaleTime,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    };
  });
  const volumes = useQueries({ queries: volumeQueries });
  const volumeLoading = volumes.some((item) => item.isPending);
  const volumeFailures = volumes.filter((item) => item.isError);
  const roi = useRealizedRoi(
    candidates.map(({ proxyWallet }) => proxyWallet.toLowerCase()),
    !candidateLoading,
    start,
    rankingCategory,
    selectedSport?.id,
  );
  const eligible = candidates.flatMap((trader, index) => {
    const history = roi.unitHistories[trader.proxyWallet.toLowerCase()];
    const observed = volumes[index]?.data;
    const volume = rankingCategory === 'OVERALL' ? observed?.volume : history?.invested;
    return history &&
      volume &&
      volume > 0 &&
      history.profit > 0 &&
      history.roi > 0 &&
      history.unitsWon > 0 &&
      history.positions >= recommendationMinPositions
      ? [{ trader, volume, complete: observed?.complete ?? true, ...history }]
      : [];
  });
  const suggestions = eligible
    .map((item) => {
      const rank = (metric: 'profit' | 'volume' | 'roi' | 'unitsWon' | 'positiveWeeks') =>
        1 + eligible.filter((other) => other[metric] > item[metric]).length;
      return {
        ...item,
        combinedRank:
          rank('profit') +
          rank('volume') +
          rank('roi') +
          2 * rank('unitsWon') +
          2 * rank('positiveWeeks'),
      };
    })
    .sort(
      (a, b) =>
        a.combinedRank - b.combinedRank ||
        b.unitsWon - a.unitsWon ||
        (a.bestShare ?? 1) - (b.bestShare ?? 1) ||
        b.positions - a.positions ||
        b.profit - a.profit ||
        a.trader.proxyWallet.localeCompare(b.trader.proxyWallet),
    )
    .slice(0, recommendationDisplayLimit);

  return (
    <section className="panel" aria-labelledby="pm-recommendations-title">
      <div className="section-heading">
        <div>
          <h2 id="pm-recommendations-title">Tipsters para acompanhar</h2>
          <p>Compare tipsters ativos com lucro, ROI real e saldo em unidades positivos.</p>
        </div>
      </div>
      <div className="polymarket-recommendation-filters">
        <div className="global-filter-group" role="group" aria-label="Categoria das recomendações">
          {recommendationCategories.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`global-chip${category === value ? ' is-active' : ''}`}
              aria-pressed={category === value}
              onClick={() => setCategory(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="polymarket-sport-filter">
          Modalidade
          <select
            value={selectedSport?.id ?? ''}
            onChange={(event) => setSport(event.target.value)}
          >
            <option value="">Todas as modalidades</option>
            {sportOptions.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="global-filter-group" role="group" aria-label="Período da comparação">
          {([14, 30, 60] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={`global-chip${days === value ? ' is-active' : ''}`}
              aria-pressed={days === value}
              onClick={() => setDays(value)}
            >
              {value} dias
            </button>
          ))}
        </div>
      </div>
      <p className="panel-footnote">
        Até {recommendationCandidateLimit} perfis dos rankings mensais por lucro e volume e dos seus
        favoritos. A classificação dá mais peso ao saldo em unidades e às semanas positivas nos
        últimos {days} dias UTC. Cada seleção conta uma vez, com 1 U simulada e mínimo de{' '}
        {recommendationMinPositions} posições encerradas.
        {rankingCategory !== 'OVERALL' &&
          ' As métricas usam seleções da categoria identificadas no histórico.'}
      </p>
      <p className="panel-footnote">
        {candidates.length} perfis na amostra · {Object.keys(roi.unitHistories).length} históricos
        completos com dados de cálculo ·{' '}
        {Object.values(roi.statuses).filter((status) => status === 'incomplete').length} parciais.
      </p>
      {(candidateLoading || volumeLoading || roi.isFetching) && (
        <LoadingStatus>
          Analisando perfis… A ordem pode mudar conforme os resultados chegam.
        </LoadingStatus>
      )}
      {(candidateErrors.length > 0 || missingRanking) && (
        <div className="notice warning" role="alert">
          <p>Carregamento parcial dos rankings e favoritos desta categoria.</p>
          <Button
            onClick={() => {
              for (const source of sources) {
                if (source.isError || source.data?.series.available === false)
                  void source.refetch();
              }
              if (favorites.isError) void favorites.refetch();
            }}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      {(Object.values(roi.statuses).includes('error') || volumeFailures.length > 0) && (
        <div className="notice warning">
          <p>
            Dados pendentes em {volumeFailures.length} consultas de volume e{' '}
            {Object.values(roi.statuses).filter((status) => status === 'error').length} de ROI.
          </p>
          <Button
            variant="secondary"
            disabled={roi.isFetching}
            onClick={() => {
              if (Object.values(roi.statuses).includes('error')) void roi.refetch();
              volumes.forEach((item, index) => {
                if (item.isError)
                  void client.resetQueries({
                    queryKey: volumeQueries[index]!.queryKey,
                    exact: true,
                  });
              });
            }}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      {!candidateLoading &&
        !volumeLoading &&
        !roi.isFetching &&
        candidateErrors.length === 0 &&
        !missingRanking &&
        volumeFailures.length === 0 &&
        !Object.values(roi.statuses).includes('error') &&
        suggestions.length === 0 && (
          <p>Nenhum perfil da amostra atende aos critérios no período selecionado.</p>
        )}
      {suggestions.length > 0 && (
        <ul className="global-grid global-grid-recommendations" aria-label="Tipsters recomendados">
          {suggestions.map(
            (
              {
                trader,
                profit,
                volume,
                roi: realized,
                complete,
                unitsWon,
                positions,
                drawdown,
                positiveWeeks,
                activeWeeks,
                bestShare,
                collectedAt,
              },
              index,
            ) => {
              const name = trader.userName?.trim().replace(/^@+/, '') || trader.proxyWallet;
              return (
                <li key={trader.proxyWallet}>
                  <article className="global-card global-card-ranking">
                    <FavoriteStar proxyWallet={trader.proxyWallet} traderName={name} />
                    <a
                      className="global-card-link"
                      href={`#/polymarket/tipster/${trader.proxyWallet}`}
                    >
                      <header className="global-card-head">
                        <span className="global-card-identity">
                          <span className="global-card-title">
                            <span className="global-card-rank">#{index + 1}</span>
                            <span className="global-card-name">{name}</span>
                          </span>
                          <small className="global-card-scope">
                            {positions} posições encerradas · histórico completo
                          </small>
                        </span>
                      </header>
                      <dl className="global-metrics">
                        <div>
                          <dt>ROI real</dt>
                          <dd>{probability.format(realized)}</dd>
                        </div>
                        <div>
                          <dt>Saldo em unidades</dt>
                          <dd className="pm-gain">+{units.format(unitsWon)} U</dd>
                        </div>
                        <div>
                          <dt>Lucro</dt>
                          <dd>{compactUsd(String(profit))}</dd>
                        </div>
                        <div>
                          <dt>
                            {rankingCategory === 'OVERALL'
                              ? `Volume em ${days} dias`
                              : `Investido em ${days} dias`}
                          </dt>
                          <dd>
                            {!complete && '≥ '}
                            {compactUsd(String(volume))}
                          </dd>
                        </div>
                        <div>
                          <dt>Semanas positivas</dt>
                          <dd>
                            {positiveWeeks}/{activeWeeks}
                          </dd>
                        </div>
                        <div>
                          <dt>Pior queda</dt>
                          <dd>{units.format(drawdown)} U</dd>
                        </div>
                        <div>
                          <dt>Melhor operação / ganhos brutos</dt>
                          <dd>{bestShare === null ? '—' : probability.format(bestShare)}</dd>
                        </div>
                      </dl>
                      <small className="global-card-scope">
                        Consultado em {positionDate.format(collectedAt)}
                      </small>
                    </a>
                  </article>
                </li>
              );
            },
          )}
        </ul>
      )}
    </section>
  );
}

const rankingSorts = [
  { value: 'PNL', label: 'Lucro' },
  { value: 'ROI', label: 'ROI real' },
  { value: 'VOLUME', label: 'Volume' },
] as const;

/**
 * STK-F3-04 — a tela Global do Polymarket em CARDS.
 *
 * O dono pediu esta tela três vezes, e cada uma das três reclamações é
 * respondida por uma decisão deste arquivo:
 *
 *  1) "eu queria os tipsters em cards" — é uma GRADE, não tabela e não
 *     gráfico. Os gráficos pequenos que ele viu eram o formato anterior, e
 *     a densidade vem de carregar mais dado por card, não de encolher.
 *
 *  2) "o filtro lateral não fazia nada" — os dois grupos de filtro estão no
 *     topo e ELEMENTS `<button>` de verdade, com `aria-pressed`. O estado
 *     vive em `useState` e a lista é derivada dele. Um filtro que não muda
 *     a lista não é um filtro, e o E2E mede a Mudança da lista.
 *
 *  3) "só sports e e-sports" — a lista vem de `POLYMARKET_GLOBAL_FILTERS`,
 *     que é a lista OFICIAL de 11 filtrada para duas. Não há onde clicar
 *     para pedir cripto ou política.
 *
 * R1/R2/R4/R5/R8 estão no módulo de view e são provadas lá. O que este
 * arquivo garante é o resto:
 *
 *  - O CARD INTEIRO é uma `<a>`, então é focável, responde a Enter e tem
 *    alvo ≥ 44px. Um `<div>` com `onClick` seria clicável e inacessível.
 *  - A RETICÊNCIAS é um caractere do texto (`…` dentro do `title` e do
 *    conteúdo), não `text-overflow`: o corte somem do `innerText`.
 *  - `N` é escrito ao lado de TODA métrica, e o texto da desconhecida é
 *    "Sem base" — nunca uma casa vazia.
 *  - Não há cor inline, não há `style={{}}` e não há termo de avaliação.
 *
 * A fixture local só é habilitada em desenvolvimento quando a URL pede
 * explicitamente `?previewPolymarket=true`. A navegação normal, inclusive em
 * localhost com banco real, sempre consulta o ranking persistido pela API.
 */
export function PolymarketGlobalPage({ onlyFavorites = false }: { onlyFavorites?: boolean }) {
  const filterScope = onlyFavorites ? 'pm-favorites' : 'pm-global';
  const [filter, setFilter] = useSavedFilter<PolymarketGlobalFilter>(
    `${filterScope}.category`,
    'ALL',
  );
  const [period, setPeriod] = useSavedFilter<LeaderboardTimePeriod>(
    `${filterScope}.period`,
    'MONTH',
  );
  const [sort, setSort] = useSavedFilter<PolymarketGlobalSort>(`${filterScope}.sort`, 'PNL');
  const [pageSize, setPageSize] = useState(readRankingPageSize);
  const [page, setPage] = useState(1);
  const [roiSampleSize, setRoiSampleSize] = useState(ROI_TRADER_BATCH);
  const [favoritesOnly, setFavoritesOnly] = useSavedFilter('pm-global.only-favorites', false);
  const [search, setSearch] = useSavedFilter('pm-global.search', '');
  const [rankingSport, setRankingSport] = useSavedFilter('pm-global.sport', '');
  const [ranges, setRanges] = useSavedFilter('pm-global.ranges', {
    profitMin: '',
    profitMax: '',
    roiMin: '',
    roiMax: '',
    positions: '',
  });
  const [historyNow] = useState(() => Math.floor(Date.now() / 1000));
  const term = onlyFavorites ? '' : search.trim().replace(/^@+/, '').toLowerCase();
  const sportOptions = recommendationSports.filter(
    (item) => filter === 'ALL' || item.category === filter,
  );
  const sport = onlyFavorites ? undefined : sportOptions.find(({ id }) => id === rankingSport);
  const measuringHistory =
    !onlyFavorites && Boolean(sport || ranges.roiMin || ranges.roiMax || ranges.positions);
  const lowerBound = (value: string) => (value === '' ? -Infinity : Number(value));
  const upperBound = (value: string) => (value === '' ? Infinity : Number(value));
  const matchesSearch = (trader: { proxyWallet: string; userName: string }) =>
    !term ||
    trader.proxyWallet.toLowerCase().includes(term) ||
    trader.userName.toLowerCase().includes(term);
  const matchesProfit = (profit: string | number | null) =>
    onlyFavorites ||
    (!ranges.profitMin && !ranges.profitMax) ||
    (profit !== null &&
      Number(profit) >= lowerBound(ranges.profitMin) &&
      Number(profit) <= upperBound(ranges.profitMax));

  const isDemo =
    !onlyFavorites &&
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('previewPolymarket') === 'true';
  const view = isDemo ? globalView(localPolymarketGlobal, { category: filter, sort }) : null;
  const category = sport?.category ?? (filter === 'ALL' ? 'OVERALL' : filter);
  const orderBy = sort === 'VOLUME' ? 'VOL' : 'PNL';
  const query = useQuery({
    queryKey: ['polymarket', 'ranking', category, orderBy, period],
    queryFn: () => {
      const params = new URLSearchParams({
        category,
        timePeriod: period,
        orderBy,
        limit: String(POLYMARKET_RANKING_MAX_LIMIT),
      });
      return request(`/api/v1/polymarket/ranking?${params}`, polymarketRankingSchema);
    },
    staleTime: 60_000,
    enabled: !isDemo,
  });
  const showFavorites = onlyFavorites || favoritesOnly;
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () =>
      request(
        '/api/v1/polymarket/favorites',
        polymarketFavoritesResponseSchema,
        {},
        { decorative: true },
      ),
    enabled: !isDemo && showFavorites,
  });
  const wallets = new Set(favorites.data?.favorites.map((item) => item.proxyWallet.toLowerCase()));
  const filtersActive =
    favoritesOnly || Boolean(term || sport || Object.values(ranges).some(Boolean));
  const ranked = (query.data?.rows ?? []).filter(
    (trader) => !showFavorites || wallets.has(trader.proxyWallet.toLowerCase()),
  );
  const rankedWallets = new Set(ranked.map((row) => row.proxyWallet.toLowerCase()));
  const unranked =
    onlyFavorites && filter === 'ALL'
      ? (favorites.data?.favorites ?? [])
          .filter((item) => !rankedWallets.has(item.proxyWallet.toLowerCase()))
          .map((item) => ({
            proxyWallet: item.proxyWallet,
            userName: item.userName,
            rank: null,
            pnl: null,
            vol: null,
            profileImage: undefined,
          }))
      : [];
  const candidateRows = [...ranked, ...unranked].filter(
    (trader) => matchesSearch(trader) && (sport || matchesProfit(trader.pnl)),
  );
  const exactWallet = /^0x[a-f0-9]{40}$/.test(term) && candidateRows.length === 0 ? term : null;
  const historyStart = measuringHistory
    ? period === 'ALL'
      ? 1
      : historyNow - ({ DAY: 1, WEEK: 7, MONTH: 30 }[period] ?? 30) * 86_400
    : undefined;
  const roiWallets = candidateRows.slice(0, roiSampleSize).map((row) => row.proxyWallet);
  const nextRoiBatch = Math.min(ROI_TRADER_BATCH, candidateRows.length - roiWallets.length);
  const roi = useRealizedRoi(
    roiWallets,
    !isDemo && (sort === 'ROI' || measuringHistory),
    historyStart,
    measuringHistory ? category : undefined,
    sport?.id,
  );
  const filteredRows = measuringHistory
    ? candidateRows.flatMap((trader) => {
        const history = roi.unitHistories[trader.proxyWallet];
        if (
          !history ||
          (sport && !matchesProfit(history.profit)) ||
          history.roi * 100 < lowerBound(ranges.roiMin) ||
          history.roi * 100 > upperBound(ranges.roiMax) ||
          history.positions < Number(ranges.positions || 0)
        )
          return [];
        return [
          sport
            ? { ...trader, pnl: String(history.profit), vol: String(history.invested) }
            : trader,
        ];
      })
    : candidateRows;
  const roiAvailable = Object.values(roi.data ?? {}).filter((value) => value !== null).length;
  const rows =
    sort === 'ROI'
      ? [...filteredRows].sort(
          (a, b) =>
            (roi.data?.[b.proxyWallet] ?? -Infinity) - (roi.data?.[a.proxyWallet] ?? -Infinity),
        )
      : sport
        ? [...filteredRows].sort((a, b) =>
            sort === 'VOLUME' ? Number(b.vol) - Number(a.vol) : Number(b.pnl) - Number(a.pnl),
          )
        : filteredRows;
  const rowCount = view?.cards.length ?? rows.length;
  const pageCount = Math.max(1, Math.ceil(rowCount / pageSize));
  const currentPage = Math.min(page, pageCount);
  const firstIndex = (currentPage - 1) * pageSize;
  const demoCards = view?.cards.slice(firstIndex, firstIndex + pageSize) ?? [];
  const liveCards = rows.slice(firstIndex, firstIndex + pageSize);
  const pageWallets = liveCards.map((row) => row.proxyWallet);
  const cardRoi = useRealizedRoi(pageWallets, !isDemo && sort !== 'ROI' && !measuringHistory);
  const roiByWallet = sort === 'ROI' || measuringHistory ? roi.data : cardRoi.data;
  const roiFetching = sort === 'ROI' || measuringHistory ? roi.isFetching : cardRoi.isFetching;
  const roiStatuses = sort === 'ROI' || measuringHistory ? roi.statuses : cardRoi.statuses;
  const sortOptions = view
    ? POLYMARKET_GLOBAL_SORTS.map((value) => ({
        value,
        label: POLYMARKET_GLOBAL_SORT_LABELS[value],
      }))
    : rankingSorts;
  const firstVisible = rowCount === 0 ? 0 : firstIndex + 1;
  const lastVisible = Math.min(firstIndex + pageSize, rowCount);

  const changeFilter = (next: PolymarketGlobalFilter) => {
    setRankingSport('');
    setFilter(next);
    setRoiSampleSize(ROI_TRADER_BATCH);
    setPage(1);
  };
  const changeSort = (next: PolymarketGlobalSort) => {
    setSort(next);
    setRoiSampleSize(ROI_TRADER_BATCH);
    setPage(1);
  };

  return (
    <section className="panel" aria-labelledby="polymarket-global-title">
      <div className="section-heading">
        <div>
          <h2 id="polymarket-global-title">
            {view?.title ??
              (onlyFavorites ? 'Favoritos do ranking Polymarket' : 'Ranking global · Polymarket')}
          </h2>
          <p>{view?.subtitle ?? 'Ranking oficial da Polymarket · valores em US$ da origem'}</p>
        </div>
        <span
          className={onlyFavorites ? 'panel-footnote' : 'live-label'}
          data-testid="global-count"
        >
          {view
            ? `${view.shown} de ${view.total} tipsters`
            : onlyFavorites && favorites.data
              ? `${favorites.data.used} favoritos`
              : query.data
                ? `${rows.length} de ${query.data.requested} traders`
                : 'RANKING'}
        </span>
      </div>

      {onlyFavorites &&
        favorites.data?.limit != null &&
        favorites.data.used >= favorites.data.limit && (
          <p className="notice warning" role="status">
            Limite de {favorites.data.limit} favoritos atingido. Remova um favorito para adicionar
            outro.
          </p>
        )}
      {!view && !onlyFavorites && (
        <div className="ranking-search-row">
          <label>
            Buscar tipster
            <input
              type="search"
              value={search}
              placeholder="Nome ou carteira 0x…"
              onChange={(event) => {
                setSearch(event.target.value);
                setRoiSampleSize(ROI_TRADER_BATCH);
                setPage(1);
              }}
            />
          </label>
          <button
            className={`global-chip${period === 'WEEK' && sort === 'VOLUME' ? ' is-active' : ''}`}
            aria-pressed={period === 'WEEK' && sort === 'VOLUME'}
            title="Ordenar por volume nos últimos 7 dias"
            type="button"
            onClick={() => {
              setPeriod('WEEK');
              changeSort('VOLUME');
            }}
          >
            Em alta na semana
          </button>
          <a className="global-chip" href="#pm-recommendations">
            Recomendações
          </a>
        </div>
      )}
      {exactWallet && query.isSuccess && (
        <p className="panel-footnote">
          <a href={`#/polymarket/tipster/${exactWallet}`}>
            Abrir perfil da carteira {exactWallet.slice(0, 8)}…{exactWallet.slice(-4)}
          </a>
        </p>
      )}
      <div className={view ? 'global-filters' : 'global-filters global-ranking-filters'}>
        {!view ? (
          <div className="global-filter-group" role="group" aria-label="Período">
            <span className="global-filter-label">Período</span>
            {(['ALL', 'MONTH', 'WEEK', 'DAY'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={`global-chip${period === option ? ' is-active' : ''}`}
                aria-pressed={period === option}
                onClick={() => {
                  setPeriod(option);
                  setRoiSampleSize(ROI_TRADER_BATCH);
                  setPage(1);
                }}
              >
                {periodLabels[option]}
              </button>
            ))}
          </div>
        ) : null}
        <div className="global-filter-group" role="group" aria-label="Ordenar por">
          {!view && <span className="global-filter-label">Ordenar por</span>}
          {sortOptions.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`global-chip${sort === value ? ' is-active' : ''}`}
              aria-pressed={sort === value}
              onClick={() => changeSort(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          className="global-filter-group global-category-filters"
          role="group"
          aria-label="Filtrar por categoria"
        >
          {!view && <span className="global-filter-label">Categoria</span>}
          {POLYMARKET_GLOBAL_FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              className={`global-chip${filter === option ? ' is-active' : ''}`}
              aria-pressed={filter === option}
              onClick={() => changeFilter(option)}
            >
              {POLYMARKET_GLOBAL_FILTER_LABELS[option]}
              {view ? <span className="global-chip-count">{view.counts[option]}</span> : null}
            </button>
          ))}
        </div>
        {!view && !onlyFavorites && (
          <div className="ranking-advanced-filters">
            <label>
              Modalidade
              <select
                value={sport?.id ?? ''}
                onChange={(event) => {
                  setRankingSport(event.target.value);
                  setRoiSampleSize(ROI_TRADER_BATCH);
                  setPage(1);
                }}
              >
                <option value="">Todas as modalidades</option>
                {sportOptions.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ['profitMin', 'Lucro mínimo (US$)'],
                ['profitMax', 'Lucro máximo (US$)'],
                ['roiMin', 'ROI mínimo (%)'],
                ['roiMax', 'ROI máximo (%)'],
                ['positions', 'Mín. posições encerradas'],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={key === 'positions' ? 0 : undefined}
                  step={key === 'positions' ? 1 : 'any'}
                  value={ranges[key]}
                  onChange={(event) => {
                    setRanges({ ...ranges, [key]: event.target.value });
                    setRoiSampleSize(ROI_TRADER_BATCH);
                    setPage(1);
                  }}
                />
              </label>
            ))}
          </div>
        )}
        {!view && (
          <div
            className="global-filter-group global-ranking-actions"
            role="group"
            aria-label="Favoritos e filtros"
          >
            {!onlyFavorites && (
              <button
                className={`global-chip${favoritesOnly ? ' is-active' : ''}`}
                type="button"
                aria-pressed={favoritesOnly}
                onClick={() => {
                  setFavoritesOnly(!favoritesOnly);
                  setPage(1);
                }}
              >
                Só favoritos
              </button>
            )}
            <button
              className="global-chip"
              type="button"
              disabled={!filtersActive && filter === 'ALL' && period === 'MONTH' && sort === 'PNL'}
              onClick={() => {
                setFavoritesOnly(false);
                setSearch('');
                setRankingSport('');
                setRanges({ profitMin: '', profitMax: '', roiMin: '', roiMax: '', positions: '' });
                setRoiSampleSize(ROI_TRADER_BATCH);
                setPeriod('MONTH');
                setFilter('ALL');
                setSort('PNL');
                setPage(1);
              }}
            >
              Limpar filtros
            </button>
          </div>
        )}
      </div>

      {!view ? (
        <div>
          {showFavorites && favorites.isPending ? (
            <LoadingStatus>Carregando favoritos…</LoadingStatus>
          ) : null}
          {showFavorites && favorites.isError ? (
            <p role="alert">
              Não foi possível carregar os favoritos.{' '}
              <button type="button" onClick={() => void favorites.refetch()}>
                Tentar novamente
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      {!view && (sort === 'ROI' || measuringHistory) ? (
        <div className="global-list-controls">
          <p className="panel-footnote" role="status">
            {roi.isFetching ? 'Calculando ROI das posições encerradas… ' : ''}
            {measuringHistory
              ? 'Filtros de histórico usam as posições encerradas consultadas no período selecionado. Quando há uma modalidade, o valor investido é o custo das posições encerradas nela.'
              : `ROI realizado sobre o custo das compras, em todo o período. O cálculo exige histórico completo em até ${ROI_HISTORY_PAGE_LIMIT} páginas por perfil.`}
            {roi.isSuccess
              ? ` ROI calculado para ${roiAvailable} de ${roiWallets.length} perfis consultados. ${measuringHistory ? 'A lista inclui somente perfis que passaram pelos filtros.' : 'Os demais tipsters ficam ao final.'}`
              : ''}
          </p>
          {nextRoiBatch > 0 && (
            <button
              type="button"
              className="global-chip"
              disabled={roi.isFetching}
              onClick={() => {
                setRoiSampleSize(roiWallets.length + nextRoiBatch);
                setPage(1);
              }}
            >
              {measuringHistory
                ? `Analisar mais ${nextRoiBatch} tipsters`
                : `Calcular ROI de mais ${nextRoiBatch} tipsters`}
            </button>
          )}
        </div>
      ) : null}
      <div className="global-list-controls">
        <label className="global-page-size">
          <span>Tipsters por página</span>
          <select
            value={pageSize}
            onChange={(event) => {
              const size = Number(event.target.value);
              setPageSize(size);
              saveRankingPageSize(size);
              setPage(1);
            }}
          >
            {rankingPageSizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <span className="global-results-count" aria-live="polite">
          {firstVisible}–{lastVisible} de {rowCount} {view ? 'tipsters' : 'traders'}
        </span>
      </div>

      {view ? (
        view.cards.length === 0 ? (
          <div className="empty-state">
            <span aria-hidden="true">▤</span>
            <h3>{view.emptyTitle}</h3>
            <p>{view.emptyDetail}</p>
          </div>
        ) : (
          <ul className="global-grid" data-testid="global-grid">
            {demoCards.map((card) => (
              <li key={card.key}>
                <TipsterCard card={card} />
              </li>
            ))}
          </ul>
        )
      ) : null}
      {!view && query.isPending ? (
        <LoadingStatus>Carregando leaderboard oficial…</LoadingStatus>
      ) : null}
      {!view && query.isError ? (
        <div className="empty-state polymarket-error-card" role="alert">
          <ProductErrorIcon />
          <h3>Ranking oficial indisponível</h3>
          <p>
            A prévia precisa de uma sessão autenticada e de uma série Polymarket ingerida no
            backend.
          </p>
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        </div>
      ) : null}
      {!view && !query.isError && query.data && !query.data.series.available ? (
        <div className="empty-state" role="status">
          <h3>{query.data.completeness.label}</h3>
          <p>{query.data.completeness.detail}</p>
        </div>
      ) : null}
      {!view &&
      !query.isError &&
      query.data?.series.available &&
      rows.length === 0 &&
      (!showFavorites || favorites.isSuccess) &&
      ((sort !== 'ROI' && !measuringHistory) || !roi.isFetching) ? (
        <div className="empty-state">
          <h3>
            {onlyFavorites && !wallets.size
              ? 'Você ainda não tem favoritos'
              : showFavorites
                ? 'Nenhum trader com esses filtros'
                : sort === 'ROI'
                  ? 'Nenhum trader com ROI calculável'
                  : 'Nenhum trader nesta série'}
          </h3>
          {!showFavorites && sort !== 'ROI' ? (
            <p>A coleta está disponível, mas não trouxe linhas para esta categoria.</p>
          ) : null}
        </div>
      ) : !view && (query.data?.series.available || (onlyFavorites && rows.length > 0)) ? (
        <ul className="global-grid global-grid-ranking" data-testid="global-grid">
          {liveCards.map((trader, index) => {
            const traderRoi = roiByWallet?.[trader.proxyWallet];
            const roiStatus = roiStatuses[trader.proxyWallet];
            const roiInScope = sort !== 'ROI' || roiWallets.includes(trader.proxyWallet);
            const name = trader.userName.trim().replace(/^@+\s*/, '') || trader.proxyWallet;
            const avatar = trader.profileImage?.startsWith(
              'https://polymarket-upload.s3.us-east-2.amazonaws.com/',
            )
              ? trader.profileImage
              : undefined;
            return (
              <li key={trader.proxyWallet}>
                <article
                  className="global-card global-card-ranking"
                  data-testid="global-card"
                  data-wallet={trader.proxyWallet}
                >
                  <FavoriteStar proxyWallet={trader.proxyWallet} traderName={name} />
                  <a
                    className="global-card-link"
                    href={`#/polymarket/tipster/${trader.proxyWallet}`}
                    aria-label={`${name}, rank ${sort === 'ROI' && roi.data?.[trader.proxyWallet] != null ? firstIndex + index + 1 : (trader.rank ?? '—')}, P and L ${trader.pnl === null ? 'Sem base' : formatExactDecimal(trader.pnl)}, ${sport ? 'investido' : 'volume'} ${trader.vol === null ? 'Sem base' : formatExactDecimal(trader.vol)}`}
                  >
                    <header className="global-card-head">
                      <span className="global-avatar" aria-hidden="true">
                        {avatar && (
                          <img
                            key={avatar}
                            src={avatar}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={(event) => {
                              event.currentTarget.hidden = true;
                            }}
                          />
                        )}
                      </span>
                      <span className="global-card-identity">
                        <span className="global-card-title">
                          {(sort === 'ROI'
                            ? roi.data?.[trader.proxyWallet] != null
                            : trader.rank !== null) && (
                            <span className="global-card-rank">
                              #{sort === 'ROI' ? firstIndex + index + 1 : trader.rank}
                            </span>
                          )}
                          <span className="global-card-name">{name}</span>
                        </span>
                        <span className="global-card-scope" title={trader.proxyWallet}>
                          {trader.proxyWallet.slice(0, 6)}…{trader.proxyWallet.slice(-4)}
                        </span>
                      </span>
                    </header>
                    <dl className="global-metrics" aria-label={periodLabels[period]}>
                      <div>
                        <dt>Lucro</dt>
                        <dd
                          title={trader.pnl === null ? 'Sem base' : formatExactDecimal(trader.pnl)}
                          className={
                            trader.pnl?.startsWith('-')
                              ? 'pm-loss'
                              : Number(trader.pnl) > 0
                                ? 'pm-gain'
                                : ''
                          }
                        >
                          {trader.pnl === null ? 'Sem base' : compactUsd(trader.pnl)}
                        </dd>
                      </div>
                      <div>
                        <dt>ROI real</dt>
                        <dd
                          className={traderRoi == null ? 'global-card-no-metric' : undefined}
                          title={
                            traderRoi != null
                              ? 'Lucro realizado dividido pelo custo das compras das posições encerradas'
                              : !roiInScope
                                ? 'Fora da amostra usada para ordenar por ROI'
                                : traderRoi === null
                                  ? 'Histórico incompleto ou custo indisponível'
                                  : 'ROI ainda indisponível'
                          }
                        >
                          {traderRoi != null
                            ? probability.format(traderRoi)
                            : !roiInScope
                              ? 'Fora da amostra'
                              : roiStatus === 'incomplete'
                                ? 'Histórico incompleto'
                                : roiStatus === 'error'
                                  ? 'Falha na consulta'
                                  : roiStatus === undefined && roiFetching
                                    ? 'Calculando…'
                                    : 'Sem base'}
                        </dd>
                      </div>
                      <div>
                        <dt>{sport ? 'Investido' : 'Volume'}</dt>
                        <dd
                          title={trader.vol === null ? 'Sem base' : formatExactDecimal(trader.vol)}
                        >
                          {trader.vol === null ? 'Sem base' : compactUsd(trader.vol)}
                        </dd>
                      </div>
                    </dl>
                  </a>
                </article>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="global-pagination" aria-label="Paginação do ranking global">
        <button
          type="button"
          className="global-page-button"
          onClick={() => setPage((current) => Math.max(1, current - 1))}
          disabled={currentPage <= 1}
          aria-label="Página anterior"
        >
          Anterior
        </button>
        <span aria-live="polite">
          Página {currentPage} de {pageCount}
        </span>
        <button
          type="button"
          className="global-page-button"
          onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
          disabled={currentPage >= pageCount}
          aria-label="Próxima página"
        >
          Próxima
        </button>
      </div>

      {view ? (
        <p className="panel-footnote">
          Cada métrica derivada mostra a contagem de amostras ao lado; valor desconhecido aparece
          como “Sem base” e métrica que depende de série completa aparece como “bloqueado”.
        </p>
      ) : null}
      {query.data?.series.available ? (
        <p className="panel-footnote">
          {query.data.completeness.label}: {query.data.completeness.detail} ·{' '}
          {query.data.series.ingested} traders coletados · backfill desde{' '}
          {query.data.series.backfillFrom}
        </p>
      ) : null}
      {query.data?.series.available ? (
        <p className="panel-footnote" data-testid="polymarket-ranking-sample">
          {rankingSampleLabel(query.data.sample.n)} · mínimo {query.data.sample.minSample}
          {query.data.sample.lowSample ? ' · Amostra baixa' : ''}
        </p>
      ) : null}
      {query.data?.aggregate.blocked ? (
        <p className="panel-footnote" role="status" data-testid="polymarket-aggregate-blocked">
          Métrica bloqueada: {query.data.aggregate.reason}
        </p>
      ) : null}
    </section>
  );
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const decimalOdds = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const probability = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const positionDate = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

function latestPositions(pages: readonly PolymarketProfile[] = []) {
  const positions = new Map<string, PolymarketProfile['positions'][number]>();
  for (const page of pages) {
    for (const position of page.positions) {
      const saved = positions.get(position.tokenId);
      if (!saved || (position.activityAt ?? -1) > (saved.activityAt ?? -1)) {
        positions.set(position.tokenId, position);
      }
    }
  }
  return [...positions.values()];
}

function tipsterPositions(wallet: string, status: 'OPEN' | 'CLOSED') {
  return infiniteQueryOptions({
    queryKey: ['polymarket', 'positions', wallet, status],
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ status });
      if (pageParam) params.set('cursor', pageParam);
      return request(
        `/api/v1/polymarket/traders/${wallet}/positions?${params}`,
        polymarketProfileSchema,

        { signal },
      );
    },
    getNextPageParam: (last, _pages, _param, params) =>
      last.nextCursor && !params.includes(last.nextCursor) ? last.nextCursor : undefined,
    staleTime: 30_000,
  });
}

function stakeByExposure(date: number, basis: number, history: { date: number; basis: number }[]) {
  const prior = history.filter((entry) => entry.date < date).slice(-30);
  if (prior.length < 10) return null;
  const mean = prior.reduce((sum, entry) => sum + entry.basis, 0) / prior.length;
  return polymarketExposureStake(basis / mean);
}

const exposureLabels = { 0.5: 'Baixa', 1: 'Média', 1.5: 'Alta' } as const;

export function PolymarketTipsterPage({ wallet }: { wallet: string }) {
  const [status, setStatus] = useSavedFilter<'OPEN' | 'CLOSED'>('pm-tipster.tab', 'OPEN');
  const [showSimulation, setShowSimulation] = useState(false);
  const open = useInfiniteQuery({
    ...tipsterPositions(wallet, 'OPEN'),
    enabled: status === 'OPEN',
  });
  const closed = useInfiniteQuery({
    ...tipsterPositions(wallet, 'CLOSED'),
    enabled: status === 'CLOSED' || Boolean(open.data?.pages.some((page) => page.positions.length)),
  });
  const query = status === 'OPEN' ? open : closed;
  const resolved = latestPositions(
    open.data?.pages.map((page) => ({ ...page, positions: page.resolvedPositions ?? [] })),
  );
  const closedRows = latestPositions(closed.data?.pages);
  const closedTokens = new Set(closedRows.map((row) => row.tokenId));
  const pendingSettlement = new Set(
    resolved.filter((row) => !closedTokens.has(row.tokenId)).map((row) => row.tokenId),
  );
  const rows = (
    status === 'OPEN'
      ? latestPositions(open.data?.pages)
      : [...closedRows, ...resolved.filter((row) => pendingSettlement.has(row.tokenId))]
  ).sort(
    (a, b) => (b.activityAt ?? -1) - (a.activityAt ?? -1) || a.tokenId.localeCompare(b.tokenId),
  );
  const history = latestPositions(closed.data?.pages)
    .flatMap((row) =>
      row.activityAt !== null && row.entryCost !== null && row.entryCost > 0 && row.pnl !== null
        ? [{ date: row.activityAt, basis: row.entryCost, tokenId: row.tokenId }]
        : [],
    )
    .sort((a, b) => a.date - b.date);
  const suggestedStakes = new Map(
    rows.map((row) => [
      row.tokenId,
      row.activityAt !== null && row.entryCost !== null && row.entryCost > 0
        ? stakeByExposure(
            row.activityAt,
            row.entryCost,
            history.filter((item) => item.tokenId !== row.tokenId),
          )
        : null,
    ]),
  );
  const name =
    query.data?.pages
      .find((page) => page.name)
      ?.name.trim()
      .replace(/^@+\s*/, '') || wallet;
  const summaryRows = status === 'OPEN' ? rows : closedRows;
  const invested = summaryRows.every((row) => row.entryCost !== null)
    ? summaryRows.reduce((sum, row) => sum + (row.entryCost ?? 0), 0)
    : null;
  const sumPnl = summaryRows.every((row) => row.pnl !== null)
    ? summaryRows.reduce((sum, row) => sum + (row.pnl ?? 0), 0)
    : null;
  const value = (amount: number | null) => (amount === null ? '—' : money.format(amount));
  const formatRoi = (amount: number | null) => (amount === null ? '—' : probability.format(amount));
  const odds = (amount: number | null) =>
    amount !== null && amount > 0 ? decimalOdds.format(1 / amount) : '—';

  function exportPositions() {
    const cell = (item: string | number | null) => {
      const safe =
        typeof item === 'string' && /^[\s]*[=+@-]|^[\t\r\n]/.test(item)
          ? "'" + item
          : String(item ?? '');
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    const csv = [
      [
        'Data da atividade',
        'Mercado',
        'Seleção',
        'Odd de entrada',
        'Odd atual',
        'Custo da posição (USD)',
        'Resultado (USD)',
        'Unidade por exposição (U)',
      ],
      ...rows.map((item) => [
        item.activityAt === null ? null : new Date(item.activityAt * 1000).toISOString(),
        item.title,
        item.outcome,
        odds(item.entryPrice),
        odds(item.currentPrice),
        item.entryCost,
        pendingSettlement.has(item.tokenId) ? null : item.pnl,
        suggestedStakes.get(item.tokenId) ?? null,
      ]),
    ]
      .map((row) => row.map(cell).join(';'))
      .join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `polymarket-${wallet}-${status.toLowerCase()}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="tipster-detail-page" aria-labelledby="tipster-detail-title">
      <a className="tipster-back-link" href="#pm-global">
        ← Ranking global
      </a>
      <header className="tipster-detail-heading">
        <span className="tipster-profile-monogram" aria-hidden="true">
          {name === wallet ? '•' : name[0]?.toUpperCase()}
        </span>
        <div className="tipster-profile-identity">
          <h2 id="tipster-detail-title">{name}</h2>
          <p>{wallet}</p>
          <a href={`https://polymarket.com/profile/${wallet}`} target="_blank" rel="noreferrer">
            Ver na Polymarket ↗
          </a>
          <a href={`#pm-simulation?wallet=${wallet}`}>Simular este tipster</a>
        </div>
        <FavoriteStar proxyWallet={wallet} traderName={name} showLabel />
      </header>
      {rows.length > 0 && (
        <dl className="tipster-profile-summary" aria-label="Resumo das posições carregadas">
          <div>
            <dt>ROI {status === 'OPEN' ? 'estimado' : 'realizado'}</dt>
            <dd>
              {formatRoi(
                invested !== null && invested > 0 && sumPnl !== null ? sumPnl / invested : null,
              )}
            </dd>
          </div>
          <div>
            <dt>Resultado {status === 'OPEN' ? 'estimado' : 'realizado'}</dt>
            <dd className={sumPnl ? (sumPnl > 0 ? 'pm-gain' : 'pm-loss') : ''}>{value(sumPnl)}</dd>
          </div>
          <div>
            <dt>Total investido</dt>
            <dd>{value(invested)}</dd>
          </div>
        </dl>
      )}
      <div className="tipster-position-tabs" role="tablist" aria-label="Posições do tipster">
        {(['OPEN', 'CLOSED'] as const).map((option) => (
          <button
            key={option}
            id={`tipster-tab-${option}`}
            type="button"
            role="tab"
            aria-selected={status === option}
            aria-controls="tipster-position-panel"
            onClick={() => setStatus(option)}
          >
            {option === 'OPEN' ? 'Posições abertas' : 'Histórico'}
          </button>
        ))}
      </div>
      <div id="tipster-position-panel" role="tabpanel" aria-labelledby={`tipster-tab-${status}`}>
        {query.isPending ? <LoadingStatus>Carregando posições…</LoadingStatus> : null}
        {query.isError ? (
          <p role="alert">
            Não foi possível carregar as posições.{' '}
            <button type="button" onClick={() => void query.refetch()}>
              Tentar novamente
            </button>
          </p>
        ) : null}
        {query.isSuccess && !rows.length ? (
          <p>Nenhuma posição {status === 'OPEN' ? 'aberta' : 'encerrada'} encontrada.</p>
        ) : null}
        {rows.length ? (
          <>
            <div className="form-actions tipster-profile-tools">
              <span>
                {rows.length} {rows.length === 1 ? 'posição carregada' : 'posições carregadas'} ·
                Uma por seleção
              </span>
              {status === 'CLOSED' ? (
                <button
                  type="button"
                  aria-expanded={showSimulation}
                  onClick={() => setShowSimulation((value) => !value)}
                >
                  {showSimulation ? 'Fechar análise' : 'Analisar em unidades'}
                </button>
              ) : null}
              <button type="button" onClick={exportPositions}>
                Exportar CSV ({rows.length})
              </button>
            </div>
            {status === 'CLOSED' && showSimulation ? <TraderSimulation rows={closedRows} /> : null}
            <div className="pm-position-table pm-profile-positions">
              <table className="product-table">
                <thead>
                  <tr>
                    <th>Atividade</th>
                    <th>Mercado</th>
                    <th>Seleção</th>
                    <th>Odd de entrada</th>
                    {status === 'OPEN' ? (
                      <>
                        <th>Odd atual</th>
                      </>
                    ) : null}
                    <th>Confiança / Unidade</th>
                    <th>Investido</th>
                    <th>ROI</th>
                    <th>{status === 'OPEN' ? 'Resultado estimado' : 'Resultado realizado'}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const awaitingSettlement = pendingSettlement.has(row.tokenId);
                    const pnl = awaitingSettlement ? null : row.pnl;
                    const stake = suggestedStakes.get(row.tokenId);
                    return (
                      <tr key={row.tokenId}>
                        <td data-label="Atividade">
                          {row.activityAt === null
                            ? '—'
                            : positionDate.format(row.activityAt * 1000)}
                        </td>
                        <td data-label="Mercado">
                          {row.eventSlug ? (
                            <a
                              href={`https://polymarket.com/event/${encodeURIComponent(row.eventSlug)}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {row.title}
                            </a>
                          ) : (
                            row.title
                          )}
                          {awaitingSettlement && (
                            <small className="tipster-position-state">
                              Mercado resolvido · aguardando liquidação
                            </small>
                          )}
                        </td>
                        <td data-label="Seleção">{row.outcome}</td>
                        <td data-label="Odd de entrada">{odds(row.entryPrice)}</td>
                        {status === 'OPEN' ? (
                          <>
                            <td data-label="Odd atual">{odds(row.currentPrice)}</td>
                          </>
                        ) : null}
                        <td data-label="Confiança / Unidade">
                          {stake == null ? (
                            status === 'OPEN' && closed.isPending ? (
                              'Calculando…'
                            ) : (
                              'Sem base'
                            )
                          ) : (
                            <>
                              <strong>{units.format(stake)} U</strong> · {exposureLabels[stake]}
                            </>
                          )}
                        </td>
                        <td data-label="Investido">{value(row.entryCost)}</td>
                        <td data-label="ROI">
                          {formatRoi(
                            row.entryCost !== null && row.entryCost > 0 && pnl !== null
                              ? pnl / row.entryCost
                              : null,
                          )}
                        </td>
                        <td
                          data-label="Resultado"
                          className={
                            pnl === null || pnl === 0 ? '' : pnl > 0 ? 'pm-gain' : 'pm-loss'
                          }
                        >
                          {value(pnl)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="panel-footnote">
              A confiança é estimada pelo tamanho da posição em relação a até 30 posições encerradas
              anteriores. São necessárias pelo menos 10 para calcular a unidade.
            </p>
          </>
        ) : null}
        {query.hasNextPage ? (
          <button
            type="button"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}
          </button>
        ) : null}
      </div>
    </section>
  );
}
const monthOfPosition = new Intl.DateTimeFormat('pt-BR', {
  month: 'short',
  year: 'numeric',
  timeZone: 'America/Sao_Paulo',
});
const units = new Intl.NumberFormat('pt-BR', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

export function TipsterHistoricalSimulation({ wallet }: { wallet: string }) {
  const { data, fetchNextPage, hasNextPage, isFetching, isError, isPending, refetch } =
    useInfiniteQuery(tipsterPositions(wallet, 'CLOSED'));
  const loadedPages = data?.pages.length ?? 0;
  const autoLoading = loadedPages > 0 && loadedPages < 4 && hasNextPage && !isError;

  useEffect(() => {
    if (autoLoading && !isFetching) void fetchNextPage();
  }, [autoLoading, fetchNextPage, isFetching]);
  const positions = latestPositions(data?.pages);
  return (
    <>
      {isPending && <LoadingStatus>Carregando posições encerradas…</LoadingStatus>}
      {isError && <p role="alert">Não foi possível carregar o histórico completo.</p>}
      {data?.pages[0]?.snapshot && (
        <p className="muted">
          Histórico coletado em{' '}
          {new Date(data.pages[0].snapshot.refreshedAt).toLocaleString('pt-BR')}
          {' · '}
          {data.pages[0].snapshot.complete ? 'Coleta completa' : 'Coleta parcial'}
        </p>
      )}
      {data && <TraderSimulation rows={positions} />}
      {hasNextPage && (
        <>
          <p className="muted" role="status">
            {autoLoading
              ? 'Resultado parcial. Carregando mais posições automaticamente…'
              : 'Resultado parcial. Ainda há posições para carregar.'}
          </p>
          <Button disabled={isFetching || autoLoading} onClick={() => void fetchNextPage()}>
            {isFetching ? 'Carregando…' : 'Carregar mais posições'}
          </Button>
        </>
      )}
      {isError && !data && <Button onClick={() => void refetch()}>Tentar novamente</Button>}
    </>
  );
}

const simulationPeriods = [
  { days: 7, label: '7 dias' },
  { days: 14, label: '14 dias' },
  { days: 30, label: '30 dias' },
  { days: 60, label: '60 dias' },
  { days: 0, label: 'Todo o período' },
] as const;

function TraderSimulation({ rows }: { rows: PolymarketProfile['positions'] }) {
  const [period, setPeriod] = useSavedFilter<(typeof simulationPeriods)[number]['days']>(
    'pm-simulation.period',
    0,
  );
  const [now] = useState(() => Date.now() / 1000);
  const cutoff = period ? now - period * 86400 : -Infinity;
  const [mode, setMode] = useSavedFilter<'weighted' | 'flat'>('pm-simulation.model', 'weighted');
  const eligible = rows
    .flatMap((row) =>
      row.activityAt === null || row.entryCost === null || row.entryCost <= 0 || row.pnl === null
        ? []
        : [{ date: row.activityAt, basis: row.entryCost, roi: row.pnl / row.entryCost }],
    )
    .sort((a, b) => a.date - b.date);
  const historical: typeof eligible = [];
  const comparable = eligible.flatMap((item) => {
    const stake = stakeByExposure(item.date, item.basis, historical);
    historical.push(item);
    return stake === null ? [] : [{ ...item, stake }];
  });
  const periodRows = eligible.filter((item) => item.date >= cutoff && item.date <= now);
  const periodComparisons = comparable.filter((item) => item.date >= cutoff && item.date <= now);
  const weighted = mode === 'weighted';
  const groups = [
    { key: 1.5, label: 'Alta', color: '#88bf5c' },
    { key: 1, label: 'Média', color: '#e4af62' },
    { key: 0.5, label: 'Baixa', color: '#e17d89' },
  ] as const;
  const sample = weighted ? periodComparisons : periodRows.map((item) => ({ ...item, stake: 1 }));
  const positions = sample.map((item) => {
    const invested = weighted ? item.stake : 1;
    return { ...item, invested, profit: item.roi * invested };
  });
  const summarize = (items: typeof positions) => {
    const profit = items.reduce((sum, item) => sum + item.profit, 0);
    const invested = items.reduce((sum, item) => sum + item.invested, 0);
    return { profit, invested, roi: invested ? profit / invested : null };
  };
  const total = summarize(positions);
  const modelComparison = ([false, true] as const).map((byExposure) => {
    let balance = 0;
    let peak = 0;
    let drawdown = 0;
    const items = periodComparisons.map((item) => {
      const invested = byExposure ? item.stake : 1;
      const profit = item.roi * invested;
      balance += profit;
      peak = Math.max(peak, balance);
      drawdown = Math.max(drawdown, peak - balance);
      return { ...item, invested, profit };
    });
    return {
      label: byExposure ? 'Por exposição' : 'Stake fixa',
      ...summarize(items),
      drawdown,
    };
  });
  const months = new Map<string, typeof positions>();
  for (const item of positions) {
    const month = monthOfPosition.format(item.date * 1000);
    const entries = months.get(month) ?? [];
    entries.push(item);
    months.set(month, entries);
  }
  const monthly = [...months].map(([month, items]) => ({
    month,
    ...summarize(items),
    ...Object.fromEntries(
      groups.map(({ key, label }) => [
        label,
        summarize(items.filter((item) => item.stake === key)).profit,
      ]),
    ),
  }));
  const best = monthly.reduce<(typeof monthly)[number] | undefined>(
    (current, item) => (!current || item.profit > current.profit ? item : current),
    undefined,
  );
  const signedUnits = (value: number) => `${value > 0 ? '+' : ''}${units.format(value)} U`;
  const tone = (value: number | null) => (value ? (value > 0 ? 'pm-gain' : 'pm-loss') : '');
  return (
    <section className="panel tipster-analysis" aria-label="Simulação histórica do perfil">
      <h3>Análise em unidades</h3>
      <p className="panel-footnote">
        Cada seleção entra uma vez, com o resultado consolidado da posição.
      </p>
      <div className="global-filter-group" role="group" aria-label="Período da simulação">
        {simulationPeriods.map(({ days, label }) => (
          <button
            key={days}
            type="button"
            className={`global-chip${period === days ? ' is-active' : ''}`}
            aria-pressed={period === days}
            onClick={() => setPeriod(days)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="global-filter-group" role="group" aria-label="Modelo de stake">
        <button
          type="button"
          className={`global-chip${weighted ? ' is-active' : ''}`}
          aria-pressed={weighted}
          onClick={() => setMode('weighted')}
        >
          Por exposição · 0,50 / 1 / 1,50 U
        </button>
        <button
          type="button"
          className={`global-chip${!weighted ? ' is-active' : ''}`}
          aria-pressed={!weighted}
          onClick={() => setMode('flat')}
        >
          Stake fixa · 1 U
        </button>
      </div>
      {positions.length > 0 ? (
        <>
          <dl className="tipster-profile-summary">
            <div>
              <dt>Lucro total</dt>
              <dd className={tone(total.profit)}>{signedUnits(total.profit)}</dd>
            </div>
            <div>
              <dt>ROI</dt>
              <dd className={tone(total.roi)}>
                {total.roi === null ? '—' : probability.format(total.roi)}
              </dd>
            </div>
            <div>
              <dt>Melhor mês</dt>
              <dd>{best?.month}</dd>
            </div>
            <div>
              <dt>Posições analisadas</dt>
              <dd>
                {positions.length} de {periodRows.length}
              </dd>
            </div>
          </dl>
          {weighted && (
            <>
              <h4>Por nível de exposição</h4>
              <dl className="tipster-profile-summary">
                {groups.map(({ key, label, color }) => {
                  const items = positions.filter((item) => item.stake === key);
                  const group = summarize(items);
                  return (
                    <div key={key} style={{ borderTopColor: color }}>
                      <dt>
                        {label} · {units.format(weighted ? key : 1)} U
                      </dt>
                      <dd className={tone(group.profit)}>
                        {items.length ? signedUnits(group.profit) : '—'}
                      </dd>
                      <dt>
                        {items.length} posições · ROI{' '}
                        {group.roi === null ? '—' : probability.format(group.roi)}
                      </dt>
                    </div>
                  );
                })}
              </dl>
            </>
          )}
          <h4>Lucro em unidades por mês</h4>
          <div className="tipster-analysis-chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthly}>
                <CartesianGrid vertical={false} stroke="var(--border-strong)" />
                <XAxis dataKey="month" tick={{ fill: 'var(--text-secondary)' }} />
                <YAxis tick={{ fill: 'var(--text-secondary)' }} />
                <Tooltip
                  contentStyle={{
                    background: 'var(--surface-2)',
                    borderColor: 'var(--border-strong)',
                  }}
                />
                {weighted && <Legend />}
                {weighted ? (
                  groups.map(({ label, color }) => <Bar key={label} dataKey={label} fill={color} />)
                ) : (
                  <Bar name="Lucro" dataKey="profit" fill="#88bf5c" />
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <h4>ROI por mês</h4>
          <div className="tipster-analysis-chart">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthly}>
                <CartesianGrid vertical={false} stroke="var(--border-strong)" />
                <XAxis dataKey="month" tick={{ fill: 'var(--text-secondary)' }} />
                <YAxis
                  tickFormatter={(value: number) => probability.format(value)}
                  tick={{ fill: 'var(--text-secondary)' }}
                />
                <Tooltip
                  formatter={(value) =>
                    typeof value === 'number' ? probability.format(value) : '—'
                  }
                  contentStyle={{
                    background: 'var(--surface-2)',
                    borderColor: 'var(--border-strong)',
                  }}
                />
                <Line name="ROI" dataKey="roi" stroke="#88bf5c" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      ) : weighted && periodRows.length > 0 ? (
        <p role="status">
          O modelo por exposição precisa de 10 posições anteriores comparáveis. Carregue mais
          posições se houver histórico disponível, ou selecione stake fixa para analisar este
          período com os dados atuais.
        </p>
      ) : (
        <p>Nenhuma posição encerrada com custo e resultado disponíveis neste período.</p>
      )}
      {periodComparisons.length > 0 && (
        <div className="table-scroll">
          <table className="product-table">
            <caption>Comparação dos modelos · {periodComparisons.length} posições em comum</caption>
            <thead>
              <tr>
                <th scope="col">Modelo</th>
                <th scope="col">Lucro</th>
                <th scope="col">ROI</th>
                <th scope="col">Pior queda</th>
              </tr>
            </thead>
            <tbody>
              {modelComparison.map((item) => (
                <tr key={item.label}>
                  <th scope="row">{item.label}</th>
                  <td>{signedUnits(item.profit)}</td>
                  <td>{item.roi === null ? '—' : probability.format(item.roi)}</td>
                  <td>{units.format(item.drawdown)} U</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details>
        <summary>Como a simulação é calculada</summary>
        <p>
          Usa as posições encerradas carregadas e o mês da última atividade. O retorno de cada
          posição é o lucro dividido pelo custo estimado das compras.
        </p>
        <p>
          A exposição é calculada pelo tamanho relativo da posição. Aplica 0,50 U abaixo de 75% da
          média de até 30 posições anteriores, 1,50 U acima de 125% e 1 U nos demais casos. A
          comparação usa a mesma amostra nos dois modos e exige pelo menos 10 posições anteriores.
        </p>
      </details>
    </section>
  );
}

function TipsterCard({ card }: { card: GlobalCardView }) {
  return (
    <article
      className={`global-card${card.coverage.truncated ? ' is-truncated' : ''}`}
      data-testid="global-card"
      data-wallet={card.key}
    >
      <FavoriteStar proxyWallet={card.key} traderName={card.name.text} />
      <a className="global-card-link" href={card.href} aria-label={card.ariaLabel}>
        <header className="global-card-head">
          <span className="global-avatar" aria-hidden="true">
            {card.avatar}
          </span>
          <span className="global-card-identity">
            <span
              className="global-card-name"
              title={card.name.truncated ? card.name.text : undefined}
            >
              {card.name.text}
            </span>
            <span className="global-card-scope">{card.scope}</span>
          </span>
          <span className="global-card-rank">{card.rankLabel}</span>
        </header>
        {card.coverage.truncated ? (
          <p className="global-truncated" role="status">
            <strong>{card.coverage.label}</strong>
            <span>{card.coverage.reason}</span>
          </p>
        ) : null}
        <p
          className="global-card-market-label"
          title={card.topMarket.truncated ? card.topMarket.text : undefined}
        >
          Onde mais aposta
        </p>
        <p
          className="global-card-market"
          title={card.topMarket.truncated ? card.topMarket.text : undefined}
        >
          {card.topMarket.text}
        </p>
        <dl className="global-metrics">
          <Metric term="P&L 30d" metric={card.pnl} emphasis />
          <Metric term="ROI" metric={card.roi} />
          <Metric term="Taxa de acerto" metric={card.hitRate} />
          <Metric term="Unidades/mês" metric={card.monthlyUnits} />
        </dl>
      </a>
    </article>
  );
}

function Metric({
  term,
  metric,
  emphasis = false,
}: {
  term: string;
  metric: GlobalMetricView;
  emphasis?: boolean;
}) {
  const toneClass = metric.tone === 'pos' ? ' is-pos' : metric.tone === 'neg' ? ' is-neg' : '';
  const stateClass = metric.blocked ? ' is-blocked' : metric.unknown ? ' is-unknown' : '';
  return (
    <div className={`global-metric${emphasis ? ' is-emphasis' : ''}${stateClass}`}>
      <dt>{term}</dt>
      <dd>
        <span className={`global-metric-value${toneClass}`} data-global-metric={term}>
          {metric.value}
        </span>
        <span className="global-metric-n" data-global-n={term}>
          {metric.sample}
        </span>
      </dd>
    </div>
  );
}

function FavoriteStar({
  proxyWallet,
  traderName,
  showLabel = false,
}: {
  proxyWallet: string;
  traderName: string;
  showLabel?: boolean;
}) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const isFavorite =
    favorites.data?.favorites.some((favorite) => favorite.proxyWallet === proxyWallet) ?? false;
  const limit = favorites.data?.limit;
  const atLimit = limit != null && (favorites.data?.used ?? 0) >= limit;
  const add = useMutation({
    mutationFn: () =>
      request('/api/v1/polymarket/favorites', polymarketFavoriteCreatedSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proxyWallet }),
      }),
    onSuccess: () => {
      setError(null);
      void client.invalidateQueries({ queryKey: ['polymarket', 'favorites'] });
    },
    onError: (cause) =>
      setError(
        cause instanceof ApiFailure && cause.code === 'FAVORITES_LIMIT_REACHED'
          ? 'Limite de favoritos atingido.'
          : 'Não foi possível salvar este favorito.',
      ),
  });
  const remove = useMutation({
    mutationFn: () =>
      request(`/api/v1/polymarket/favorites/${proxyWallet}`, polymarketFavoriteRemovedSchema, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      setError(null);
      void client.invalidateQueries({ queryKey: ['polymarket', 'favorites'] });
    },
    onError: () => setError('Não foi possível remover este favorito.'),
  });
  const pending = favorites.isPending || add.isPending || remove.isPending;
  const blockedByLimit = !isFavorite && atLimit;
  const actionLabel = blockedByLimit
    ? `Limite de ${limit} favoritos atingido`
    : `${isFavorite ? 'Remover' : 'Adicionar'} ${traderName} ${isFavorite ? 'dos' : 'aos'} favoritos`;

  return (
    <div className="global-favorite-control">
      <button
        type="button"
        className={`global-favorite-star${isFavorite ? ' is-favorite' : ''}${showLabel ? ' tipster-favorite-button' : ''}`}
        aria-label={actionLabel}
        aria-pressed={isFavorite}
        title={
          blockedByLimit
            ? actionLabel
            : isFavorite
              ? 'Remover dos favoritos'
              : 'Adicionar aos favoritos'
        }
        disabled={pending || blockedByLimit}
        onClick={() => {
          setError(null);
          if (isFavorite) remove.mutate();
          else add.mutate();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 2.8 2.85 5.78 6.38.93-4.62 4.5 1.09 6.36L12 17.37l-5.7 3 1.09-6.36-4.62-4.5 6.38-.93L12 2.8Z" />
        </svg>
        {showLabel && <span>{isFavorite ? 'Favoritado' : 'Adicionar aos favoritos'}</span>}
      </button>
      {error ? (
        <span className="global-favorite-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
