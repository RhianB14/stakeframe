import { useTrialField } from './trial-navigation.js';
import type { TrialReport } from '@stakeframe/shared';
import { Badge } from './central-ui.js';
import { shortTipster } from './polymarket-paper-engine.js';
import {
  cash,
  count,
  downloadTable,
  emptyStat,
  groups,
  linkTo,
  numberBR,
  percent,
  ranked,
  ratio,
  signed,
  sortOptions,
  stamp,
  tone,
  type Row,
  type Sort,
} from './trial-model.js';

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
export function Ranking({
  report,
  category,
  capital,
}: {
  report: TrialReport;
  category: string;
  capital: number;
}) {
  const [search, setSearch] = useTrialField('rank.' + category + '.search', '');
  const [group, setGroup] = useTrialField('rank.' + category + '.group', '');
  const [minimum, setMinimum] = useTrialField('rank.' + category + '.minimum', 'active');
  const [sort, setSort] = useTrialField<Sort>('rank.' + category + '.sort', 'net');
  const [asc, setAsc] = useTrialField('rank.' + category + '.asc', false);
  const [page, setPage] = useTrialField('rank.' + category + '.page', 1);
  const size = 25;
  const people = new Map(report.members?.map((m) => [m.wallet, m]));
  const rows: Row[] = report.results
    .filter((r) => count(r) > 0)
    .map((r) => ({ ...r, groups: people.get(r.wallet)?.groups ?? [] }));
  const known = new Set(rows.map((r) => r.wallet));
  if (
    minimum === 'recovered' ||
    (!category &&
      (minimum === 'all' || minimum === 'none' || (search.trim() && minimum === 'active')))
  ) {
    for (const m of people.values())
      if (!known.has(m.wallet) && (!category || m.recovery))
        rows.push({ ...emptyStat(), ...m, cash: m.recovery?.cash ?? capital });
  }
  const q = fold(search.trim());
  const list = ranked(
    rows.filter(
      (r) =>
        (minimum !== 'recovered' || people.get(r.wallet)?.recovery) &&
        (!group || r.groups.includes(group)) &&
        (!q || fold(r.name + ' ' + r.wallet).includes(q)) &&
        (minimum === 'none' ? count(r) === 0 : r.closed >= (Number(minimum) || 0)),
    ),
    sort,
    asc,
  );
  const pages = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(page, pages);
  const from = (current - 1) * size;
  function exportRanking() {
    downloadTable('teste-ranking', [
      [
        'Tipster',
        'Carteira',
        'Grupo',
        'Categoria',
        'Entradas',
        'Abertas',
        'Encerradas',
        'Positivas',
        'Negativas',
        'Acerto %',
        'Volume USD',
        'Taxas USD',
        'Custo extra por cota em centavos',
        'Atraso médio em segundos',
        'Líquido USD',
        'ROI %',
        'Custo inicial das abertas USD',
        'Saldo livre global USD',
        'Última entrada BRT',
        'Sinais recuperados',
        'Recuperados com entrada',
        'Recuperados descartados',
      ],
      ...list.map((r) => [
        r.name,
        r.wallet,
        r.groups.map((g) => groups[g]).join(', '),
        category || 'Todas',
        count(r),
        r.open,
        r.closed,
        r.wins,
        r.losses,
        ratio(r.wins, r.closed),
        r.invested,
        r.fees,
        r.copyCount ? (r.copyCost ?? 0) / r.copyCount : null,
        r.copyCount ? (r.delaySum ?? 0) / r.copyCount : null,
        r.net,
        ratio(r.net, r.cost),
        r.exposure,
        r.cash,
        r.last ? stamp(r.last, true) : '',
        report.coverage ? (people.get(r.wallet)?.recovery?.signals ?? 0) : null,
        report.coverage ? (people.get(r.wallet)?.recovery?.entered ?? 0) : null,
        report.coverage ? (people.get(r.wallet)?.recovery?.skipped ?? 0) : null,
      ]),
    ]);
  }
  const head = (field: Sort, label: string) => (
    <th aria-sort={sort === field ? (asc ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => {
          setPage(1);
          setSort(field);
          setAsc(sort === field && !asc);
        }}
      >
        {label} {sort === field ? (asc ? '↑' : '↓') : ''}
      </button>
    </th>
  );
  return (
    <div className="tr-ranking">
      <div className="tr-toolbar" onChange={() => setPage(1)}>
        <input
          aria-label="Buscar tipster ou carteira"
          type="search"
          placeholder="Buscar tipster ou carteira"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Grupo de origem"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
        >
          <option value="">Todos os grupos</option>
          {Object.entries(groups).map(([k, name]) => (
            <option value={k} key={k}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Amostra por tipster"
          value={minimum}
          onChange={(e) => setMinimum(e.target.value)}
        >
          <option value="active">
            {search.trim() && !category ? 'Todas as amostras' : 'Com entradas'}
          </option>
          {!category && (
            <>
              <option value="all">Todos os perfis</option>
              <option value="none">Sem entradas</option>
            </>
          )}
          {report.coverage && <option value="recovered">Com sinais recuperados</option>}
          {[1, 10, 30, 50, 100].map((n) => (
            <option value={n} key={n}>
              {n}+ encerradas
            </option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as Sort);
            setAsc(false);
          }}
          aria-label="Ordenar tipsters"
        >
          {Object.entries(sortOptions).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={exportRanking}
          disabled={!list.length}
          aria-label="Exportar ranking filtrado em CSV"
        >
          ↓ CSV
        </button>
      </div>
      <div className="tr-line tr-note">
        <button
          className="tr-direction"
          type="button"
          aria-label={asc ? 'Mudar para ordem decrescente' : 'Mudar para ordem crescente'}
          onClick={() => {
            setPage(1);
            setAsc(!asc);
          }}
        >
          {asc ? '↑ Crescente' : '↓ Decrescente'}
        </button>
        <small>{numberBR(list.length)} perfis · Selecione um tipster para auditar</small>
        <small>Saldo livre da carteira inteira · valores em US$</small>
      </div>
      {list.length ? (
        <div className="tr-scroll">
          <table className="tr-table">
            <thead>
              <tr>
                <th>Tipster</th>
                {head('count', 'Entradas')}
                {head('open', 'Abertas')}
                {head('closed', 'Encerradas')}
                {head('wins', 'Acerto')}
                {head('fees', 'Taxas')}
                {head('drag', 'Custo extra')}
                {head('delay', 'Atraso')}
                {head('exposure', 'Custo aberto')}
                {head('cash', 'Saldo livre')}
                {head('net', 'Líquido')}
                {head('roi', 'ROI')}
                <th aria-label="Abrir ficha" />
              </tr>
            </thead>
            <tbody>
              {list.slice(from, from + size).map((r, i) => (
                <tr key={r.wallet}>
                  <td>
                    <a href={linkTo(r.wallet, category)} title={r.name + ' · ' + r.wallet}>
                      <span className="tr-rank">{from + i + 1}</span>
                      <Badge name={r.name} />
                      <span>
                        <b>{shortTipster(r.name)}</b>
                        {people.get(r.wallet)?.recovery && (
                          <small
                            className="tr-late"
                            title="Sinais encontrados na releitura. Confira o impacto na ficha do tipster."
                          >
                            Revisar · {numberBR(people.get(r.wallet)!.recovery!.signals)} na
                            releitura
                          </small>
                        )}
                        <small>
                          {r.groups.length
                            ? r.groups.map((g) => groups[g] ?? g).join(' · ')
                            : r.wallet.slice(0, 8) + '…' + r.wallet.slice(-4)}
                        </small>
                      </span>
                    </a>
                  </td>
                  <td data-label="Entradas">{count(r)}</td>
                  <td data-label="Abertas">{r.open}</td>
                  <td data-label="Encerradas">{r.closed}</td>
                  <td data-label="Acerto">
                    <span>{percent(r.wins, r.closed)}</span>
                  </td>
                  <td data-label="Taxas">{cash(r.fees)}</td>
                  <td
                    data-label="Custo extra"
                    title="Diferença média por cota em relação ao sinal, com a taxa de entrada"
                  >
                    {r.copyCount
                      ? numberBR(Number(((r.copyCost ?? 0) / r.copyCount).toFixed(3))) + '¢'
                      : '—'}
                  </td>
                  <td data-label="Atraso">
                    {r.copyCount
                      ? numberBR(Number(((r.delaySum ?? 0) / r.copyCount).toFixed(1))) + ' s'
                      : '—'}
                  </td>
                  <td data-label="Custo aberto">{r.exposure == null ? '—' : cash(r.exposure)}</td>
                  <td data-label="Saldo livre">{cash(r.cash)}</td>
                  <td data-label="Líquido">
                    <b className={tone(r.net)}>{r.closed ? signed(r.net) : '—'}</b>
                  </td>
                  <td data-label="ROI" className={tone(r.net)}>
                    {percent(r.net, r.cost)}
                  </td>
                  <td>
                    <a
                      aria-label={'Auditar ' + shortTipster(r.name)}
                      href={linkTo(r.wallet, category)}
                    >
                      ›
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="tr-blank">
          Nenhum perfil neste filtro.
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setGroup('');
              setMinimum('active');
              setPage(1);
            }}
          >
            Limpar filtros do ranking
          </button>
        </div>
      )}
      <Pager page={current} pages={pages} select={setPage} />
    </div>
  );
}
export function Pager({
  page,
  pages,
  select,
}: {
  page: number;
  pages: number;
  select: (n: number) => void;
}) {
  return pages < 2 && page === 1 ? null : (
    <div className="tr-pages">
      <button type="button" disabled={page <= 1} onClick={() => select(page - 1)}>
        ‹ Anterior
      </button>
      <span>
        Página {page} de {Math.max(page, pages)}
      </span>
      <button type="button" disabled={page >= pages} onClick={() => select(page + 1)}>
        Próxima ›
      </button>
    </div>
  );
}
