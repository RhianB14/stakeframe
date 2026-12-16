import { ResponsiveTable } from './responsive-table.js';
import { useState } from 'react';
import { type CentralPreferences } from '@stakeframe/shared';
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
export function Register({ ctx, archive }: { ctx: Context; archive: (r: Entry) => void }) {
  const { prefs, rows, coin, detail, save } = ctx;
  const [q, set] = useState(() => new URLSearchParams(location.hash.split('?')[1]).get('q') ?? ''),
    [count, more] = useState(25);
  const reset = { status: 'all', house: '', tipster: '', sport: '', from: '', to: '' } as const;
  const filterKey = coin === 'USD' ? 'filtersUSD' : 'filtersBRL';
  const [filters, change] = useState(
    new URLSearchParams(location.hash.split('?')[1]).has('q')
      ? { ...reset }
      : { ...reset, ...prefs[filterKey] },
  );
  const [advanced, toggleAdvanced] = useState(
    () => !!(filters.house || filters.tipster || filters.sport || filters.from || filters.to),
  );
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
      [r.event, r.choice, r.name, r.house, r.source, r.pm?.wallet, r.bet?.ticketNumber, r.sport]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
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
        return format(r.cost, coin);
      case 'odd':
        return r.odd?.toFixed(2) ?? '—';
      case 'net':
        return <Delta v={r.net} coin={coin} />;
      case 'status':
        return entryStatus(r);
    }
  };
  function persist() {
    const { status, house, tipster, sport, from, to } = filters;
    save({ [filterKey]: { status, house, tipster, sport, from, to } });
  }
  return (
    <section>
      <div className="sf-line">
        <h2>Histórico</h2>
        <Export rows={candidates} coin={coin} />
      </div>
      <div className="sf-tools sf-filters">
        <input
          type="search"
          aria-label="Buscar no histórico"
          placeholder="Evento, tipster ou casa"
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
          Filtros{' '}
          {filters.house || filters.tipster || filters.sport || filters.from || filters.to
            ? '•'
            : ''}
        </button>
      </div>
      <div id="sf-filters" className="sf-advanced" hidden={!advanced}>
        {(['house', 'tipster', 'sport'] as const).map((field, i) => (
          <select
            key={field}
            aria-label={['Casa', 'Tipster', 'Esporte'][i]}
            value={filters[field]}
            onChange={(e) => change({ ...filters, [field]: e.target.value })}
          >
            <option value="">
              {['Todas as casas', 'Todos os tipsters', 'Todos os esportes'][i]}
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
        ))}
        <input
          type="date"
          aria-label="De"
          value={filters.from}
          onChange={(e) => change({ ...filters, from: e.target.value })}
        />
        <input
          type="date"
          aria-label="Até"
          value={filters.to}
          onChange={(e) => change({ ...filters, to: e.target.value })}
        />
        <div className="sf-tools">
          <button
            onClick={() => {
              set('');
              change(reset);
            }}
          >
            Limpar
          </button>
          <button
            onClick={persist}
            disabled={!!filters.to && !!filters.from && filters.from > filters.to}
          >
            Salvar filtros
          </button>
        </div>
      </div>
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
                        r.pm ? '#bets?position=' + encodeURIComponent(r.id) : '#bets/edit/' + r.id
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
