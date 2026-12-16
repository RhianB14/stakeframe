import { ResponsiveTable } from './responsive-table.js';
import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  specialtyFamilies,
  type SpecialtyStats,
  type TrialSpecialties,
  type TrialQuery,
} from '@stakeframe/shared';
import {
  trialRead,
  cash,
  signed,
  percent,
  numberBR,
  tone,
  stamp,
  downloadTable,
} from './trial-model.js';
import { Pager } from './trial-ranking.js';
import { useTrialField } from './trial-navigation.js';
import { Clock, Metrics, Duel, SpecialtyDetail, label, sample } from './trial-specialty-detail.js';
import './trial-specialties.css';

type Player = TrialSpecialties['rows'][number];
const metrics = {
  net: 'Lucro líquido',
  roi: 'ROI líquido',
  closed: 'Encerradas',
  fees: 'Taxas',
  drawdown: 'Menor queda',
};
type Metric = keyof typeof metrics;
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
function value(s: SpecialtyStats, key: Metric) {
  if (key === 'fees' || key === 'closed') return s[key];
  if (!s.closed) return null;
  return key === 'roi' ? (s.cost ? s.net / s.cost : null) : s[key];
}
function fmt(s: SpecialtyStats, key: Metric) {
  if (value(s, key) == null) return '—';
  if (key === 'roi') return percent(s.net, s.cost);
  if (key === 'net') return signed(s.net);
  return key === 'closed' ? numberBR(s.closed) : cash(s[key]);
}
function stats(p: Player, c: string) {
  return c ? p.cells.find((x) => x.category === c)?.stats : p.total;
}
const pageSize = 15;

function exportTable(rows: Player[], focus: string, d: TrialSpecialties, q: TrialQuery) {
  downloadTable('especialidades-stakeframe', [
    [
      'Início UTC',
      'Fim UTC',
      'Consulta UTC',
      'Lista',
      'Grupo',
      'Liga',
      'Mercado',
      'Carteira',
      'Tipster',
      'Modalidade',
      'Encerradas',
      'Abertas',
      'Líquido USD',
      'ROI %',
      'Custo encerrado USD',
      'Taxas USD',
      'Exposição USD',
      'Queda USD',
      'Dias ativos',
      'Dias pendentes',
      'Dias positivos',
      'Concentração %',
      'Amostra',
    ],
    ...rows.flatMap((p) =>
      p.cells
        .filter((c) => !focus || c.category === focus)
        .map(({ category, stats: s }) => [
          new Date(d.start).toISOString(),
          new Date(d.until).toISOString(),
          new Date(d.now).toISOString(),
          q.freeze,
          q.family,
          q.league,
          q.marketKind,
          p.wallet,
          p.name,
          category,
          s.closed,
          s.open,
          s.net,
          s.cost ? (100 * s.net) / s.cost : null,
          s.cost,
          s.fees,
          s.exposure,
          s.drawdown,
          s.days,
          s.pending,
          s.profitable,
          s.concentration === null ? null : s.concentration * 100,
          sample(s),
        ]),
    ),
  ]);
}
function Matrix({ d, q }: { d: TrialSpecialties; q: TrialQuery }) {
  const [search, setSearch] = useTrialField('specSearch', '');
  const [minimum, setMin] = useTrialField('specMin', 0);
  const [metric, setMetric] = useTrialField<Metric>('specMetric', 'net');
  const [requested, select] = useTrialField('specCategory', '');
  const [page, setPage] = useTrialField('specPage', 1);
  const [pick, setPick] = useState<{ wallet: string; category: string }>();
  const selected = d.categories.find((c) => c.category === requested);
  const focus = selected?.category ?? '';
  const totals = selected?.stats ?? d.total;
  const rows = useMemo(() => {
    const text = fold(search.trim());
    const found = d.rows.filter((p) => {
      const s = stats(p, focus);
      return s && s.closed >= minimum && (!text || fold(p.name + ' ' + p.wallet).includes(text));
    });
    return found.sort((a, b) => {
      const left = stats(a, focus)!,
        right = stats(b, focus)!;
      const x = value(left, metric),
        y = value(right, metric);
      return (
        Number(x === null) - Number(y === null) ||
        ((y ?? 0) - (x ?? 0)) * (metric === 'drawdown' ? -1 : 1) ||
        right.closed - left.closed ||
        a.wallet.localeCompare(b.wallet)
      );
    });
  }, [d, metric, minimum, focus, search]);
  const pages = Math.ceil(rows.length / pageSize),
    current = Math.min(page, Math.max(pages, 1));
  function reset() {
    setPage(1);
    setPick(undefined);
  }
  function choose(c: string) {
    select(c);
    reset();
  }
  const cols = d.categories;
  const duel = selected ?? d.categories.find((c) => c.duel);
  const columns = selected ? ['', selected.category] : ['', ...cols.map((x) => x.category)];
  return (
    <>
      <section className="sp-summary">
        <div className="sp-line">
          <h3>
            {focus || q.family || 'Todas as modalidades'}{' '}
            <span>· {numberBR(totals.open + totals.closed)} entradas</span>
          </h3>
          <small>Resultados das bancas individuais · US$</small>
        </div>
        <Metrics stats={totals} />
        <Clock stats={totals} />
      </section>
      {q.freeze && d.categories.length > 0 && (
        <div className="sp-line">
          <label>
            Modalidade da comparação
            <select value={duel?.category ?? ''} onChange={(e) => choose(e.target.value)}>
              {!duel && <option value="">Escolher</option>}
              {d.categories.map((c) => (
                <option key={c.category} value={c.category}>
                  {c.category}
                  {!c.duel ? ' · Sem listas' : ''}
                </option>
              ))}
            </select>
          </label>
          <small>O grupo geral usa os mesmos filtros de liga e mercado dos especialistas.</small>
        </div>
      )}
      {q.freeze &&
        (duel ? (
          <Duel column={duel} capital={d.capital} />
        ) : (
          <p className="sp-tip">
            Sem duas listas elegíveis neste recorte. Selecione outra data ou modalidade.
          </p>
        ))}
      <section className="sp-matrix">
        <div className="sp-line">
          <div>
            <h3>Desempenho por tipster</h3>
            <small>
              Selecione uma célula para abrir a ficha. Cada valor mostra também o número de
              encerradas.
            </small>
          </div>
          <button
            type="button"
            disabled={!rows.length}
            onClick={() => exportTable(rows, focus, d, q)}
          >
            Exportar CSV ↓
          </button>
        </div>
        <div className="sp-filters">
          <label>
            Buscar tipster
            <input
              type="search"
              placeholder="Nome ou carteira"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                reset();
              }}
            />
          </label>
          <label>
            Modalidade
            <select value={focus} onChange={(e) => choose(e.target.value)}>
              <option value="">Todas</option>
              {d.categories.map((c) => (
                <option key={c.category} value={c.category}>
                  {c.category}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ordenar por
            <select
              value={metric}
              onChange={(e) => {
                setMetric(e.target.value as Metric);
                reset();
              }}
            >
              {Object.entries(metrics).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mínimo de encerradas
            <select
              value={minimum}
              onChange={(e) => {
                setMin(Number(e.target.value));
                reset();
              }}
            >
              {[0, 20, 50, 100, 200].map((x) => (
                <option key={x} value={x}>
                  {x || 'Sem mínimo'}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="sp-line">
          <small>
            {numberBR(rows.length)} {rows.length === 1 ? 'perfil' : 'perfis'} · Ranking{' '}
            {focus || 'geral'} · A busca e o mínimo filtram apenas a tabela
          </small>
          {focus && (
            <button type="button" onClick={() => choose('')}>
              Ver todas as modalidades
            </button>
          )}
        </div>
        {rows.length ? (
          <div className="sp-scroll" role="region" aria-label="Matriz por modalidade" tabIndex={0}>
            <ResponsiveTable>
              <thead>
                <tr>
                  <th scope="col">Tipster</th>
                  {columns.map((c) => (
                    <th key={c} scope="col">
                      <button type="button" onClick={() => choose(c)} aria-pressed={c === focus}>
                        {c || 'Geral'}
                        {c === focus ? (metric === 'drawdown' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice((current - 1) * pageSize, current * pageSize).map((p, i) => {
                  const open = pick?.wallet === p.wallet && columns.includes(pick.category);
                  return (
                    <Fragment key={p.wallet}>
                      <tr>
                        <th scope="row">
                          <span>{(current - 1) * pageSize + i + 1}</span>{' '}
                          <b title={p.name}>{label(p.name)}</b>
                          <small>{sample(stats(p, focus)!)}</small>
                        </th>
                        {columns.map((c) => {
                          const s = stats(p, c);
                          const chosen = open && pick.category === c;
                          return (
                            <td key={c} data-empty={!s || undefined}>
                              {s ? (
                                <button
                                  type="button"
                                  className={
                                    'sp-cell ' +
                                    (metric === 'net' || metric === 'roi' ? tone(s.net) : '')
                                  }
                                  aria-label={
                                    label(p.name) + ' · ' + (c || 'Geral') + ' · ' + fmt(s, metric)
                                  }
                                  aria-expanded={!!chosen}
                                  onClick={() =>
                                    setPick(chosen ? undefined : { wallet: p.wallet, category: c })
                                  }
                                >
                                  <b>{fmt(s, metric)}</b>
                                  <small>
                                    {numberBR(s.closed)} enc.{s.open ? ' · ' + s.open + ' ab.' : ''}
                                  </small>
                                </button>
                              ) : (
                                <span>—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                      {open && (
                        <tr className="sp-expanded">
                          <td colSpan={columns.length + 1}>
                            <SpecialtyDetail
                              person={p}
                              category={pick.category}
                              close={() => setPick(undefined)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </ResponsiveTable>
          </div>
        ) : (
          <div className="tr-blank">
            Nenhum tipster neste recorte.{' '}
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setMin(0);
                choose('');
              }}
            >
              Limpar filtros da tabela
            </button>
          </div>
        )}
        <Pager
          page={current}
          pages={pages}
          select={(n) => {
            setPick(undefined);
            setPage(n);
          }}
        />
        <small>
          O ROI divide o líquido pelo custo das encerradas, com a taxa de entrada. O geral inclui
          todas as modalidades do recorte uma única vez. Uma posição sem resultado ainda não tem
          ROI.
        </small>
      </section>
    </>
  );
}

export default function Specialties({ owner }: { owner: string }) {
  const [filters, setFilters] = useTrialField<TrialQuery>('specFilters', {});
  const q: TrialQuery = { specialties: '1', ...filters };
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(owner, q, false),
    refetchOnWindowFocus: false,
  });
  const d = data?.specialties;
  function change(patch: TrialQuery) {
    setFilters({ ...filters, ...patch });
  }
  function options(items: string[] = [], selected = '') {
    return [...new Set([...items, selected])].filter(Boolean).map((x) => (
      <option key={x} value={x}>
        {x}
      </option>
    ));
  }
  return (
    <div className="sp-board">
      <div className="sp-line">
        <div>
          <h2>Especialidades</h2>
          <small>
            Modo teste ·{' '}
            {d
              ? 'Consulta de ' + stamp(d.now, true) + ' · Brasília'
              : 'Resultados por modalidade e mercado'}
          </small>
        </div>
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? 'Consultando…' : 'Atualizar'}
        </button>
      </div>
      <div className="sp-controls">
        <div className="sp-families" role="group" aria-label="Grupo de mercados">
          {(['', ...specialtyFamilies] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={(filters.family ?? '') === f}
              onClick={() =>
                change({ family: f || undefined, league: undefined, marketKind: undefined })
              }
            >
              {f || 'Todos'}
            </button>
          ))}
        </div>
        <div className="sp-filters">
          <label>
            Período
            <select
              value={q.freeze ?? ''}
              onChange={(e) =>
                change({
                  freeze: e.target.value || undefined,
                  extend: undefined,
                  revised: undefined,
                  verified: undefined,
                })
              }
            >
              <option value="">Sessão inteira</option>
              {[...new Set([...(d?.dates ?? []), q.freeze])].map(
                (s) =>
                  s && (
                    <option key={s} value={s}>
                      Lista de {s.split('-').reverse().join('/')}
                    </option>
                  ),
              )}
            </select>
          </label>
          <label>
            Liga
            <select
              value={q.league ?? ''}
              onChange={(e) => change({ league: e.target.value || undefined })}
            >
              <option value="">Todas as ligas</option>
              {options(d?.leagues, q.league)}
            </select>
          </label>
          <label>
            Tipo de mercado
            <select
              value={q.marketKind ?? ''}
              onChange={(e) => change({ marketKind: e.target.value || undefined })}
            >
              <option value="">Todos os mercados</option>
              {options(d?.markets, q.marketKind)}
            </select>
          </label>
          {q.freeze ? (
            <label>
              Janela de entradas
              <select
                value={q.extend ?? ''}
                onChange={(e) => change({ extend: e.target.value ? '1' : undefined })}
              >
                <option value="">7 dias</option>
                <option value="1">11 dias</option>
              </select>
            </label>
          ) : (
            <button
              type="button"
              disabled={!d?.dates.length}
              onClick={() => change({ freeze: d?.dates[0] })}
            >
              Comparar listas →
            </button>
          )}
        </div>
        {q.freeze && (
          <div className="sp-line">
            <label>
              <input
                type="checkbox"
                checked={!!q.verified}
                onChange={(e) => change({ verified: e.target.checked ? '1' : undefined })}
              />{' '}
              Exigir livro na comparação
            </label>
            <label>
              <input
                type="checkbox"
                checked={!!q.revised}
                onChange={(e) => change({ revised: e.target.checked ? '1' : undefined })}
              />{' '}
              Incluir liquidações posteriores
            </label>
            <button type="button" onClick={() => setFilters({})}>
              Voltar à sessão
            </button>
          </div>
        )}
        {d && (
          <small>
            {stamp(d.start)} – {stamp(d.until)}
            {q.freeze
              ? ' · ' + d.excluded + ' entradas anteriores ao corte excluídas antes dos filtros.'
              : ' ·'}{' '}
            CLUTCH tem uma análise separada.
          </small>
        )}
      </div>
      {error && (
        <p role="alert">
          Falha ao carregar especialidades. {d ? 'Exibindo a última consulta.' : 'Tente atualizar.'}
        </p>
      )}
      {!d && !error && (
        <p role="status">
          {isFetching
            ? 'Conferindo as entradas…'
            : q.freeze
              ? 'Lista indisponível. Volte à sessão ou escolha outro período.'
              : 'Nenhuma sessão de teste disponível.'}
        </p>
      )}
      {d?.legacyLists && (
        <p className="sp-tip">
          Esta lista usa as categorias originais do bot. Na data do corte, mercados futuros e outras
          criptos ainda não tinham listas próprias. Os participantes foram preservados.
        </p>
      )}
      {d?.drift && (
        <p className="sp-tip">
          As regras ou participantes mudaram desde a captura. Confira as diferenças em Validação.
        </p>
      )}
      {d && <Matrix d={d} q={q} />}
    </div>
  );
}
