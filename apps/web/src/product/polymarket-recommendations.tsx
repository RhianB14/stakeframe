import { ResponsiveTable } from './responsive-table.js';
import { copySettingsHref, refreshFavoriteViews } from './polymarket-favorite-actions.js';
import { rememberProfileOrigin } from './central-tipster-links.js';
import { Badge } from './central-ui.js';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  polymarketFavoriteCreatedSchema,
  polymarketFavoriteRemovedSchema,
  recommendationComparisonSchema,
  recommendationCopySchema,
  recommendationDays,
  recommendationLevel,
  recommendationListSchema,
  recommendationLookupResultSchema,
  recommendationMinimumPositions,
  recommendationOptionsSchema,
  type RecommendationFilters,
  type RecommendationItem,
  type RecommendationListQuery,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { Dialog } from '../components/ui/dialog.js';
import { LoadingStatus } from '../components/ui/loading-status.js';
import { request } from './api.js';
import { useSavedFilter } from './saved-filter.js';
import './polymarket-recommendations.css';

const url = '/api/v1/polymarket/recommendations';
const favoritesUrl = '/api/v1/polymarket/favorites';
const categories = [
  ['OVERALL', 'Todos'],
  ['SPORTS', 'Esportes'],
  ['ESPORTS', 'E-sports'],
] as const;
const views = [
  ['eligible', 'Recomendados'],
  ['all', 'Explorar perfis'],
  ['following', 'Acompanhados'],
] as const;
const sorts = [
  ['consistency', 'Consistência'],
  ['units', 'Saldo em unidades'],
  ['roi', 'ROI'],
  ['profit', 'Lucro'],
  ['drawdown', 'Menor queda'],
  ['concentration', 'Menor concentração'],
  ['positions', 'Posições encerradas'],
  ['activity', 'Atividade recente'],
] as const;
const coverageLabels = {
  complete: 'Histórico completo',
  partial: 'Histórico parcial',
  failed: 'Atualização falhou',
  pending: 'Aguardando coleta',
};
const levelLabels = {
  high: 'Alta',
  moderate: 'Moderada',
  low: 'Baixa',
  insufficient: 'Dados insuficientes',
};
const initial = {
  category: 'OVERALL',
  days: 30,
  sport: '',
  league: '',
  market: '',
  view: 'eligible',
  sort: 'consistency',
  minPositions: recommendationMinimumPositions,
  activeDays: 0,
  limit: 30,
} satisfies Omit<RecommendationListQuery, 'q' | 'page'>;
const units = new Intl.NumberFormat('pt-BR', {
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const decimal = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integer = new Intl.NumberFormat('pt-BR');
const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});
const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});
const chartDay = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});
const lineColors = ['#bdf52d', '#64bbff', '#ffbd66', '#d49dff'];
const unit = (value: number | undefined) =>
  value === undefined ? '—' : units.format(value) + ' U';
const ratio = (value: number | null | undefined) => (value == null ? '—' : percent.format(value));
const money = (value: number | null | undefined) => (value == null ? '—' : usd.format(value));
const odd = (value: number | null) => (value === null ? '—' : decimal.format(value));

function profileName(row: RecommendationItem) {
  const name = row.name.trim().replace(/^@+/, '');
  const address = /^0x[a-f0-9]{40}(?:-\d+)?$/i.test(name) ? name.slice(0, 42) : '';
  return name && !address
    ? name
    : (address || row.wallet).slice(0, 8) + '…' + (address || row.wallet).slice(-4);
}

function searchParams(filters: object) {
  return new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]));
}

function Choice({
  label,
  value,
  choices,
  change,
}: {
  label: string;
  value: string;
  choices: { value: string; label: string }[];
  change: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => change(event.target.value)}>
        <option value="">Todas</option>
        {value && !choices.some((option) => option.value === value) && (
          <option value={value}>{value}</option>
        )}
        {choices.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function historyQuality(row: RecommendationItem) {
  if (row.coverage === 'failed' || row.coverage === 'pending') return coverageLabels[row.coverage];
  if (row.freshness === 'stale') return 'Desatualizado há 24 h ou mais';
  if (row.freshness === 'previous') return 'Período anterior';
  if (row.freshness === 'unknown') return 'Data a verificar';
  if (row.coverage === 'partial') return coverageLabels.partial;
  if (!row.metrics) return 'Sem posições no recorte';
  if (row.metrics.positions < recommendationMinimumPositions) return 'Amostra pequena';
  return coverageLabels.complete;
}

function ProfileIdentity({ row }: { row: RecommendationItem }) {
  const quality = historyQuality(row);
  const current =
    row.coverage === 'complete' &&
    (!row.freshness || row.freshness === 'current') &&
    (row.metrics?.positions ?? 0) >= recommendationMinimumPositions;
  return (
    <div className="recommendation-identity">
      <a
        onClick={rememberProfileOrigin}
        href={'#/polymarket/tipster/' + row.wallet}
        title={row.wallet}
      >
        {profileName(row)}
      </a>
      {row.following && (
        <small>
          <a href={'#central/tipsters?wallet=' + row.wallet}>Meu desempenho →</a>
        </small>
      )}
      <small className={'recommendation-coverage is-' + (current ? 'complete' : 'limited')}>
        {quality}
      </small>
      {row.updatedAt && (
        <time dateTime={row.updatedAt}>Atualizado {dateTime.format(new Date(row.updatedAt))}</time>
      )}
      {row.coverage !== 'complete' && row.nextCheckAt && (
        <small>
          {Date.parse(row.nextCheckAt) <= Date.now()
            ? 'Na fila de coleta'
            : 'Nova leitura a partir de ' + dateTime.format(new Date(row.nextCheckAt))}
        </small>
      )}
      {row.coverage === 'partial' && row.freshness === 'current' && row.coveredFrom !== null && (
        <small>Posição mais antiga coletada {date.format(row.coveredFrom * 1000)}</small>
      )}
    </div>
  );
}

function CatalogCoverage({
  coverage,
}: {
  coverage: ReturnType<typeof recommendationListSchema.parse>['coverage'];
}) {
  const { candidates, complete, partial, pending, failed, lastUpdate, queue } = coverage;
  const statuses = [
    ['Completos', complete, 'complete'],
    ['Parciais', partial, 'partial'],
    ['Aguardando', pending, 'pending'],
    ['Com falha', failed, 'failed'],
  ] as const;
  const share = candidates ? percent.format(complete / candidates) : '—';
  return (
    <section className="recommendation-catalog" aria-label="Históricos do catálogo">
      <div className="catalog-title">
        <strong>{integer.format(candidates)} perfis no catálogo</strong>
        <span>{share} completos</span>
      </div>
      <div className="catalog-bar" aria-hidden="true">
        {statuses.map(([label, count, key]) => (
          <span key={label} className={'is-' + key} style={{ flexGrow: count }} />
        ))}
      </div>
      <dl>
        {statuses.map(([label, count, key]) => (
          <div key={label}>
            <dt>
              <i className={'is-' + key} />
              {label}
            </dt>
            <dd>{integer.format(count)}</dd>
          </div>
        ))}
      </dl>
      {queue && (
        <div className="catalog-queue">
          <strong>Fila de atualização · {dateTime.format(new Date(queue.asOf))}</strong>
          <dl>
            <div>
              <dt>Na fila</dt>
              <dd>{integer.format(queue.due)}</dd>
            </div>
            <div>
              <dt>Sem atualizar há 24 h ou mais</dt>
              <dd>{integer.format(queue.stale)}</dd>
            </div>
            <div>
              <dt>Atualizados na última hora</dt>
              <dd>{integer.format(queue.updatedHour)}</dd>
            </div>
            <div>
              <dt>Falhas na fila</dt>
              <dd>{integer.format(queue.retriesDue)}</dd>
            </div>
          </dl>
          {queue.oldestDueAt && (
            <p>
              O perfil mais atrasado aguarda desde {dateTime.format(new Date(queue.oldestDueAt))}.
            </p>
          )}
          {queue.nextRetryAt && (
            <p>
              Próxima tentativa agendada a partir de {dateTime.format(new Date(queue.nextRetryAt))}.
              O horário depende da fila e dos limites da Polymarket.
            </p>
          )}
        </div>
      )}
      <p>
        Todos os perfis, antes dos filtros de busca e de desempenho. A cobertura considera o período
        e o mercado selecionados.
        {lastUpdate &&
          ' Última atualização em ' + dateTime.format(new Date(lastUpdate)) + ' (Brasília).'}
      </p>
    </section>
  );
}

function CompareProfiles({
  selection,
  filters,
}: {
  selection: RecommendationItem[];
  filters: RecommendationFilters;
}) {
  const wallets = selection.map((row) => row.wallet).join(',');
  const query = useQuery({
    queryKey: ['polymarket', 'recommendation-compare', filters, wallets],
    queryFn: ({ signal }) =>
      request(
        url + '/compare?' + searchParams({ ...filters, wallets }),
        recommendationComparisonSchema,
        { signal },
      ),
  });
  if (query.isPending) return <LoadingStatus>Carregando comparação…</LoadingStatus>;
  if (query.isError)
    return (
      <div className="notice warning" role="alert">
        <span>Não foi possível carregar a comparação.</span>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          Tentar novamente
        </Button>
      </div>
    );
  const rows = query.data.items;
  const curves = rows.map((row) => row.metrics?.curve ?? []);
  const dates = [...new Set(curves.flatMap((curve) => curve.map(({ at }) => at)))].sort(
    (a, b) => a - b,
  );
  const points = dates.map((at) => ({
    at,
    ...Object.fromEntries(
      curves.map((curve, i) => [
        rows[i]!.wallet,
        curve.findLast((point) => point.at <= at)?.units ?? null,
      ]),
    ),
  }));
  return (
    <div className="recommendation-comparison">
      <h3>Histórico dos tipsters</h3>
      {points.length > 1 && (
        <div className="recommendation-chart" aria-label="Evolução do resultado em unidades">
          <ResponsiveContainer width="100%" height={230}>
            <LineChart data={points} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
              <CartesianGrid vertical={false} stroke="#373a3f" />
              <XAxis
                dataKey="at"
                tickFormatter={(value: number) => chartDay.format(value * 1000)}
              />
              <YAxis tickFormatter={(value: number) => unit(value)} width={70} />
              <Tooltip
                labelFormatter={(value) =>
                  typeof value === 'number' ? chartDay.format(value * 1000) : ''
                }
                formatter={(value) => (typeof value === 'number' ? unit(value) : '—')}
                contentStyle={{ background: '#15171b', borderColor: '#393d45', color: '#f5f5f5' }}
              />
              <Legend />
              {rows.map((row, index) => (
                <Line
                  key={row.wallet}
                  dataKey={row.wallet}
                  name={profileName(row)}
                  stroke={lineColors[index % lineColors.length]!}
                  strokeWidth={2}
                  dot={false}
                  type="linear"
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="recommendation-comparison-grid">
        {rows.map((row) => (
          <article className="recommendation-detail" key={row.wallet}>
            <ProfileIdentity row={row} />
            <dl>
              <div>
                <dt>Posições encerradas</dt>
                <dd>{row.metrics?.positions ?? '—'}</dd>
              </div>
              <div>
                <dt>ROI realizado</dt>
                <dd>{ratio(row.metrics?.roi)}</dd>
              </div>
              <div>
                <dt>Resultado em unidades</dt>
                <dd>{unit(row.metrics?.units)}</dd>
              </div>
              <div>
                <dt>Lucro realizado</dt>
                <dd>{money(row.metrics?.profit)}</dd>
              </div>
              <div>
                <dt>Investido nas posições</dt>
                <dd>{money(row.metrics?.invested)}</dd>
              </div>
              <div>
                <dt>Pior queda</dt>
                <dd>{unit(row.metrics?.drawdown)}</dd>
              </div>
              <div>
                <dt>Semanas positivas</dt>
                <dd>
                  {row.metrics ? row.metrics.positiveWeeks + '/' + row.metrics.activeWeeks : '—'}
                </dd>
              </div>
              <div>
                <dt>Maior ganho / ganhos brutos</dt>
                <dd>{ratio(row.metrics?.bestShare)}</dd>
              </div>
            </dl>
            <h4>Cópia do seu bot</h4>
            {row.bot.signals === 0 && row.bot.realizedCount === 0 && (
              <p>Sem amostra de execução neste recorte.</p>
            )}
            <dl>
              <div>
                <dt>ROI realizado da cópia</dt>
                <dd>
                  {ratio(row.bot.realizedRoi ?? null)} · {row.bot.realizedCount} encerradas
                </dd>
              </div>
              <div>
                <dt>Sinais bloqueados antes da decisão</dt>
                <dd>{row.bot.blocked ?? '—'}</dd>
              </div>
            </dl>
            <dl>
              <div>
                <dt>Sinais com decisão</dt>
                <dd>{row.bot.signals}</dd>
              </div>
              <div>
                <dt>Confirmadas</dt>
                <dd>
                  {row.bot.confirmed} ·{' '}
                  {ratio(row.bot.signals ? row.bot.confirmed / row.bot.signals : null)}
                </dd>
              </div>
              <div>
                <dt>Recusadas</dt>
                <dd>{row.bot.rejected}</dd>
              </div>
              <div>
                <dt>Odd média do tipster</dt>
                <dd>{odd(row.bot.meanSignalOdd)}</dd>
              </div>
              <div>
                <dt>Odd média executada</dt>
                <dd>{odd(row.bot.meanExecutedOdd)}</dd>
              </div>
              <div>
                <dt>Diferença média de odd</dt>
                <dd>
                  {odd(row.bot.meanOddChange)} · {row.bot.oddsSamples} pares
                </dd>
              </div>
              <div>
                <dt>Atraso médio</dt>
                <dd>
                  {row.bot.meanLatencySeconds === null
                    ? '—'
                    : decimal.format(row.bot.meanLatencySeconds) + ' s · ' + row.bot.latencySamples}
                </dd>
              </div>
              <div>
                <dt>Taxas de entrada conhecidas</dt>
                <dd>
                  {money(row.bot.knownEntryFees)} · {row.bot.feeSamples} entradas
                </dd>
              </div>
              <div>
                <dt>Resultado líquido</dt>
                <dd>
                  {money(row.bot.realizedPnl)} · {row.bot.realizedCount} encerradas
                </dd>
              </div>
            </dl>
            {row.bot.reasons.length > 0 && (
              <details>
                <summary>Motivos das recusas</summary>
                <ul>
                  {row.bot.reasons.map(({ reason, count }) => (
                    <li key={reason}>
                      {reason} · {count}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </article>
        ))}
      </div>
      <p className="panel-footnote">
        A taxa de execução usa os sinais com decisão registrada pelo bot. Os recortes usam os
        mercados identificados. O resultado usa as posições encerradas no período e as taxas
        conhecidas. Sinais bloqueados antes da decisão aparecem em separado. O histórico recente de
        recusas e bloqueios conserva até 500 sinais de cada tipo.
      </p>
    </div>
  );
}

type Change = { row: RecommendationItem; action: 'follow' | 'remove' | 'activate' | 'pause' };

export default function PolymarketRecommendationsPage() {
  const client = useQueryClient();
  const [settings, setSettings] = useSavedFilter<Omit<RecommendationListQuery, 'q' | 'page'>>(
    'pm-recommendations.workspace',
    initial,
  );
  const [draft, setDraft] = useState('');
  const [q, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [levelFilter, filterLevel] = useState<keyof typeof levelLabels | null>(null);
  const [selection, setSelection] = useState<RecommendationItem[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [copyDetail, setCopyDetail] = useState<RecommendationItem | null>(null);
  const [confirm, setConfirm] = useState<RecommendationItem | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; wallet?: string } | null>(null);
  const { category, days, sport, league, market } = settings;
  const filters = { category, days, sport, league, market };
  // Adjacent pages share one sorted response and its coverage, up to the API's
  // existing 100-item limit. Every filter remains part of the query key.
  const pagesPerRequest = Math.max(1, Math.floor(100 / settings.limit));
  const offset = ((page - 1) % pagesPerRequest) * settings.limit;
  const params = searchParams({
    ...settings,
    q,
    page: Math.ceil(page / pagesPerRequest),
    limit: settings.limit * pagesPerRequest,
    omitOptions: '1',
  }).toString();
  const query = useQuery({
    queryKey: ['polymarket', 'recommendations', params],
    queryFn: async ({ signal }) => {
      const start = performance.now();
      const result = await request(url + '?' + params, recommendationListSchema, { signal });
      return { ...result, elapsedMs: Math.round(performance.now() - start) };
    },
    refetchInterval: (result) => (result.state.data?.coverage.pending ? 20_000 : 60_000),
    staleTime: 15_000,
  });
  const optionParams = searchParams({ category, days, sport, league }).toString();
  const options = useQuery({
    queryKey: ['polymarket', 'recommendation-options', optionParams],
    queryFn: ({ signal }) =>
      request(url + '/options?' + optionParams, recommendationOptionsSchema, { signal }),
    staleTime: 60_000,
    gcTime: 120_000,
    refetchInterval: 120_000,
  });
  const favorites = useMutation({
    mutationFn: async ({ row, action }: Change) => {
      if (action === 'follow') {
        await request(favoritesUrl, polymarketFavoriteCreatedSchema, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ proxyWallet: row.wallet, tipsPaused: true }),
        });
      } else if (action === 'remove') {
        await request(favoritesUrl + '/' + row.wallet, polymarketFavoriteRemovedSchema, {
          method: 'DELETE',
        });
      } else {
        await request(url + '/' + row.wallet + '/copy', recommendationCopySchema, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ active: action === 'activate' }),
        });
      }
    },
    onMutate: () => setFeedback(null),
    onSuccess: async (_result, { action, row }) => {
      const labels = {
        follow: 'Perfil salvo nos favoritos. A cópia começa pausada.',
        remove: 'Acompanhamento removido.',
        activate: 'Cópia ativada para novos sinais.',
        pause: 'Cópia pausada.',
      };
      setFeedback({
        message: labels[action],
        ...(action === 'follow' ? { wallet: row.wallet } : {}),
      });
      setConfirm(null);
      await refreshFavoriteViews(client);
    },
  });
  const lookup = useMutation({
    mutationFn: (wallet: string) =>
      request(url + '/lookup', recommendationLookupResultSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet }),
      }),
    onSuccess: async (data) => {
      setFeedback({
        message: data.queued
          ? 'Análise solicitada. A coleta será exibida nesta lista.'
          : 'A análise já está na fila ou foi consultada recentemente.',
      });
      await client.invalidateQueries({ queryKey: ['polymarket', 'recommendations'] });
    },
  });

  function apply(next: Partial<typeof settings>) {
    filterLevel(null);
    setPage(1);
    setSettings((current) => ({ ...current, ...next }));
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = draft.trim().replace(/^@+/, '').toLowerCase();
    setQuery(term);
    if (term) apply({ view: 'all', minPositions: 0, activeDays: 0 });
    else apply({});
    setFeedback(null);
  }

  function select(row: RecommendationItem) {
    setSelection((previous) =>
      previous.some((item) => item.wallet === row.wallet)
        ? previous.filter((item) => item.wallet !== row.wallet)
        : previous.length < 4
          ? [...previous, row]
          : previous,
    );
  }

  const data = query.data;
  const rows = data?.items.slice(offset, offset + settings.limit) ?? [];
  const visibleRows = levelFilter
    ? rows.filter((row) => recommendationLevel(row) === levelFilter)
    : rows;
  const opts = options.data ?? data?.options;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / settings.limit));
  const exact = /^0x[0-9a-f]{40}$/.test(q);
  const showLookup =
    exact && query.isSuccess && (!rows.length || rows.some((row) => row.coverage !== 'complete'));
  return (
    <section className="panel recommendations-workspace" aria-labelledby="pm-recommendations-title">
      <div className="section-heading">
        <div>
          <h2 id="pm-recommendations-title">Tipsters para acompanhar</h2>
          <p>Encontre perfis, compare resultados e consulte o histórico de execução do seu bot.</p>
        </div>
      </div>

      {rows.length > 0 && (
        <div className="sf-levels" role="group" aria-label="Filtrar por indicação nesta página">
          {(Object.keys(levelLabels) as (keyof typeof levelLabels)[]).map((level) => {
            const count = rows.filter((row) => recommendationLevel(row) === level).length;
            return (
              <button
                type="button"
                key={level}
                className={'is-' + level}
                aria-pressed={levelFilter === level}
                disabled={!count && levelFilter !== level}
                onClick={() => filterLevel(levelFilter === level ? null : level)}
              >
                <span>
                  {level === 'insufficient'
                    ? 'Dados insuficientes'
                    : 'Indicação ' + levelLabels[level].toLowerCase()}
                </span>
                <strong>{count}</strong> <small>nesta página</small>
              </button>
            );
          })}
        </div>
      )}

      <div className="recommendation-toolbar">
        <div className="global-filter-group" role="group" aria-label="Lista de tipsters">
          {views.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={'global-chip' + (settings.view === value ? ' is-active' : '')}
              aria-pressed={settings.view === value}
              onClick={() =>
                apply({
                  view: value,
                  minPositions: value === 'eligible' ? recommendationMinimumPositions : 0,
                })
              }
            >
              {label}
            </button>
          ))}
        </div>
        <form className="recommendation-search" onSubmit={search}>
          <label htmlFor="pm-recommendation-search" className="sr-only">
            Nome ou carteira do tipster
          </label>
          <input
            id="pm-recommendation-search"
            type="search"
            maxLength={100}
            value={draft}
            placeholder="Nome ou carteira"
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button variant="secondary" type="submit">
            Buscar
          </Button>
        </form>
      </div>

      <div className="recommendation-toolbar">
        <div className="global-filter-group" role="group" aria-label="Categoria das recomendações">
          {categories.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={'global-chip' + (category === value ? ' is-active' : '')}
              aria-pressed={category === value}
              onClick={() => apply({ category: value, sport: '', league: '', market: '' })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="global-filter-group" role="group" aria-label="Período da comparação">
          {recommendationDays.map((value) => (
            <button
              key={value}
              type="button"
              className={'global-chip' + (days === value ? ' is-active' : '')}
              aria-pressed={days === value}
              onClick={() => apply({ days: value })}
            >
              {value} dias
            </button>
          ))}
        </div>
      </div>

      <div className="recommendation-filters" aria-busy={options.isFetching}>
        <Choice
          label="Modalidade"
          value={sport}
          choices={opts?.sports ?? []}
          change={(value) => apply({ sport: value, league: '', market: '' })}
        />
        <Choice
          label="Liga"
          value={league}
          choices={opts?.leagues ?? []}
          change={(value) => apply({ league: value, market: '' })}
        />
        <Choice
          label="Tipo de mercado"
          value={market}
          choices={opts?.markets ?? []}
          change={(value) => apply({ market: value })}
        />
        <label>
          Mínimo de posições
          <select
            value={settings.minPositions}
            onChange={(event) => apply({ minPositions: Number(event.target.value) })}
          >
            {[0, recommendationMinimumPositions, 50, 100, 250].map((value) => (
              <option key={value} value={value}>
                {value || 'Qualquer'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Última atividade
          <select
            value={settings.activeDays}
            onChange={(event) => apply({ activeDays: Number(event.target.value) })}
          >
            <option value={0}>Qualquer data</option>
            {[3, 7, 14, 30].map((value) => (
              <option key={value} value={value}>
                Até {value} dias
              </option>
            ))}
          </select>
        </label>
        <label>
          Ordenar por
          <select
            value={settings.sort}
            onChange={(event) => apply({ sort: event.target.value as typeof settings.sort })}
          >
            {sorts.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {options.isPending && <small>Carregando opções dos filtros…</small>}
      {options.isError && (
        <div className="notice warning" role="alert">
          <span>Não foi possível atualizar as opções de modalidade, liga e mercado.</span>
          <Button
            variant="secondary"
            disabled={options.isFetching}
            onClick={() => void options.refetch()}
          >
            Recarregar filtros
          </Button>
        </div>
      )}
      {data && (
        <div className="recommendation-data">
          <span>{integer.format(data.total)} perfis no recorte</span>
          <span>
            {query.isFetching
              ? 'Atualizando lista…'
              : 'Consulta às ' +
                new Date(query.dataUpdatedAt).toLocaleTimeString('pt-BR', {
                  timeZone: 'America/Sao_Paulo',
                }) +
                ' BRT · ' +
                (data.elapsedMs / 1000).toFixed(2).replace('.', ',') +
                ' s'}
          </span>
          <details>
            <summary>
              Cobertura da coleta
              {data.coverage.candidates > 0 &&
                ' · ' + percent.format(data.coverage.complete / data.coverage.candidates)}
            </summary>
            <CatalogCoverage coverage={data.coverage} />
            <p>
              Os períodos mudam às 21h de Brasília. Perfis do período anterior, incompletos ou com
              falha ficam sem indicação até a próxima coleta válida.
            </p>
            <p>
              O resultado em unidades soma o retorno líquido por 1 U de cada posição. A ordem de
              consistência usa a proporção de semanas positivas ajustada pelo tamanho da amostra,
              seguida da pior queda e das unidades.
            </p>
            <p>
              O nível de indicação usa o recorte selecionado e exige histórico completo com pelo
              menos {recommendationMinimumPositions} posições. A indicação é alta quando o lucro e
              as unidades são positivos e a consistência ajustada chega a 2/3 em pelo menos duas
              semanas ativas. Resultados positivos sem esse critério de consistência recebem
              indicação moderada. Lucro ou unidades com saldo zero ou negativo recebem indicação
              baixa.
            </p>
          </details>
        </div>
      )}
      {feedback && (
        <p role="status" className="recommendation-feedback">
          {feedback.message}
          {feedback.wallet && (
            <a href={copySettingsHref(feedback.wallet)}> Configurar cópia real →</a>
          )}
        </p>
      )}
      {query.isPending && <LoadingStatus>Carregando históricos…</LoadingStatus>}
      {query.isError && (
        <div className="notice warning" role="alert">
          <span>
            {data
              ? 'Não foi possível atualizar os históricos. Exibindo a consulta de ' +
                new Date(query.dataUpdatedAt).toLocaleString('pt-BR', {
                  timeZone: 'America/Sao_Paulo',
                }) +
                ' BRT.'
              : 'Não foi possível carregar os históricos.'}
          </span>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {favorites.isError && !confirm && (
        <p role="alert">Não foi possível atualizar o acompanhamento.</p>
      )}
      {lookup.isError && <p role="alert">Não foi possível solicitar a análise desta carteira.</p>}
      {query.isSuccess && !rows.length && (
        <p className="recommendation-empty">
          {exact
            ? 'Carteira sem resultados para este recorte.'
            : 'Nenhum tipster atende aos filtros selecionados.'}
        </p>
      )}
      {showLookup && (
        <Button variant="secondary" disabled={lookup.isPending} onClick={() => lookup.mutate(q)}>
          {lookup.isPending ? 'Solicitando…' : 'Solicitar análise da carteira'}
        </Button>
      )}

      {selection.length > 0 && (
        <div className="recommendation-selection">
          <div aria-label="Tipsters selecionados">
            {selection.map((row) => (
              <Button
                key={row.wallet}
                variant="secondary"
                size="small"
                onClick={() => select(row)}
                aria-label={'Remover ' + profileName(row) + ' da comparação'}
              >
                {profileName(row)} ×
              </Button>
            ))}
          </div>
          <Button onClick={() => setCompareOpen(true)}>Comparar {selection.length}/4</Button>
        </div>
      )}

      {rows.length > 0 && (
        <div
          className="recommendation-table-scroll"
          role="region"
          aria-label="Resultados de recomendações"
          tabIndex={0}
        >
          <ResponsiveTable className="product-table recommendation-table">
            <thead>
              <tr>
                <th scope="col">Tipster</th>
                <th scope="col" className="recommendation-level-heading">
                  Nível de indicação
                </th>
                <th scope="col">Posições</th>
                <th scope="col">ROI</th>
                <th scope="col">Unidades</th>
                <th scope="col">Lucro</th>
                <th scope="col">Semanas +</th>
                <th scope="col">Pior queda</th>
                <th scope="col">Última atividade</th>
                <th scope="col">Ações</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => {
                const selected = selection.some((item) => item.wallet === row.wallet);
                const metrics = row.metrics;
                const level = recommendationLevel(row);
                return (
                  <tr key={row.wallet}>
                    <td>
                      <div className="recommendation-trader">
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={!selected && selection.length >= 4}
                          aria-label={'Comparar ' + profileName(row)}
                          onChange={() => select(row)}
                        />
                        <Badge name={profileName(row)} />
                        <ProfileIdentity row={row} />
                      </div>
                    </td>
                    <td>
                      <span className={'recommendation-level is-' + level}>
                        {levelLabels[level]}
                      </span>
                    </td>
                    <td>{metrics?.positions ?? '—'}</td>
                    <td>{ratio(metrics?.roi)}</td>
                    <td
                      className={
                        metrics && metrics.units !== 0
                          ? metrics.units > 0
                            ? 'pm-gain'
                            : 'pm-loss'
                          : ''
                      }
                    >
                      {unit(metrics?.units)}
                    </td>
                    <td>{money(metrics?.profit)}</td>
                    <td>{metrics ? metrics.positiveWeeks + '/' + metrics.activeWeeks : '—'}</td>
                    <td>{unit(metrics?.drawdown)}</td>
                    <td>
                      {metrics?.lastActivity ? date.format(metrics.lastActivity * 1000) : '—'}
                    </td>
                    <td>
                      <div className="recommendation-actions">
                        <Button size="small" variant="ghost" onClick={() => setCopyDetail(row)}>
                          Histórico × minha cópia
                        </Button>
                        {!row.following && (
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={favorites.isPending}
                            onClick={() => favorites.mutate({ row, action: 'follow' })}
                          >
                            Acompanhar
                          </Button>
                        )}
                        {row.following && !row.copying && (
                          <Button
                            size="small"
                            variant="ghost"
                            disabled={favorites.isPending}
                            onClick={() => favorites.mutate({ row, action: 'remove' })}
                          >
                            Deixar de acompanhar
                          </Button>
                        )}
                        <a
                          className="ui-button ui-button-ghost ui-button-small"
                          href={'#pm-simulation?wallet=' + row.wallet}
                        >
                          Simular
                        </a>
                        {row.copying ? (
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={favorites.isPending}
                            onClick={() => favorites.mutate({ row, action: 'pause' })}
                          >
                            Pausar cópia
                          </Button>
                        ) : (
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={favorites.isPending}
                            onClick={() => {
                              favorites.reset();
                              setConfirm(row);
                            }}
                          >
                            Ativar cópia
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </ResponsiveTable>
        </div>
      )}
      {data && data.total > 0 && (
        <nav className="recommendation-pagination" aria-label="Paginação de tipsters">
          <label>
            Por página
            <select
              value={settings.limit}
              onChange={(event) => apply({ limit: Number(event.target.value) })}
            >
              {[30, 50, 100].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <span>
            Página {page} de {pageCount}
          </span>
          <Button
            variant="secondary"
            size="small"
            disabled={page <= 1}
            onClick={() => {
              filterLevel(null);
              setPage(page - 1);
            }}
          >
            Anterior
          </Button>
          <Button
            variant="secondary"
            size="small"
            disabled={page >= pageCount}
            onClick={() => {
              filterLevel(null);
              setPage(page + 1);
            }}
          >
            Próxima
          </Button>
        </nav>
      )}

      {copyDetail && (
        <Dialog
          title={profileName(copyDetail) + ' · Histórico × minha cópia'}
          description={days + ' dias · Filtros da lista aplicados aos dois lados'}
          open
          onClose={() => setCopyDetail(null)}
        >
          <CompareProfiles selection={[copyDetail]} filters={filters} />
        </Dialog>
      )}
      {compareOpen && (
        <Dialog
          title="Comparar tipsters"
          description={days + ' dias · Histórico e execução real'}
          open
          onClose={() => setCompareOpen(false)}
        >
          <CompareProfiles selection={selection} filters={filters} />
        </Dialog>
      )}
      {confirm && (
        <Dialog
          title={'Ativar cópia de ' + profileName(confirm)}
          description="Se o modo real estiver ativo, novos sinais desse tipster poderão gerar ordens usando as regras do bot."
          open
          onClose={() => {
            if (!favorites.isPending) setConfirm(null);
          }}
        >
          <p className="recommendation-confirm-wallet">{confirm.wallet}</p>
          {confirm.following ? (
            <p>
              Os filtros salvos serão mantidos.{' '}
              <a href={copySettingsHref(confirm.wallet)}>Conferir esportes antes de ativar →</a>
            </p>
          ) : (
            <p>
              Ao confirmar, este perfil será favoritado e incluído em todos os mercados elegíveis.
              Para escolher esportes primeiro, use Acompanhar.
            </p>
          )}
          {favorites.isError && (
            <p role="alert">Não foi possível ativar a cópia. Tente novamente.</p>
          )}
          <div className="recommendation-actions">
            <Button
              variant="secondary"
              disabled={favorites.isPending}
              onClick={() => setConfirm(null)}
            >
              Cancelar
            </Button>
            <Button
              disabled={favorites.isPending}
              onClick={() => favorites.mutate({ row: confirm, action: 'activate' })}
            >
              Confirmar ativação
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
