import { Insights } from './central-insights.js';
import { ResponsiveTable } from './responsive-table.js';
import { useState } from 'react';
import {
  by,
  format,
  overlap,
  pct,
  rangeRows,
  shift,
  totals,
  channels,
  stamp,
} from './central-model.js';
import {
  Badge,
  Chart,
  Delta,
  Export,
  List,
  Performance,
  Summary,
  dayName,
  short,
  type Context,
} from './central-ui.js';
export function Risk({ rows, open, coin }: Context) {
  const [field, set] = useState<'name' | 'sport' | 'league' | 'game' | 'house' | 'source'>('name');
  const active = rows.filter((r) => r.open || !!r.held),
    multiple = overlap(active.filter((r) => r.open));
  const total = totals(active).held;
  const groups = by(active, (r) => (field === 'name' ? r.pm?.wallet || r.name : r[field]))
    .map(([id, list]) => ({ id, list, cost: totals(list).held }))
    .sort((a, b) => b.cost - a.cost);
  return (
    <>
      <section>
        <h2>Exposição · {format(total, coin)}</h2>
        <p>Custo ainda investido, incluindo frações após vendas parciais.</p>
        <div className="sf-tabs">
          {(
            [
              ['name', 'Tipster'],
              ['sport', 'Esporte'],
              ['league', 'Campeonato'],
              ['game', 'Jogo'],
              ['house', 'Casa'],
              ['source', 'Origem'],
            ] as const
          ).map(([k, t]) => (
            <button key={k} aria-pressed={field === k} onClick={() => set(k)}>
              {t}
            </button>
          ))}
        </div>
        {groups.map(({ id, list, cost }) => (
          <button key={id} className="sf-risk" onClick={() => open('Exposição', list)}>
            <span>
              {field === 'name' ? short(list[0]!.name) : field === 'game' ? list[0]!.event : id}
            </span>
            <progress max={total || 1} value={cost} />
            <span>{pct(total ? cost / total : null)}</span>
            <b>{format(cost, coin)}</b>
          </button>
        ))}
        {!groups.length && <p>Nenhuma entrada em aberto.</p>}
      </section>
      <section>
        <h2>Vários tipsters no mesmo evento · {multiple.length}</h2>
        <p>
          As exposições são brutas. Seleções diferentes no mesmo mercado podem estar em lados
          opostos.
        </p>
        {multiple.map((g) => (
          <button
            key={g.key}
            className="sf-line sf-record"
            onClick={() => open(g.list[0]!.event, g.list)}
          >
            <span>
              {g.list[0]!.event}
              <small>{g.list.length} entradas</small>
            </span>
            <b className={g.opposite ? 'sf-warn' : ''}>
              {g.opposite ? 'Lados diferentes' : 'Ver apostas'}
            </b>
          </button>
        ))}
      </section>
    </>
  );
}
export function Internal({ rows: all, open, coin, data, today }: Context) {
  const [q, search] = useState('');
  const [period, setPeriod] = useState('all');
  const [sport, setSport] = useState('');
  const [order, setOrder] = useState('net');
  const within = period === 'all' ? all : rangeRows(all, shift(today, 1 - Number(period)), today);
  const rows = sport ? within.filter((r) => r.sport === sport) : within;
  const comparePublic = coin === 'USD' && period === '30' && !sport;
  const groups = by(rows, (r) => r.pm?.wallet.toLowerCase() || r.bet?.tipsterId || 'none')
    .map(([id, list]) => {
      const name = list[0]!.name,
        m = totals(list),
        publicRow = data.ranking.data?.get(id);
      const pairs = list.filter((r) => r.pm?.signalOdd && r.odd);
      const diff = pairs.length
        ? pairs.reduce((n, r) => n + r.odd! - r.pm!.signalOdd!, 0) / pairs.length
        : null;
      const days = by(
        m.used.filter((r) => r.day),
        (r) => r.day,
      ).map(([, a]) => totals(a).net);
      const trend =
        days.length < 2
          ? '—'
          : days.at(-1)! > days.at(-2)!
            ? '↑'
            : days.at(-1)! < days.at(-2)!
              ? '↓'
              : '→';
      const grade =
        m.used.length < 10 || days.length < 2
          ? 'Amostra curta'
          : m.net <= 0
            ? 'Sem lucro'
            : m.dip > m.net
              ? 'Oscilante'
              : 'Positivo';
      return { id, list, name, m, publicRow, diff, days, grade, trend };
    })
    .filter((g) => (g.name + g.id).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => {
      if (order === 'count') return b.list.length - a.list.length;
      if (order === 'roi') return (b.m.roi ?? -Infinity) - (a.m.roi ?? -Infinity);
      return Number(!a.m.used.length) - Number(!b.m.used.length) || b.m.net - a.m.net;
    });
  return (
    <section>
      <div className="sf-line">
        <h2>Ranking interno</h2>
        <input
          type="search"
          placeholder="Tipster ou carteira"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="sf-tools">
        <select
          aria-label="Período dos jogos"
          value={period}
          onChange={(e) => setPeriod(e.target.value)}
        >
          <option value="all">Desde o início</option>
          <option value="1">Hoje</option>
          <option value="7">Últimos 7 dias</option>
          <option value="30">Últimos 30 dias</option>
          <option value="90">Últimos 90 dias</option>
        </select>
        <select
          aria-label="Esporte das entradas"
          value={sport}
          onChange={(e) => setSport(e.target.value)}
        >
          <option value="">Todos os esportes</option>
          {[...new Set(all.map((r) => r.sport))].sort().map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <select
          aria-label="Ordenar ranking"
          value={order}
          onChange={(e) => setOrder(e.target.value)}
        >
          <option value="net">Maior resultado</option>
          <option value="roi">Maior ROI</option>
          <option value="count">Mais entradas</option>
        </select>
        <a href="#central/tipsters">Minha carteira →</a>
      </div>
      <p>
        Perfis com entradas · Data do jogo.
        {coin === 'USD' &&
          ' O ROI público usa outra base e só é exibido nos últimos 30 dias sem filtro de esporte.'}
      </p>
      <details>
        <summary>Critérios de avaliação</summary>
        <p>
          ROI pessoal sobre o custo realizado, ROI público de 30 dias dos favoritos com histórico
          disponível. A diferença de odd compara execução e sinal. A queda mede a distância máxima
          entre pico e vale. A seta compara os dois últimos dias com resultado.
        </p>
        <p>
          Menos de dez resultados ou dois dias indicam amostra curta. Com amostra suficiente, o
          resultado é classificado como sem lucro, oscilante quando a queda excede o lucro ou
          positivo nos demais casos. É uma descrição do histórico.
        </p>
      </details>
      {comparePublic && data.ranking.isError && <p>ROI público indisponível.</p>}
      <div className="sf-scroll">
        <ResponsiveTable>
          <thead>
            <tr>
              {[
                'Tipster',
                'ROI pessoal',
                ...(comparePublic ? ['Público 30d'] : []),
                ...(coin === 'USD' ? ['Dif. odd', 'Taxas'] : []),
                'Maior queda',
                'Dias +',
                'Resultado',
              ].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id}>
                <td>
                  <button className="sf-name" onClick={() => open(g.name, g.list)}>
                    <Badge name={g.name} />
                    <span>
                      {short(g.name)}
                      <small>
                        {g.grade} · {g.list.length} entradas · {g.m.open} abertas ·{' '}
                        {g.list.length - g.m.open - g.m.residual} encerradas
                        {g.m.residual > 0 && ' · ' + g.m.residual + ' com saldo residual'}
                      </small>
                    </span>
                  </button>
                  <a
                    href={
                      '#central/tipsters?' +
                      (coin === 'USD' ? 'wallet' : 'id') +
                      '=' +
                      encodeURIComponent(g.id)
                    }
                  >
                    Ver perfil
                  </a>
                </td>
                <td>{pct(g.m.roi)}</td>
                {comparePublic && <td>{pct(g.publicRow?.metrics?.roi)}</td>}
                {coin === 'USD' && <td>{g.diff?.toFixed(3).replace('.', ',') ?? '—'}</td>}
                {coin === 'USD' && <td>{format(g.m.fees?.total, coin)}</td>}
                <td>{format(g.m.used.length ? g.m.dip : null, coin)}</td>
                <td>
                  {g.days.filter((d) => d > 0).length}/{g.days.length} {g.trend}
                </td>
                <td>
                  <Delta v={g.m.used.length ? g.m.net : null} coin={coin} />
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      </div>
      {!groups.length && <p>Sem resultados.</p>}
    </section>
  );
}
export function Origins({ rows, open, coin }: Context) {
  const groups = new Set([
    ...(coin === 'USD' ? channels.slice(0, 4) : channels.slice(4)),
    ...rows.map((r) => r.source),
  ]);
  return (
    <div className="sf-grid">
      {coin === 'USD' && (
        <p>
          As cópias da carteira aparecem em Bot automatizado. Para atribuir uma entrada a um canal,
          use Editar aposta e escolha a origem do sinal.
        </p>
      )}
      {[...groups].map((name) => {
        const list = rows.filter((x) => x.source === name),
          s = totals(list);
        return (
          <section key={name}>
            <div className="sf-line">
              <h2>{name}</h2>
              <small>{coin}</small>
            </div>
            {list.length ? (
              <>
                <button className="sf-money" onClick={() => open(name, list)}>
                  <Delta v={s.net} coin={coin} />
                </button>
                <Chart series={s.series} label={'Resultado · ' + name} />
                <Performance rows={list} coin={coin} />
                <p>
                  Volume {format(s.volume, coin)} · Taxas {format(s.fees?.total, coin)}
                </p>
              </>
            ) : (
              <p>Sem apostas atribuídas a esta origem.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
export function Reports({ rows, coin, today, open, detail, data }: Context) {
  const [day, pick] = useState(today),
    [from, setFrom] = useState(shift(today, -6)),
    [to, setTo] = useState(today),
    [start, setStart] = useState(shift(today, -13)),
    [end, setEnd] = useState(shift(today, -7));
  const [feedback, setFeedback] = useState('');
  const onDay = (all: Context['rows']) => rangeRows(all, day, day);
  const selected = onDay(rows),
    s = totals(selected);
  const best = by(selected, (r) => r.name)
    .map(([name, a]) => ({ name, a, v: totals(a).net }))
    .sort((a, b) => b.v - a.v);
  const balance = data.state?.real?.balances;
  const pending = data.messages?.filter((x) => ['unconfirmed', 'failed'].includes(x.state)).length;
  const message = [
    'StakeFrame · ' + dayName(day) + ' · ' + coin,
    'Data do jogo · Brasília',
    selected.length + ' entradas · ' + s.open + ' abertas',
    'Realizado ' + format(s.net, coin) + ' · ROI ' + pct(s.roi),
    'Taxas conhecidas ' + format(s.fees?.total, coin),
    ...best.slice(0, 5).map((g) => short(g.name) + ' · ' + format(g.v, coin)),
    ...(day === today && coin === 'USD' && !data.scope.blocked && balance
      ? ['Patrimônio ' + format(balance.portfolio) + ' em ' + stamp(balance.checkedAt)]
      : []),
    ...(day === today && coin === 'USD' && pending != null
      ? [pending + ' avisos recentes com falha ou sem confirmação.']
      : []),
  ].join('\n');
  const period = (
    a: string,
    b: string,
    change: (x: string) => void,
    until: (x: string) => void,
    i: string,
  ) => {
    const group = rangeRows(rows, a, b);
    return (
      <section>
        <h3>{i}</h3>
        <div className="sf-tools">
          <input
            type="date"
            aria-label={'De · ' + i}
            value={a}
            onChange={(e) => change(e.target.value)}
          />
          <input
            type="date"
            aria-label={'Até · ' + i}
            value={b}
            onChange={(e) => until(e.target.value)}
          />
        </div>
        {!a || !b || a > b ? (
          <p role="alert">Confira as datas do período.</p>
        ) : (
          <>
            <button className="sf-money" onClick={() => open(i, (all) => rangeRows(all, a, b))}>
              <Delta coin={coin} v={totals(group).net} />
            </button>
            <Performance rows={group} coin={coin} />
            <Chart series={totals(group).series} label={i} />
            <Export coin={coin} rows={group} />
          </>
        )}
      </section>
    );
  };
  return (
    <>
      <div className="sf-line">
        <h2>Comparar períodos</h2>
        <button
          onClick={() => {
            setEnd(shift(from, -1));
            setStart(shift(from, -Math.floor((Date.parse(to) - Date.parse(from)) / 86400000) - 1));
          }}
          disabled={!from || !to || from > to}
        >
          Período anterior
        </button>
      </div>
      <div className="sf-grid">
        {period(from, to, setFrom, setTo, 'Período A')}
        {period(start, end, setStart, setEnd, 'Período B')}
      </div>
      {from && to && from <= to && (
        <Insights rows={rangeRows(rows, from, to)} coin={coin} open={open} />
      )}
      {rows.some((row) => !row.day) && (
        <button onClick={() => open('Sem data de jogo', (all) => all.filter((r) => !r.day))}>
          {rows.filter((row) => !row.day).length} entradas sem data fora dos períodos · Conferir
        </button>
      )}
      <div className="sf-line">
        <h2>Relatório diário</h2>
        <input
          type="date"
          aria-label="Dia do relatório"
          value={day}
          onChange={(e) => {
            pick(e.target.value);
            setFeedback('');
          }}
        />
      </div>
      <Summary rows={selected} coin={coin} open={open} selectRows={onDay} />
      <div className="sf-grid">
        <section>
          <h3>Por tipster</h3>
          {best.map((g) => (
            <button key={g.name} className="sf-line sf-record" onClick={() => open(g.name, g.a)}>
              <span>{short(g.name)}</span>
              <Delta coin={coin} v={g.v} />
            </button>
          ))}
        </section>
        <section>
          <h3>Mensagem para Telegram</h3>
          <p className="sf-message">{message}</p>
          <div className="sf-tools">
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(message);
                  setFeedback('Resumo copiado.');
                } catch {
                  setFeedback('Selecione o texto para copiar.');
                }
              }}
            >
              Copiar resumo
            </button>
            <a href="#pm-telegram">Configurar avisos</a>
          </div>
          <small>{feedback}</small>
        </section>
      </div>
      <section>
        <div className="sf-line">
          <h2>Entradas do dia</h2>
          <Export rows={selected} coin={coin} />
        </div>
        <List rows={selected} detail={detail} />
      </section>
    </>
  );
}
