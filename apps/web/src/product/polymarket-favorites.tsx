import { LoadingStatus } from '../components/ui/loading-status.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  polymarketFavoriteCreatedSchema,
  polymarketFavoritesResponseSchema,
  polymarketTradeFeedSchema,
  polymarketTradeAlertSchema,
  polymarketTipCategorySchema,
  polymarketTipCategorySettingSchema,
  type PolymarketTipCategory,
  type PolymarketTradeAlertMode,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { refreshFavoriteViews } from './polymarket-favorite-actions.js';
import { ApiFailure, request } from './api.js';

/**
 * O botão de favoritar de uma linha do ranking.
 *
 * O botão fica na LINHA da tabela — a carteira que o usuário está olhando é a
 * carteira que ele pode favoritar, e pedir para colar a carteira em outro
 * formulário seria um atrito sem motivo. Quando o teto de dez já foi atingido,
 * o botão fica DESABILITADO em vez de sumir: um botão que aparece e desaparece
 * conforme o estado obriga o usuário a descobrir a regra sozinho.
 */
export function FavoriteButton({ proxyWallet }: { proxyWallet: string }) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const add = useMutation({
    mutationFn: () =>
      request('/api/v1/polymarket/favorites', polymarketFavoriteCreatedSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proxyWallet, tipsPaused: true }),
      }),
    onSuccess: () => {
      setError(null);
      return refreshFavoriteViews(client);
    },
    onError: (cause) =>
      setError(
        cause instanceof ApiFailure && cause.code === 'FAVORITES_LIMIT_REACHED'
          ? 'Limite de dez favoritos atingido. Remova um favorito para adicionar outro.'
          : 'Não foi possível favoritar o trader.',
      ),
  });
  const isFavorite = favorites.data?.favorites.some((item) => item.proxyWallet === proxyWallet);
  const atLimit = favorites.data?.limit != null && favorites.data.used >= favorites.data.limit;
  if (isFavorite) return <span className="muted">Favorito</span>;
  return (
    <>
      <Button
        variant="secondary"
        disabled={add.isPending || atLimit}
        onClick={() => add.mutate()}
        aria-label={`Favoritar ${proxyWallet}`}
      >
        Favoritar
      </Button>
      {error ? (
        <span className="muted" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

/**
 * A seção de favoritos e de configuração do alerta.
 *
 * STK-F3-01 mudou a FORMA, não o conteúdo: esta seção deixou de viver
 * exclusivamente dentro da tela de ranking e ganhou endereço próprio
 * (`#pm-favorites`), virando destino de primeira classe na navegação. O
 * argumento original — "a geometria da barra inferior é literal e um
 * destino a mais a quebraria" — continua VALENDO, e é exatamente por isso
 * que a asserção de contagem de colunas foi atualizada com a
 * justificativa escrita, em vez de relaxada.
 *
 * A tela em si NÃO foi reescrita: ela é a mesma, com o mesmo teto de dez, o
 * mesmo aviso de recusar o excedente e a mesma separação entre favoritar e
 * ligar alerta. Por isso a página abaixo é um ENVOLTÓRIO, não uma segunda
 * implementação — duas telas de favoritos divergiriam na primeira mudança
 * de regra.
 */
const purchaseModes = [
  { value: 'off', label: 'Pausadas', description: 'Nenhuma tip de compra será enviada.' },
  { value: 'all', label: 'Todas as compras', description: 'Receba avisos de compras elegíveis.' },
  {
    value: 'above-average',
    label: 'Acima da média',
    description: 'Receba avisos de compras com exposição acima da média do tipster.',
  },
] as const;

const tipCategoryLabels: Record<PolymarketTipCategory, string> = {
  ALL: 'Todas as categorias',
  SPORTS: 'Esportes',
  ESPORTS: 'E-sports',
  SPORTS_AND_ESPORTS: 'Esportes e e-sports',
};

function FavoritePurchaseAlerts() {
  const [editing, setEditing] = useState<{
    wallet: string;
    category: PolymarketTipCategory;
    paused: boolean;
  }>();
  const client = useQueryClient();
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const feed = useQuery({
    queryKey: ['polymarket', 'favorites', 'feed'],
    queryFn: ({ signal }) =>
      request(
        '/api/v1/polymarket/favorites/feed',
        polymarketTradeFeedSchema,
        { signal },
        { decorative: true },
      ),
    retry: false,
  });
  const alertMode = useMutation({
    mutationFn: (mode: PolymarketTradeAlertMode) =>
      request('/api/v1/polymarket/favorites/feed/alerts', polymarketTradeAlertSchema, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      }),
    onSuccess: ({ mode }) => {
      client.setQueryData<NonNullable<typeof feed.data>>(
        ['polymarket', 'favorites', 'feed'],
        (current) => (current ? { ...current, alertMode: mode } : current),
      );
    },
  });
  const favoriteCategory = useMutation({
    mutationFn: ({
      wallet,
      category,
      paused,
    }: {
      wallet: string;
      category: PolymarketTipCategory;
      paused: boolean;
    }) =>
      request(
        `/api/v1/polymarket/favorites/${wallet}/tip-category`,
        polymarketTipCategorySettingSchema,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ category, paused }),
        },
      ),
    onSuccess: ({ category, paused }, { wallet }) => {
      setEditing(undefined);
      client.setQueryData<NonNullable<typeof favorites.data>>(
        ['polymarket', 'favorites'],
        (current) =>
          current && {
            ...current,
            favorites: current.favorites.map((item) =>
              item.proxyWallet === wallet
                ? { ...item, tipCategory: category, alertsPaused: paused ?? item.alertsPaused }
                : item,
            ),
          },
      );
    },
  });
  if (favorites.isPending) return <LoadingStatus>Carregando favoritos…</LoadingStatus>;
  if (favorites.isError) return <p role="alert">Não foi possível carregar os favoritos.</p>;
  if (feed.isError)
    return (
      <p role="alert">
        Não foi possível carregar os avisos.{' '}
        <Button variant="secondary" onClick={() => void feed.refetch()}>
          Tentar novamente
        </Button>
      </p>
    );
  if (!feed.data) return <LoadingStatus>Carregando avisos de compra…</LoadingStatus>;
  const { alertMode: savedMode } = feed.data;
  const tracked = favorites.data?.favorites ?? [];
  const count = tracked.length;
  const included = tracked.filter(
    (favorite) => !(favorite.alertsPaused ?? favorite.tipsPaused),
  ).length;
  const active = savedMode !== 'off';
  const selectedMode = purchaseModes.find(({ value }) => value === savedMode);
  return (
    <div className="telegram-tips-settings">
      <div className="notice" role="status">
        <strong>{active ? 'Tips ativadas' : 'Tips pausadas'}</strong>
        <p>
          {count === 0
            ? 'Nenhum favorito para acompanhar.'
            : active
              ? `${included} ${included === 1 ? 'favorito incluído' : 'favoritos incluídos'} · ${selectedMode?.label}`
              : 'Selecione um modo de envio para ativar as tips dos seus favoritos.'}
        </p>
      </div>
      <fieldset className="notice">
        <legend>Modo de envio</legend>
        <div className="global-filter-group">
          {purchaseModes.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={`global-chip${savedMode === value ? ' is-active' : ''}`}
              aria-pressed={savedMode === value}
              disabled={alertMode.isPending}
              onClick={() => {
                if (savedMode !== value) alertMode.mutate(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="panel-footnote">{selectedMode?.description}</p>
        {alertMode.isPending && <p role="status">Salvando modo de envio…</p>}
        {alertMode.isError && (
          <p role="alert">Não foi possível salvar. O modo anterior continua ativo.</p>
        )}
      </fieldset>
      <div className="section-heading">
        <h3>Tipsters acompanhados ({count})</h3>
        <a href="#pm-favorites">Gerenciar favoritos</a>
      </div>
      <ul
        aria-label="Status dos favoritos"
        className="global-grid global-grid-ranking telegram-tips-cards"
      >
        {tracked.map(
          ({
            proxyWallet,
            userName,
            tipCategory = 'ALL',
            tipsPaused = false,
            alertsPaused = tipsPaused,
          }) => {
            const name =
              userName.trim().replace(/^@+/, '') ||
              `${proxyWallet.slice(0, 8)}…${proxyWallet.slice(-4)}`;
            const changed = editing?.category !== tipCategory || editing?.paused !== alertsPaused;
            return (
              <li key={proxyWallet}>
                <article className="global-card global-card-ranking">
                  <a className="global-card-link" href={`#/polymarket/tipster/${proxyWallet}`}>
                    <header className="global-card-head">
                      <span className="global-avatar" aria-hidden="true" />
                      <span className="global-card-identity">
                        <span className="global-card-name" title={name}>
                          {name}
                        </span>
                        <small className="global-card-scope">
                          {alertsPaused
                            ? 'Avisos pausados'
                            : active
                              ? 'Incluído no envio'
                              : 'Envio geral pausado'}
                        </small>
                      </span>
                    </header>
                  </a>
                  <div className="telegram-tip-card-settings">
                    {editing?.wallet === proxyWallet ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (!favoriteCategory.isPending && changed)
                            favoriteCategory.mutate(editing);
                        }}
                      >
                        <label>
                          Categoria das tips
                          <select
                            aria-label={`Categoria das tips de ${name}`}
                            value={editing.category}
                            disabled={favoriteCategory.isPending}
                            onChange={(event) =>
                              setEditing({
                                ...editing,
                                wallet: proxyWallet,
                                category: polymarketTipCategorySchema.parse(event.target.value),
                              })
                            }
                          >
                            {polymarketTipCategorySchema.options.map((category) => (
                              <option key={category} value={category}>
                                {tipCategoryLabels[category]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="telegram-tip-card-pause">
                          <input
                            type="checkbox"
                            checked={editing.paused}
                            disabled={favoriteCategory.isPending}
                            onChange={(event) =>
                              setEditing({ ...editing, paused: event.target.checked })
                            }
                          />
                          Pausar tips deste tipster
                        </label>
                        <div className="telegram-tip-card-actions">
                          <Button type="submit" disabled={favoriteCategory.isPending || !changed}>
                            {favoriteCategory.isPending ? 'Salvando…' : 'Salvar'}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={favoriteCategory.isPending}
                            onClick={() => setEditing(undefined)}
                          >
                            Cancelar
                          </Button>
                        </div>
                        {favoriteCategory.isError && (
                          <p role="alert">
                            Não foi possível salvar as configurações deste tipster.
                          </p>
                        )}
                      </form>
                    ) : (
                      <div className="telegram-tip-card-actions">
                        <span>{tipCategoryLabels[tipCategory]}</span>
                        <Button
                          type="button"
                          variant="secondary"
                          aria-label={`Editar categoria de ${name}`}
                          disabled={favoriteCategory.isPending}
                          onClick={() => {
                            favoriteCategory.reset();
                            setEditing({
                              wallet: proxyWallet,
                              category: tipCategory,
                              paused: alertsPaused,
                            });
                          }}
                        >
                          Editar
                        </Button>
                      </div>
                    )}
                  </div>
                </article>
              </li>
            );
          },
        )}
      </ul>
      <p className="panel-footnote">
        O modo de envio vale para a lista. A categoria é escolhida individualmente. Os filtros por
        esporte dependem da categoria confirmada pela Polymarket.
      </p>
    </div>
  );
}

export function PolymarketTelegramPage() {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="notice" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Avisos de compras dos favoritos</summary>
      <p>
        Escolha os avisos que deseja receber no Telegram. A <a href="#pm-bot-copy">cópia real</a> é
        configurada separadamente.
      </p>
      {expanded && <FavoritePurchaseAlerts />}
    </details>
  );
}
