import { searchKey } from './central-more.js';
import { sameFilter, useAccountFilters } from './central-filter-views.js';
import { ResponsiveTable } from './responsive-table.js';
import { useEffect, useRef, useState } from 'react';
import {
  centralFilterLimit,
  type CentralPreferences,
  type CentralSavedFilter,
} from '@stakeframe/shared';
import { entryStatus, format, type Entry } from './central-model.js';
import {
  ActionIcon,
  eventLabel,
  Badge,
  Delta,
  Export,
  Performance,
  short,
  type Context,
  type Save,
} from './central-ui.js';
export const widgets = {
  wealth: 'Patrimônio',
  performance: 'Desempenho',
  calendar: 'Calendário compacto',
  activity: 'Movimentações',
  positions: 'Apostas abertas',
};
export const columns = {
  event: 'Evento e seleção',
  date: 'Data do jogo',
  tipster: 'Tipster',
  house: 'Casa',
  stake: 'Valor',
  odd: 'Odd',
  net: 'Resultado',
  status: 'Situação',
};
export const defaultColumns = Object.keys(columns) as (keyof typeof columns)[];
export const defaultWidgets = Object.keys(widgets) as (keyof typeof widgets)[];
function Order<T extends string>({
  labels,
  values,
  change,
  locked,
}: {
  labels: Record<T, string>;
  values: T[];
  change: (a: T[]) => void;
  locked?: T;
}) {
  function move(i: number, d: number) {
    const a = values.slice(),
      [item] = a.splice(i, 1);
    a.splice(i + d, 0, item!);
    change(a);
  }
  return (
    <>
      {[...values, ...(Object.keys(labels) as T[]).filter((k) => !values.includes(k))].map(
        (key, i) => {
          const checked = values.includes(key);
          return (
            <div key={key} className="sf-line sf-record">
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={checked && (values.length === 1 || locked === key)}
                  onChange={() =>
                    change(checked ? values.filter((x) => x !== key) : [...values, key])
                  }
                />{' '}
                {labels[key]}
              </label>
              {checked && (
                <div className="sf-tools">
                  <button
                    aria-label={'Subir ' + labels[key]}
                    disabled={!i}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    aria-label={'Descer ' + labels[key]}
                    disabled={i === values.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </button>
                </div>
              )}
            </div>
          );
        },
      )}
    </>
  );
}
export function Layout({ prefs, save }: { prefs: CentralPreferences; save: Save }) {
  const [dense, setDense] = useState(!!prefs.dense),
    [cols, setCols] = useState(prefs.columns ?? defaultColumns),
    [panels, setPanels] = useState(prefs.widgets ?? defaultWidgets);
  return (
    <>
      <label>
        <input type="checkbox" checked={dense} onChange={(e) => setDense(e.target.checked)} />{' '}
        Tabelas compactas
      </label>
      <h3>Seções do painel</h3>
      <Order labels={widgets} values={panels} change={setPanels} />
      <h3>Colunas da central</h3>
      <Order labels={columns} values={cols} change={setCols} locked="event" />
      <div className="sf-tools">
        <button
          onClick={() => {
            setCols(defaultColumns);
            setPanels(defaultWidgets);
            setDense(false);
          }}
        >
          Restaurar padrão
        </button>
        <button
          className="sf-primary"
          onClick={() => save({ columns: cols, widgets: panels, dense })}
        >
          Salvar na conta
        </button>
      </div>
    </>
  );
}
export function Register({
  ctx,
  archive,
  owner,
  saveFilters,
}: {
  ctx: Context;
  archive: (r: Entry) => void;
  owner: string;
  saveFilters: (patch: CentralPreferences) => Promise<unknown>;
}) {
  const { prefs, rows, coin, detail } = ctx;
  const account = useAccountFilters({
    owner,
    coin,
    wallet: ctx.data.scope.wallet,
    save: saveFilters,
  });
  const { current, commit, busy } = account;
  const { views } = current;
  const [expandedViews, expandViews] = useState(false);
  const search = new URLSearchParams(location.hash.split('?')[1]).get('q');
  const touched = useRef(search !== null);
  const defaults = search === null ? current.defaults : undefined;
  const [q, set] = useState(() => search ?? defaults?.search ?? ''),
    [count, more] = useState(25);
  const reset = { status: 'all', house: '', tipster: '', sport: '', from: '', to: '' } as const;
  const legacy =
    coin === 'BRL' ? prefs.filtersBRL : ctx.data.scope.wallet ? undefined : prefs.filtersUSD;
  const [filters, change] = useState<CentralSavedFilter['rules']>(() =>
    search !== null
      ? reset
      : (defaults?.rules ?? {
          status: legacy?.status ?? reset.status,
          house: legacy?.house ?? '',
          sport: legacy?.sport ?? '',
          tipster: legacy?.tipster ?? '',
          from: legacy?.from ?? '',
          to: legacy?.to ?? '',
        }),
  );
  const [extra, setExtra] = useState(defaults?.extra ?? { min: '', max: '', source: '' });
  const [advanced, toggleAdvanced] = useState(
    () =>
      !!(
        filters.house ||
        filters.tipster ||
        filters.sport ||
        filters.from ||
        filters.to ||
        extra.min ||
        extra.max ||
        extra.source
      ),
  );
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (touched.current || !defaults) return;
    change(defaults.rules);
    set(defaults.search);
    setExtra(defaults.extra);
  }, [defaults]);
  const duplicate = views.some((v) => v.name.toLowerCase() === title.trim().toLowerCase());
  const activeCount = [
    filters.house,
    filters.sport,
    filters.tipster,
    filters.from,
    filters.to,
    extra.source,
    extra.min,
    extra.max,
  ].filter(Boolean).length;
  const invalid = !!(filters.to && filters.from && filters.from > filters.to);
  const badOdd =
    [extra.min, extra.max].some((x) => x !== '' && (!Number.isFinite(+x) || +x < 1)) ||
    !!(extra.min && extra.max && +extra.min > +extra.max);
  const candidates = rows.filter(
    (r) =>
      (filters.status === 'archived'
        ? r.archived
        : !r.archived &&
          (filters.status === 'all' ||
            (filters.status === 'residual'
              ? r.residual
              : !r.residual && (filters.status === 'open') === r.open))) &&
      (!filters.house || filters.house === r.house) &&
      (!filters.tipster || filters.tipster === r.name) &&
      (!filters.sport || filters.sport === r.sport) &&
      (!filters.from || r.day >= filters.from) &&
      (!filters.to || (!!r.day && r.day <= filters.to)) &&
      !invalid &&
      !badOdd &&
      (!extra.source || extra.source === r.source) &&
      (!extra.min || (r.odd != null && r.odd >= +extra.min)) &&
      (!extra.max || (r.odd != null && r.odd <= +extra.max)) &&
      searchKey(
        [
          r.event,
          r.choice,
          r.name,
          r.house,
          r.source,
          r.pm?.wallet,
          r.pm?.orderId,
          r.bet?.ticketNumber,
          r.sport,
          r.league,
        ].join(' '),
      ).includes(searchKey(q.trim())),
  );
  const cols = prefs.columns ?? defaultColumns;
  const render = (r: Entry, k: keyof typeof columns) => {
    switch (k) {
      case 'event':
        return (
          <button className="sf-name" onClick={() => detail(r)}>
            <span>
              {r.event} · <em>{r.choice}</em>
              <small>
                {r.sport} · {r.source}
                {!cols.includes('tipster') && <span title={r.name}> · {short(r.name)}</span>}
              </small>
            </span>
          </button>
        );
      case 'date':
        return eventLabel(r);
      case 'tipster':
        return (
          <span className="sf-name">
            <Badge name={r.name} />
            {short(r.name)}
          </span>
        );
      case 'house':
        return <span className="sf-tag">{r.house}</span>;
      case 'stake':
        return (
          <span>
            {format(r.cost, coin)}
            {r.pm && <small>Taxa {format(r.fee, coin)}</small>}
          </span>
        );
      case 'odd':
        return (
          r.odd?.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) ??
          '—'
        );
      case 'net':
        return <Delta v={r.net} coin={coin} />;
      case 'status':
        return entryStatus(r);
    }
  };
  const value = { rules: filters, extra, search: q };
  async function saveNamed() {
    if (
      await commit(
        { ...current, views: [...views, { ...value, name: title.trim() }] },
        'Filtro salvo na conta.',
      )
    )
      setTitle('');
  }
  return (
    <section
      onChangeCapture={() => {
        touched.current = true;
      }}
    >
      <div className="sf-line">
        <h2>Histórico</h2>
        <Export rows={candidates} coin={coin} />
      </div>
      <div className="sf-tools sf-filters">
        <input
          type="search"
          aria-label="Buscar no histórico"
          placeholder="Evento, tipster ou casa"
          maxLength={320}
          value={q}
          onChange={(e) => set(e.target.value)}
        />
        <select
          aria-label="Situação"
          value={filters.status}
          onChange={(e) => change({ ...filters, status: e.target.value as typeof filters.status })}
        >
          <option value="all">Todas</option>
          <option value="open">Abertas</option>
          <option value="closed">Encerradas</option>
          {coin === 'USD' && <option value="residual">Saldo residual</option>}
          <option value="archived">Lixeira</option>
        </select>
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls="sf-filters"
          onClick={() => toggleAdvanced(!advanced)}
        >
          Filtros{activeCount ? ' (' + activeCount + ')' : ''}
        </button>
      </div>
      {views.length > 0 && (
        <div className="sf-tools sf-views">
          <small>
            Filtros da conta ·{' '}
            {coin === 'BRL'
              ? 'Outras casas'
              : ctx.data.scope.wallet
                ? 'Polymarket · ' + short(ctx.data.scope.wallet)
                : 'Polymarket sem carteira'}
          </small>
          {(expandedViews ? views : views.slice(-4)).map((v) => (
            <span key={v.name}>
              <button
                type="button"
                aria-pressed={sameFilter(v, value)}
                onClick={() => {
                  touched.current = true;
                  change(v.rules);
                  set(v.search);
                  setExtra(v.extra);
                  more(25);
                  toggleAdvanced(false);
                }}
              >
                {v.name}
              </button>
              <button
                type="button"
                aria-label={'Excluir filtro ' + v.name}
                disabled={busy}
                onClick={() =>
                  void commit(
                    { ...current, views: views.filter((x) => x.name !== v.name) },
                    'Filtro excluído da conta.',
                  )
                }
              >
                ×
              </button>
            </span>
          ))}
          {views.length > 4 && (
            <button
              type="button"
              aria-expanded={expandedViews}
              onClick={() => expandViews(!expandedViews)}
            >
              {expandedViews ? 'Ver menos' : 'Ver todos os ' + views.length + ' filtros'}
            </button>
          )}
        </div>
      )}
      {account.unavailable ? (
        <p role="alert">
          Não foi possível atualizar os filtros da conta.{' '}
          <button onClick={account.refresh}>Atualizar</button>
        </p>
      ) : account.failure ? (
        <p role="alert">
          {account.failure}{' '}
          {account.retry && (
            <button disabled={busy} onClick={() => void account.retry?.()}>
              Sincronizar filtros locais
            </button>
          )}
        </p>
      ) : busy || account.notice ? (
        <p role="status">{busy ? 'Sincronizando filtros…' : account.notice}</p>
      ) : null}
      <div id="sf-filters" className="sf-advanced" hidden={!advanced}>
        <label className="sf-filter-field sf-filter-origin">
          Origem
          <select
            aria-label="Origem"
            value={extra.source}
            onChange={(e) => setExtra({ ...extra, source: e.target.value })}
          >
            <option value="">Todas as origens</option>
            {[...new Set([...rows.map((r) => r.source), extra.source])]
              .filter(Boolean)
              .sort()
              .map((name) => (
                <option key={name}>{name}</option>
              ))}
          </select>
        </label>
        {(['min', 'max'] as const).map((field, i) => (
          <label className="sf-filter-field" key={field}>
            {i ? 'Odd máxima' : 'Odd mínima'}
            <input
              type="number"
              inputMode="decimal"
              min={1}
              step="any"
              placeholder="Sem limite"
              aria-label={i ? 'Odd máxima' : 'Odd mínima'}
              value={extra[field]}
              onChange={(e) => setExtra({ ...extra, [field]: e.target.value })}
            />
          </label>
        ))}
        {(['house', 'sport', 'tipster'] as const).map((field, i) => (
          <label className={'sf-filter-field sf-filter-' + field} key={field}>
            {['Casa', 'Esporte', 'Tipster'][i]}
            <select
              aria-label={['Casa', 'Esporte', 'Tipster'][i]}
              value={filters[field]}
              onChange={(e) => change({ ...filters, [field]: e.target.value })}
            >
              <option value="">
                {['Todas as casas', 'Todos os esportes', 'Todos os tipsters'][i]}
              </option>
              {[
                ...new Set([
                  filters[field] ?? '',
                  ...rows.map((x) => (field === 'tipster' ? x.name : x[field])),
                ]),
              ]
                .filter(Boolean)
                .sort()
                .map((x) => (
                  <option key={x} value={x}>
                    {short(x)}
                  </option>
                ))}
            </select>
          </label>
        ))}
        <label className="sf-filter-field">
          De
          <input
            type="date"
            aria-label="De"
            value={filters.from}
            onChange={(e) => change({ ...filters, from: e.target.value })}
          />
        </label>
        <label className="sf-filter-field">
          Até
          <input
            type="date"
            aria-label="Até"
            value={filters.to}
            onChange={(e) => change({ ...filters, to: e.target.value })}
          />
        </label>
        <div className="sf-tools">
          <button
            onClick={() => {
              touched.current = true;
              set('');
              change(reset);
              setExtra({ min: '', max: '', source: '' });
              setTitle('');
              more(25);
            }}
          >
            Limpar
          </button>
          <button
            onClick={() =>
              void commit({ ...current, defaults: value }, 'Filtro padrão salvo nesta banca.')
            }
            disabled={busy || invalid || badOdd}
          >
            Salvar como padrão
          </button>
        </div>
        <div className="sf-tools sf-new-view">
          <input
            aria-label="Nome do filtro"
            placeholder="Nome do filtro"
            maxLength={32}
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
          <button
            disabled={
              busy ||
              !title.trim() ||
              badOdd ||
              invalid ||
              duplicate ||
              views.length >= centralFilterLimit
            }
            onClick={() => void saveNamed()}
          >
            Salvar na conta
          </button>
          <small>
            {duplicate
              ? 'Já existe um filtro com esse nome.'
              : views.length >= centralFilterLimit
                ? 'Limite de ' + centralFilterLimit + ' filtros. Exclua um para salvar outro.'
                : 'Salve uma combinação com nome ou defina a busca atual como padrão desta banca em todos os navegadores.'}
          </small>
        </div>
        <button
          type="button"
          className="sf-primary sf-filters-apply"
          onClick={() => toggleAdvanced(false)}
          disabled={invalid || badOdd}
        >
          Ver {candidates.length} {candidates.length === 1 ? 'entrada' : 'entradas'}
        </button>
      </div>
      {(invalid || badOdd) && (
        <p role="alert">
          {invalid
            ? 'A data inicial deve vir antes da final.'
            : 'Confira a faixa de odds. Use valores a partir de 1, em ordem crescente.'}
        </p>
      )}
      <Performance rows={candidates} coin={coin} />
      <p>
        Itens na lixeira continuam nos cálculos da banca. Restaurar ou arquivar muda a visibilidade.
        Nenhuma ordem é enviada.
      </p>
      <div className="sf-scroll">
        <ResponsiveTable>
          <thead>
            <tr>
              {cols.map((k) => (
                <th key={k}>{columns[k]}</th>
              ))}
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {candidates.slice(0, count).map((r) => (
              <tr key={r.id}>
                {cols.map((k) => (
                  <td key={k}>{render(r, k)}</td>
                ))}
                <td>
                  <div className="sf-tools sf-actions">
                    <button
                      title="Ver aposta"
                      aria-label={'Ver ' + r.event}
                      onClick={() => detail(r)}
                    >
                      <ActionIcon action="view" />
                    </button>
                    <a
                      title="Editar aposta"
                      aria-label={'Editar ' + r.event}
                      href={
                        r.pm
                          ? '#bets?from=central&editPosition=' + encodeURIComponent(r.id)
                          : '#bets/edit/' + r.id
                      }
                    >
                      <ActionIcon action="edit" />
                    </a>
                    <button
                      title={r.archived ? 'Restaurar' : 'Arquivar'}
                      aria-label={(r.archived ? 'Restaurar ' : 'Arquivar ') + r.event}
                      onClick={() => archive(r)}
                    >
                      <ActionIcon action={r.archived ? 'undo' : 'trash'} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      </div>
      {!candidates.length && <p>Nenhuma entrada neste filtro.</p>}
      {candidates.length > count && <button onClick={() => more(count + 50)}>Ver mais</button>}
    </section>
  );
}
