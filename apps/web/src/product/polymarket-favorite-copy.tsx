import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  polymarketFavoritesResponseSchema,
  copySportOptions,
  favoriteCopyRuleSchema,
  type CopySport,
  type FavoriteCopyRule,
  type PolymarketFavorite,
} from '@stakeframe/shared';
import { LoadingStatus } from '../components/ui/loading-status.js';
import { request } from './api.js';
import { useCentralLedger } from './central-data.js';
import { searchKey } from './central-more.js';
import { Sheet } from './central-ui.js';
import { refreshFavoriteViews } from './polymarket-favorite-actions.js';
import { shortTipster } from './polymarket-paper-engine.js';
import './polymarket-favorite-copy.css';

const favoritesKey = ['polymarket', 'favorites'] as const;
const url = '/api/v1/polymarket/favorites';
const filters = { all: 'Todos', copy: 'Incluídos', paused: 'Pausados' };
type Edit = { favorite: PolymarketFavorite; after: FavoriteCopyRule };
type Sports = FavoriteCopyRule['sports'];
function ruleOf(row: PolymarketFavorite): FavoriteCopyRule {
  return { paused: !!row.tipsPaused, sports: row.copySports ?? null };
}
function sameRule(a: FavoriteCopyRule, b: FavoriteCopyRule) {
  return a.paused === b.paused && a.sports?.join() === b.sports?.join();
}
function sportNames(sports: Sports) {
  return sports === null
    ? 'Todos os mercados'
    : copySportOptions
        .filter(({ id }) => sports.includes(id))
        .map(({ label }) => label)
        .join(', ');
}

function nameOf(favorite: PolymarketFavorite) {
  return shortTipster(favorite.userName.trim().replace(/^@+/, '') || favorite.proxyWallet);
}

// The favorites route only updates existing rows. The recommendations route
// can recreate a favorite removed from another session during review.
async function applySelection(edits: Edit[]) {
  const { favorites } = await request(url, polymarketFavoritesResponseSchema);
  const byId = new Map(favorites.map((row) => [row.id, row]));
  for (const { favorite, after } of edits) {
    const row = byId.get(favorite.id);
    if (
      !row ||
      row.proxyWallet !== favorite.proxyWallet ||
      (!sameRule(ruleOf(row), ruleOf(favorite)) && !sameRule(ruleOf(row), after))
    )
      throw new Error('Favoritos alterados');
  }
  // Always finish the pauses first. If one fails, do not enable additional profiles.
  for (const { favorite, after } of edits) {
    const before = ruleOf(byId.get(favorite.id)!);
    if (sameRule(before, after)) continue;
    const result = await request(
      url + '/' + favorite.proxyWallet + '/copy',
      favoriteCopyRuleSchema,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: favorite.id, before, after }),
      },
    );
    if (!sameRule(result, after)) throw new Error('Alteração sem confirmação');
  }
}

function SportsPicker({
  favorite,
  initial,
  onApply,
  close,
}: {
  favorite: PolymarketFavorite;
  initial: Sports;
  onApply: (sports: Sports) => void;
  close: () => void;
}) {
  const [all, setAll] = useState(initial === null);
  const [selected, setSelected] = useState<CopySport[]>(initial ?? []);
  const [term, setTerm] = useState('');
  const matches = copySportOptions.filter((s) =>
    searchKey(s.label + ' ' + s.id).includes(searchKey(term.trim())),
  );
  return (
    <Sheet title="Esportes da cópia" close={close}>
      <div className="sf-copy-picker">
        <strong data-no-translate>{nameOf(favorite)}</strong>
        <small>{shortTipster(favorite.proxyWallet)}</small>
        <div className="sf-tabs" role="group" aria-label="Mercados permitidos">
          <button aria-pressed={all} onClick={() => setAll(true)}>
            Todos os mercados
          </button>
          <button aria-pressed={!all} onClick={() => setAll(false)}>
            Só esportes
          </button>
        </div>
        {all ? (
          <p>Permite qualquer mercado elegível, inclusive os que não são de esporte.</p>
        ) : (
          <>
            <p>
              Escolha um ou mais esportes. Sinais sem esporte confirmado ficam de fora, inclusive na
              fila de liquidez.
            </p>
            <input
              type="search"
              aria-label="Buscar esporte"
              placeholder="Buscar esporte"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
            <div className="sf-copy-choices">
              {matches.map(({ id, label }) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    onChange={() =>
                      setSelected((current) =>
                        current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
                      )
                    }
                  />
                  {label}
                </label>
              ))}
              {!matches.length && <small>Nenhum esporte encontrado.</small>}
            </div>
          </>
        )}
        <small>
          O filtro vale para novas cópias reais. O teste e os filtros do Telegram continuam como
          estão.
        </small>
      </div>
      <div className="sf-copy-confirm sf-tools">
        {!all && (
          <span aria-live="polite">
            {selected.length} {selected.length === 1 ? 'esporte' : 'esportes'}
          </span>
        )}
        <button onClick={close}>Cancelar</button>
        <button
          className="sf-primary"
          disabled={!all && !selected.length}
          onClick={() =>
            onApply(
              all ? null : copySportOptions.map((s) => s.id).filter((id) => selected.includes(id)),
            )
          }
        >
          Aplicar à seleção
        </button>
      </div>
    </Sheet>
  );
}

export default function FavoriteCopyPage({
  initialWallet,
  trialView,
  showReal,
}: {
  initialWallet: string | null;
  trialView: boolean;
  showReal: () => void;
}) {
  const client = useQueryClient();
  const ledger = useCentralLedger();
  const list = useQuery({
    queryKey: favoritesKey,
    queryFn: ({ signal }) => request(url, polymarketFavoritesResponseSchema, { signal }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const [query, search] = useState(
    initialWallet && /^0x[\da-f]{40}$/i.test(initialWallet) ? initialWallet : '',
  );
  const [filter, select] = useState<keyof typeof filters>('all');
  const [draft, setDraft] = useState<Record<string, Partial<FavoriteCopyRule>>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [review, setReview] = useState<Edit[] | null>(null);
  const save = useMutation({
    mutationFn: applySelection,
    retry: false,
    onSettled: async () => {
      await refreshFavoriteViews(client);
      setReview(null);
    },
    onSuccess: () => setDraft({}),
  });

  if (list.isPending || ledger.isPending)
    return <LoadingStatus>Carregando favoritos…</LoadingStatus>;
  if (list.isError)
    return (
      <div role="alert" className="sf-ui sf-tools">
        Não foi possível confirmar a seleção de favoritos.
        <button onClick={() => void list.refetch()}>Tentar novamente</button>
      </div>
    );
  const rows = list.data.favorites;
  const paused = rows.filter((row) => row.tipsPaused).length;
  const counts = { all: rows.length, copy: rows.length - paused, paused };
  const term = searchKey(query.trim());
  const visible = rows.filter(
    (row) =>
      (filter === 'all' || Boolean(row.tipsPaused) === (filter === 'paused')) &&
      searchKey(row.userName + ' ' + row.proxyWallet).includes(term),
  );
  const pending = (row: PolymarketFavorite): FavoriteCopyRule => ({
    ...ruleOf(row),
    ...draft[row.id],
  });
  const editor = rows.find((row) => row.id === editing);
  const edits = rows
    .flatMap((favorite): Edit[] => {
      const after = pending(favorite);
      return sameRule(after, ruleOf(favorite)) ? [] : [{ favorite, after }];
    })
    .sort(
      (a, b) =>
        Number(b.after.paused) - Number(a.after.paused) ||
        Number(!!a.favorite.tipsPaused) - Number(!!b.favorite.tipsPaused),
    );
  const toPause = visible.filter((row) => !pending(row).paused);
  const pauses = edits.filter(({ after, favorite }) => after.paused && !favorite.tipsPaused).length;
  const additions = edits.filter(
    ({ after, favorite }) => !after.paused && favorite.tipsPaused,
  ).length;
  const changedSports = edits.filter(
    ({ after, favorite }) => after.sports?.join() !== favorite.copySports?.join(),
  ).length;
  const summary = [
    additions && (additions === 1 ? '1 inclusão' : additions + ' inclusões'),
    pauses && (pauses === 1 ? '1 pausa' : pauses + ' pausas'),
    changedSports &&
      (changedSports === 1 ? '1 filtro alterado' : changedSports + ' filtros alterados'),
  ]
    .filter(Boolean)
    .join(' · ');
  const bot = ledger.data?.state;
  const firstSetup = bot === null && ledger.data?.revision === 0;
  const unavailable = ledger.isError || (!bot && !firstSetup);
  const canEdit = !trialView && !unavailable;
  const botLabel = unavailable
    ? 'Estado do bot indisponível'
    : firstSetup
      ? 'Bot ainda não configurado'
      : bot?.real?.requestedAt != null
        ? 'Modo real solicitado'
        : 'Bot real pausado';

  function stage(targets: PolymarketFavorite[], patch: Partial<FavoriteCopyRule>) {
    save.reset();
    setDraft((old) => {
      const updated = { ...old };
      for (const row of targets) {
        const change = { ...old[row.id], ...patch };
        if (change.paused === Boolean(row.tipsPaused)) delete change.paused;
        if (change.sports?.join() === row.copySports?.join()) delete change.sports;
        if (Object.keys(change).length) updated[row.id] = change;
        else delete updated[row.id];
      }
      return updated;
    });
  }

  return (
    <section
      className="sf-ui sf-copy"
      aria-label="Cópia dos favoritos"
      onKeyDownCapture={(event) => {
        if (save.isPending && event.key === 'Escape') event.preventDefault();
      }}
    >
      <div className="sf-line">
        <h2>Favoritos para copiar</h2>
        <span className="sf-copy-state">{botLabel}</span>
      </div>
      <p>
        Novos favoritos começam pausados. Escolha os esportes e use Incluir para copiar os próximos
        sinais. Pausar mantém as posições abertas e os <a href="#pm-telegram">avisos do Telegram</a>
        .
      </p>
      {unavailable ? (
        <div className="sf-line sf-copy-note" role="alert">
          Confirme o estado do bot antes de editar a cópia real.
          <button onClick={() => void ledger.refetch()}>Tentar novamente</button>
        </div>
      ) : (
        trialView && (
          <div className="sf-line sf-copy-note" role="note">
            Para editar, mude a visualização para Real. Isso preserva o estado do teste.
            <button onClick={showReal}>Ver em Real</button>
          </div>
        )
      )}
      {!rows.length ? (
        <p>
          Nenhum favorito salvo. <a href="#pm-recommendations">Explorar tipsters →</a>
        </p>
      ) : (
        <>
          <div className="sf-line sf-copy-bar">
            <div className="sf-tabs" role="group" aria-label="Situação salva">
              {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
                <button key={key} aria-pressed={filter === key} onClick={() => select(key)}>
                  {filters[key]} <span>{counts[key]}</span>
                </button>
              ))}
            </div>
            <input
              type="search"
              aria-label="Buscar favorito"
              placeholder="Buscar por nome ou carteira"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {canEdit && edits.length > 0 && (
            <div className="sf-line sf-copy-draft">
              <strong aria-live="polite">
                {summary}
                <small>
                  Seleção final de {counts.copy + additions - pauses} de {rows.length}
                </small>
              </strong>
              <div className="sf-tools">
                <button
                  disabled={save.isPending}
                  onClick={() => {
                    setDraft({});
                    save.reset();
                  }}
                >
                  Descartar
                </button>
                <button
                  className="sf-primary"
                  disabled={save.isPending}
                  onClick={() => setReview(edits)}
                >
                  Revisar alterações ({edits.length})
                </button>
              </div>
            </div>
          )}
          {save.isError && (
            <p role="alert">
              Não foi possível confirmar todas as alterações. Confira os estados salvos e revise as
              mudanças restantes.
            </p>
          )}
          {save.isSuccess && <p role="status">Seleção salva. O estado do bot não mudou.</p>}
          <div className="sf-line sf-copy-count">
            <span>
              {visible.length} de {rows.length} favoritos
            </span>
            {canEdit && toPause.length > 1 && (
              <button disabled={save.isPending} onClick={() => stage(toPause, { paused: true })}>
                Pausar exibidos ({toPause.length})
              </button>
            )}
          </div>
          {visible.length === 0 && (
            <p>
              Nenhum favorito para esses filtros.{' '}
              <button
                onClick={() => {
                  search('');
                  select('all');
                }}
              >
                Limpar filtros
              </button>
            </p>
          )}
          <ul className="sf-copy-list">
            {visible.map((row) => {
              const name = nameOf(row);
              const saved = Boolean(row.tipsPaused);
              const { paused: selected, sports } = pending(row);
              const sportChanged = sports?.join() !== row.copySports?.join();
              return (
                <li key={row.id}>
                  <a
                    data-no-translate
                    href={'#central/tipsters?wallet=' + row.proxyWallet}
                    title={row.userName + ' · ' + row.proxyWallet}
                  >
                    <span aria-hidden="true">
                      {(name.startsWith('0x')
                        ? row.proxyWallet.slice(2, 4)
                        : name.slice(0, 2)
                      ).toUpperCase()}
                    </span>
                    <div>
                      {name}
                      <small>{shortTipster(row.proxyWallet)}</small>
                    </div>
                  </a>
                  {canEdit ? (
                    <button
                      className="sf-copy-sport"
                      data-changed={sportChanged}
                      title={sportNames(sports)}
                      aria-label={'Esportes de ' + name + ': ' + sportNames(sports)}
                      disabled={save.isPending}
                      onClick={() => setEditing(row.id)}
                    >
                      <span>
                        {sports && sports.length > 2
                          ? sports.length + ' esportes'
                          : sportNames(sports)}
                      </span>
                      <span aria-hidden="true">⌄</span>
                    </button>
                  ) : (
                    <small>{sportNames(sports)}</small>
                  )}
                  <div className="sf-copy-status" data-paused={saved}>
                    {saved ? 'Pausado' : 'Incluído'}
                    {selected !== saved && <small>{selected ? 'Vai pausar' : 'Vai incluir'}</small>}
                  </div>
                  {canEdit && (
                    <button
                      disabled={save.isPending}
                      onClick={() => stage([row], { paused: !selected })}
                    >
                      {selected !== saved ? 'Desfazer' : saved ? 'Incluir' : 'Pausar'}
                      <span className="sr-only" data-no-translate>
                        {' '}
                        {name}
                      </span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="sf-line sf-copy-footer">
        <a href="#pm-favorites">Gerenciar favoritos</a>
        <a href="#pm-bot-settings">Regras do bot →</a>
      </div>
      {editor && canEdit && (
        <SportsPicker
          key={editor.id}
          favorite={editor}
          initial={pending(editor).sports}
          close={() => setEditing(null)}
          onApply={(sports) => {
            stage([editor], { sports });
            setEditing(null);
          }}
        />
      )}
      {review && canEdit && (
        <Sheet
          title="Revisar cópia real"
          close={() => {
            if (!save.isPending) setReview(null);
          }}
        >
          <p>
            Confira os perfis e os mercados permitidos. Salvar não liga o bot nem encerra posições.
          </p>
          <ul className="sf-copy-review">
            {review.map(({ favorite, after }) => (
              <li key={favorite.id}>
                <strong data-paused={after.paused}>
                  {after.paused === !!favorite.tipsPaused
                    ? 'Filtro'
                    : after.paused
                      ? 'Pausar'
                      : 'Incluir'}
                </strong>
                <div data-no-translate>
                  {nameOf(favorite)}
                  <small>{favorite.proxyWallet}</small>
                  <div className="sf-copy-scope">
                    {after.sports?.join() !== favorite.copySports?.join() && (
                      <span>{sportNames(favorite.copySports ?? null)} → </span>
                    )}
                    {sportNames(after.sports)}
                  </div>
                  {after.paused && <small>Continua sem copiar após salvar.</small>}
                </div>
              </li>
            ))}
          </ul>
          <div className="sf-copy-confirm sf-tools">
            <button disabled={save.isPending} onClick={() => setReview(null)}>
              Cancelar
            </button>
            <button
              className="sf-primary"
              disabled={save.isPending}
              onClick={() => save.mutate(review)}
            >
              {save.isPending ? 'Salvando…' : 'Confirmar alterações'}
            </button>
          </div>
        </Sheet>
      )}
    </section>
  );
}
