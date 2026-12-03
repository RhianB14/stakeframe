import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  POLYMARKET_FAVORITES_LIMIT,
  POLYMARKET_GLOBAL_FILTER_LABELS,
  POLYMARKET_GLOBAL_FILTERS,
  POLYMARKET_GLOBAL_SORT_LABELS,
  POLYMARKET_GLOBAL_SORTS,
  polymarketFavoriteCreatedSchema,
  polymarketFavoriteRemovedSchema,
  polymarketFavoritesResponseSchema,
  polymarketRankingSchema,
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

const rankingRanges = {
  minPnl: 'Lucro mínimo',
  maxPnl: 'Lucro máximo',
  minVolume: 'Volume mínimo',
  maxVolume: 'Volume máximo',
  minRoi: 'ROI mínimo',
  maxRoi: 'ROI máximo',
} as const;
type RankingRange = keyof typeof rankingRanges;
const rangeKeys = Object.keys(rankingRanges) as RankingRange[];
const emptyRanges = {
  minPnl: '',
  maxPnl: '',
  minVolume: '',
  maxVolume: '',
  minRoi: '',
  maxRoi: '',
};

function inRange(value: string, min: string, max: string) {
  const amount = Number(value);
  return (!min || amount >= Number(min)) && (!max || amount <= Number(max));
}

async function realizedRoi(wallet: string, signal: AbortSignal): Promise<number | null> {
  const cursors = new Set<string>();
  const positions = new Map<string, PolymarketProfile['positions'][number]>();
  let cursor: string | undefined;
  for (let page = 0; page < 4; page += 1) {
    const params = new URLSearchParams({ status: 'CLOSED' });
    if (cursor) params.set('cursor', cursor);
    const { positions: batch, nextCursor } = await request(
      `/api/v1/polymarket/traders/${wallet}/positions?${params}`,
      polymarketProfileSchema,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
    );
    for (const row of batch) positions.set(row.tokenId, row);
    if (!nextCursor) {
      let pnl = 0;
      let cost = 0;
      for (const row of positions.values()) {
        if (row.pnl === null || row.entryCost === null || row.entryCost <= 0) return null;
        pnl += row.pnl;
        cost += row.entryCost;
      }
      return cost > 0 && Number.isFinite(pnl / cost) ? pnl / cost : null;
    }
    if (cursors.has(nextCursor)) return null;
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return null;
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
export function PolymarketGlobalPage() {
  const [filter, setFilter] = useState<PolymarketGlobalFilter>('ALL');
  const [period, setPeriod] = useState<LeaderboardTimePeriod>('MONTH');
  const [sort, setSort] = useState<PolymarketGlobalSort>('PNL');
  const [pageSize, setPageSize] = useState(12);
  const [page, setPage] = useState(1);
  const [ranges, setRanges] = useState(emptyRanges);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const isDemo =
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('previewPolymarket') === 'true';
  const view = isDemo ? globalView(localPolymarketGlobal, { category: filter, sort }) : null;
  const category = filter === 'ALL' ? 'OVERALL' : filter;
  const orderBy = sort === 'VOLUME' ? 'VOL' : 'PNL';
  const query = useQuery({
    queryKey: ['polymarket', 'ranking', category, orderBy, period],
    queryFn: () => {
      const params = new URLSearchParams({ category, timePeriod: period, orderBy, limit: '100' });
      return request(`/api/v1/polymarket/ranking?${params}`, polymarketRankingSchema);
    },
    staleTime: 60_000,
    enabled: !isDemo,
  });
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () =>
      request(
        '/api/v1/polymarket/favorites',
        polymarketFavoritesResponseSchema,
        {},
        { decorative: true },
      ),
    enabled: !isDemo && favoritesOnly,
  });
  const wallets = new Set(favorites.data?.favorites.map((item) => item.proxyWallet.toLowerCase()));
  const visibleRangeKeys = rangeKeys.filter((key) => sort === 'ROI' || !key.endsWith('Roi'));
  const filtersActive = favoritesOnly || visibleRangeKeys.some((key) => ranges[key] !== '');
  const candidateRows = (query.data?.rows ?? []).filter(
    (trader) =>
      (!favoritesOnly || wallets.has(trader.proxyWallet.toLowerCase())) &&
      inRange(trader.pnl, ranges.minPnl, ranges.maxPnl) &&
      inRange(trader.vol, ranges.minVolume, ranges.maxVolume),
  );
  const roiWallets = (query.data?.rows ?? []).slice(0, 24).map((row) => row.proxyWallet);
  const roi = useQuery({
    queryKey: ['polymarket', 'realized-roi', roiWallets],
    enabled: !isDemo && sort === 'ROI' && roiWallets.length > 0,
    staleTime: 300_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const results: Record<string, number | null> = {};
      for (let index = 0; index < roiWallets.length && !signal.aborted; index += 2) {
        await Promise.all(
          roiWallets.slice(index, index + 2).map(async (wallet) => {
            results[wallet] = await realizedRoi(wallet, signal).catch(() => null);
          }),
        );
      }
      return results;
    },
  });
  const rows =
    sort === 'ROI'
      ? candidateRows
          .filter((row) => {
            const value = roi.data?.[row.proxyWallet];
            return value != null && inRange(String(value * 100), ranges.minRoi, ranges.maxRoi);
          })
          .sort((a, b) => (roi.data?.[b.proxyWallet] ?? 0) - (roi.data?.[a.proxyWallet] ?? 0))
      : candidateRows;
  const rowCount = view?.cards.length ?? rows.length;
  const pageCount = Math.max(1, Math.ceil(rowCount / pageSize));
  const currentPage = Math.min(page, pageCount);
  const firstIndex = (currentPage - 1) * pageSize;
  const demoCards = view?.cards.slice(firstIndex, firstIndex + pageSize) ?? [];
  const liveCards = rows.slice(firstIndex, firstIndex + pageSize);
  const sortOptions = view
    ? POLYMARKET_GLOBAL_SORTS.map((value) => ({
        value,
        label: POLYMARKET_GLOBAL_SORT_LABELS[value],
      }))
    : rankingSorts;
  const firstVisible = rowCount === 0 ? 0 : firstIndex + 1;
  const lastVisible = Math.min(firstIndex + pageSize, rowCount);

  const changeFilter = (next: PolymarketGlobalFilter) => {
    setFilter(next);
    if (sort === 'ROI' && next !== 'ALL') setSort('PNL');
    setPage(1);
  };
  const changeSort = (next: PolymarketGlobalSort) => {
    setSort(next);
    if (!isDemo && next === 'ROI') {
      setPeriod('ALL');
      setFilter('ALL');
    }
    setPage(1);
  };

  return (
    <section className="panel" aria-labelledby="polymarket-global-title">
      <div className="section-heading">
        <div>
          <h2 id="polymarket-global-title">{view?.title ?? 'Ranking global · Polymarket'}</h2>
          <p>{view?.subtitle ?? 'Ranking oficial da Polymarket · valores em US$ da origem'}</p>
        </div>
        <span className="live-label" data-testid="global-count">
          {view
            ? `${view.shown} de ${view.total} tipsters`
            : query.data
              ? `${rows.length} de ${query.data.requested} traders`
              : 'RANKING'}
        </span>
      </div>

      <div className="global-filters global-ranking-filters">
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
                  if (sort === 'ROI' && option !== 'ALL') setSort('PNL');
                  setPage(1);
                }}
              >
                {periodLabels[option]}
              </button>
            ))}
          </div>
        ) : null}
        <div className="global-filter-group" role="group" aria-label="Ordenar por">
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
      </div>

      {!view ? (
        <div className="global-ranking-ranges">
          <div className="global-ranking-range-fields" role="group" aria-label="Valores em dólares">
            {visibleRangeKeys.map((key) => (
              <label key={key} className="global-page-size">
                <span>
                  {rankingRanges[key]} ({key.endsWith('Roi') ? '%' : 'US$'})
                </span>
                <input
                  type="number"
                  step="any"
                  {...(key.endsWith('Volume') ? { min: 0 } : {})}
                  value={ranges[key]}
                  placeholder="Sem limite"
                  onChange={(event) => {
                    setRanges((current) => ({ ...current, [key]: event.target.value }));
                    setPage(1);
                  }}
                />
              </label>
            ))}
          </div>
          <div className="global-filter-group">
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
            <button
              className="global-chip"
              type="button"
              disabled={!filtersActive && filter === 'ALL' && period === 'MONTH' && sort === 'PNL'}
              onClick={() => {
                setRanges(emptyRanges);
                setFavoritesOnly(false);
                setPeriod('MONTH');
                setFilter('ALL');
                setSort('PNL');
                setPage(1);
              }}
            >
              Limpar filtros
            </button>
          </div>
          {filtersActive ? (
            <p className="panel-footnote">
              Os filtros de valor e favoritos se aplicam aos traders retornados pelo ranking.
            </p>
          ) : null}
          {favoritesOnly && favorites.isPending ? <p role="status">Carregando favoritos…</p> : null}
          {favoritesOnly && favorites.isError ? (
            <p role="alert">
              Não foi possível carregar os favoritos.{' '}
              <button type="button" onClick={() => void favorites.refetch()}>
                Tentar novamente
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      {!view && sort === 'ROI' ? (
        <p className="panel-footnote" role="status">
          {roi.isFetching ? 'Calculando ROI das posições encerradas… ' : ''}
          ROI realizado sobre o custo das compras, em todo o período. Considera até 24 traders do
          ranking por lucro e exibe somente históricos completos dentro do limite de consulta.
        </p>
      ) : null}
      <div className="global-list-controls">
        <label className="global-page-size">
          <span>Tipsters por página</span>
          <select
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.target.value));
              setPage(1);
            }}
          >
            {[3, 6, 12, 24, 48].map((size) => (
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
      {!view && query.isPending ? <p role="status">Carregando leaderboard oficial…</p> : null}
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
      (!favoritesOnly || favorites.isSuccess) &&
      (sort !== 'ROI' || !roi.isFetching) ? (
        <div className="empty-state">
          <h3>
            {filtersActive
              ? 'Nenhum trader com esses filtros'
              : sort === 'ROI'
                ? 'Nenhum trader com ROI calculável'
                : 'Nenhum trader nesta série'}
          </h3>
          {!filtersActive && sort !== 'ROI' ? (
            <p>A coleta está disponível, mas não trouxe linhas para esta categoria.</p>
          ) : null}
        </div>
      ) : !view && query.data?.series.available ? (
        <ul className="global-grid" data-testid="global-grid">
          {liveCards.map((trader, index) => (
            <li key={trader.proxyWallet}>
              <article
                className="global-card global-card-ranking"
                data-testid="global-card"
                data-wallet={trader.proxyWallet}
              >
                <FavoriteStar
                  proxyWallet={trader.proxyWallet}
                  traderName={trader.userName || trader.proxyWallet}
                />
                <a
                  className="global-card-link"
                  href={`#/polymarket/tipster/${trader.proxyWallet}`}
                  aria-label={`${trader.userName || trader.proxyWallet}, rank ${sort === 'ROI' ? firstIndex + index + 1 : trader.rank}, P and L ${formatExactDecimal(trader.pnl)}, volume ${formatExactDecimal(trader.vol)}`}
                >
                  <header className="global-card-head">
                    <span className="global-avatar" aria-hidden="true">
                      {(trader.userName.trim()[0] || '?').toUpperCase()}
                    </span>
                    <span className="global-card-identity">
                      <span className="global-card-title">
                        <span className="global-card-rank">
                          #{sort === 'ROI' ? firstIndex + index + 1 : trader.rank}
                        </span>
                        <span className="global-card-name">
                          {trader.userName || trader.proxyWallet}
                        </span>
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
                        title={formatExactDecimal(trader.pnl)}
                        className={
                          trader.pnl.startsWith('-')
                            ? 'pm-loss'
                            : Number(trader.pnl) > 0
                              ? 'pm-gain'
                              : ''
                        }
                      >
                        {compactUsd(trader.pnl)}
                      </dd>
                    </div>
                    <div>
                      <dt>ROI</dt>
                      <dd
                        className="global-card-no-metric"
                        title={
                          roi.data?.[trader.proxyWallet] == null
                            ? 'ROI ainda indisponível'
                            : 'Lucro realizado dividido pelo custo das compras das posições encerradas'
                        }
                      >
                        {roi.data?.[trader.proxyWallet] == null
                          ? 'Sem base'
                          : probability.format(roi.data[trader.proxyWallet]!)}
                      </dd>
                    </div>
                    <div>
                      <dt>Volume</dt>
                      <dd title={formatExactDecimal(trader.vol)}>{compactUsd(trader.vol)}</dd>
                    </div>
                  </dl>
                </a>
              </article>
            </li>
          ))}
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
const probability = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const positionDate = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export function PolymarketTipsterPage({ wallet }: { wallet: string }) {
  const [status, setStatus] = useState<'OPEN' | 'CLOSED'>('OPEN');
  const [showSimulation, setShowSimulation] = useState(false);
  const query = useInfiniteQuery({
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
  const rows = [
    ...new Map(
      query.data?.pages.flatMap((page) => page.positions.map((row) => [row.tokenId, row] as const)),
    ).values(),
  ];
  const name = query.data?.pages.find((page) => page.name)?.name || wallet;
  const sumPnl = rows.every((row) => row.pnl !== null)
    ? rows.reduce((sum, row) => sum + (row.pnl ?? 0), 0)
    : null;
  const value = (amount: number | null) => (amount === null ? '—' : money.format(amount));
  const price = (amount: number | null) => (amount === null ? '—' : probability.format(amount));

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
        'Preço de entrada',
        'Cotação atual',
        'Custo da posição (USD)',
        'Resultado (USD)',
      ],
      ...rows.map((item) => [
        item.activityAt === null ? null : new Date(item.activityAt * 1000).toISOString(),
        item.title,
        item.outcome,
        item.entryPrice,
        item.currentPrice,
        item.entryCost,
        item.pnl,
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
        <div>
          <h2 id="tipster-detail-title">{name}</h2>
          <p>{wallet}</p>
          <a href={`https://polymarket.com/profile/${wallet}`} target="_blank" rel="noreferrer">
            Ver na Polymarket ↗
          </a>
        </div>
        <FavoriteStar proxyWallet={wallet} traderName={name} />
      </header>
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
        {query.isPending ? <p role="status">Carregando posições…</p> : null}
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
            <dl className="global-metrics">
              <div>
                <dt>Posições carregadas</dt>
                <dd>{rows.length}</dd>
              </div>
              <div>
                <dt>
                  {status === 'OPEN'
                    ? 'Resultado estimado das posições carregadas'
                    : 'Resultado realizado das posições carregadas'}
                </dt>
                <dd
                  className={
                    sumPnl === null || sumPnl === 0 ? '' : sumPnl > 0 ? 'pm-gain' : 'pm-loss'
                  }
                >
                  {value(sumPnl)}
                </dd>
              </div>
            </dl>
            <div className="form-actions">
              {status === 'CLOSED' ? (
                <button
                  type="button"
                  aria-expanded={showSimulation}
                  onClick={() => setShowSimulation((value) => !value)}
                >
                  Simular em unidades
                </button>
              ) : null}
              <button type="button" onClick={exportPositions}>
                Exportar CSV ({rows.length})
              </button>
            </div>
            {status === 'CLOSED' && showSimulation ? <TraderSimulation rows={rows} /> : null}
            <div className="pm-position-table pm-profile-positions">
              <table className="product-table">
                <thead>
                  <tr>
                    <th>Atividade</th>
                    <th>Mercado</th>
                    <th>Seleção</th>
                    <th>Entrada</th>
                    {status === 'OPEN' ? (
                      <>
                        <th>Cotação atual</th>
                        <th>Custo da posição</th>
                      </>
                    ) : null}
                    <th>{status === 'OPEN' ? 'Resultado estimado' : 'Resultado realizado'}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.tokenId}>
                      <td data-label="Atividade">
                        {row.activityAt === null ? '—' : positionDate.format(row.activityAt * 1000)}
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
                      </td>
                      <td data-label="Seleção">{row.outcome}</td>
                      <td data-label="Entrada">{price(row.entryPrice)}</td>
                      {status === 'OPEN' ? (
                        <>
                          <td data-label="Cotação atual">{price(row.currentPrice)}</td>
                          <td data-label="Custo da posição">{value(row.entryCost)}</td>
                        </>
                      ) : null}
                      <td
                        data-label="Resultado"
                        className={
                          row.pnl === null || row.pnl === 0
                            ? ''
                            : row.pnl > 0
                              ? 'pm-gain'
                              : 'pm-loss'
                        }
                      >
                        {value(row.pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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

function TraderSimulation({ rows }: { rows: PolymarketProfile['positions'] }) {
  const eligible = rows
    .flatMap((row) =>
      row.activityAt === null || row.entryCost === null || row.entryCost <= 0 || row.pnl === null
        ? []
        : [{ date: row.activityAt, basis: row.entryCost, roi: row.pnl / row.entryCost }],
    )
    .sort((a, b) => a.date - b.date);
  const historical: typeof eligible = [];
  const comparable = eligible.flatMap((item) => {
    const prior = historical.filter((entry) => entry.date < item.date).slice(-30);
    historical.push(item);
    if (prior.length < 10) return [];
    const mean = prior.reduce((sum, entry) => sum + entry.basis, 0) / prior.length;
    const relative = item.basis / mean;
    const stake = relative < 0.75 ? 0.5 : relative > 1.25 ? 1.5 : 1;
    return [{ ...item, stake }];
  });
  const monthly = new Map<string, { count: number; flat: number; weighted: number }>();
  for (const item of comparable) {
    const month = monthOfPosition.format(item.date * 1000);
    const summary = monthly.get(month) ?? { count: 0, flat: 0, weighted: 0 };
    summary.count += 1;
    summary.flat += item.roi;
    summary.weighted += item.roi * item.stake;
    monthly.set(month, summary);
  }
  const flat = comparable.reduce((sum, item) => sum + item.roi, 0);
  const risked = comparable.reduce((sum, item) => sum + item.stake, 0);
  const weighted = comparable.reduce((sum, item) => sum + item.roi * item.stake, 0);
  return (
    <section className="panel" aria-label="Simulação histórica do perfil">
      <h3>Simulação histórica em unidades</h3>
      <p>
        Considera as posições encerradas carregadas. O retorno usa o lucro realizado dividido pelo
        custo estimado das compras, calculado com quantidade acumulada e preço médio de entrada. Usa
        as condições históricas do trader, sem simular atraso ou custos adicionais de execução.
      </p>
      <p>
        Na comparação por exposição, a entrada vale 0,50 U abaixo de 75% da média, 1,50 U acima de
        125% e 1,00 U nos demais casos. A média usa até 30 posições anteriores da amostra, com
        mínimo de 10.
      </p>
      {comparable.length ? (
        <div className="pm-position-table">
          <table className="product-table">
            <thead>
              <tr>
                <th>Amostra comparável</th>
                <th>1,00 U fixa</th>
                <th>Por exposição</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>
                  {comparable.length} de {rows.length} posições
                </th>
                <td>
                  {units.format(flat)} U · ROI {probability.format(flat / comparable.length)}
                </td>
                <td>
                  {units.format(weighted)} U · ROI {probability.format(weighted / risked)}
                </td>
              </tr>
              {[...monthly].map(([month, data]) => (
                <tr key={month}>
                  <th>
                    {month} · {data.count}
                  </th>
                  <td>{units.format(data.flat)} U</td>
                  <td>{units.format(data.weighted)} U</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="panel-footnote">Mês da última atividade da posição.</p>
        </div>
      ) : (
        <p>Histórico insuficiente para comparar os dois métodos.</p>
      )}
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

function FavoriteStar({ proxyWallet, traderName }: { proxyWallet: string; traderName: string }) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const isFavorite =
    favorites.data?.favorites.some((favorite) => favorite.proxyWallet === proxyWallet) ?? false;
  const atLimit = (favorites.data?.used ?? 0) >= POLYMARKET_FAVORITES_LIMIT;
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
    ? `Limite de ${POLYMARKET_FAVORITES_LIMIT} favoritos atingido`
    : `${isFavorite ? 'Remover' : 'Adicionar'} ${traderName} ${isFavorite ? 'dos' : 'aos'} favoritos`;

  return (
    <div className="global-favorite-control">
      <button
        type="button"
        className={`global-favorite-star${isFavorite ? ' is-favorite' : ''}`}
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
      </button>
      {error ? (
        <span className="global-favorite-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
