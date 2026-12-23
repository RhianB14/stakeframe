import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { polymarketFavoritesResponseSchema } from '@stakeframe/shared';
import { request } from './api.js';
import { searchKey } from './central-more.js';
import { by, entryStatus, format, pct, type Currency, type Entry } from './central-model.js';
import {
  Badge,
  Chart,
  Delta,
  Export,
  Sheet,
  eventLabel,
  short,
  type Context,
} from './central-ui.js';
import {
  buildTipsters,
  orderTipsters,
  personalChange,
  periods,
  sportScope,
  summarizeTipster,
  type Period,
  type Tipster,
  type Stat,
} from './central-tipster-model.js';
import { copySettingsHref } from './polymarket-favorite-actions.js';
import { rememberProfileOrigin } from './central-tipster-links.js';
import { useSavedFilter } from './saved-filter.js';
import './central-tipsters.css';

const elapsedLabel = (period: Period) => periods.find(([key]) => key === period)?.[1];
const count = (n: number, label: string, plural = label + 's') =>
  n + ' ' + (n === 1 ? label : plural);
const oddDelta = (v: number | null) =>
  v === null
    ? '—'
    : v.toLocaleString('pt-BR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 3,
        signDisplay: 'exceptZero',
      });
const walletMode = (coin: Currency) => coin === 'USD';
const profileLink = (coin: Currency, id: string) =>
  '#central/tipsters?' + (walletMode(coin) ? 'wallet' : 'id') + '=' + encodeURIComponent(id);

function Status({ person }: { person: Tipster }) {
  const f = person.favorite;
  if (!f) return <small>Fora dos favoritos</small>;
  return (
    <small>
      <span className={f.tipsPaused ? '' : 'sf-gain'}>
        {f.tipsPaused ? 'Cópia pausada' : 'Em cópia'}
      </span>{' '}
      · {sportScope(f)}
    </small>
  );
}

function Measures({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="sf-tp-metrics">
      {items.map(([label, value]) => (
        <div key={label}>
          <small>{label}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function Stats({ stats: s, coin }: { stats: Stat; coin: Currency }) {
  return (
    <dl>
      <div>
        <dt>Entradas</dt>
        <dd>{s.rows.length}</dd>
      </div>
      <div>
        <dt>Em aberto</dt>
        <dd>{s.open}</dd>
      </div>
      <div>
        <dt>Encerradas</dt>
        <dd>{s.settled}</dd>
      </div>
      {walletMode(coin) && (
        <div>
          <dt>Saldo residual</dt>
          <dd>{s.residual}</dd>
        </div>
      )}
      <div>
        <dt>Volume{s.missing ? ' parcial' : ''}</dt>
        <dd>{format(s.rows.length ? s.volume : null, coin)}</dd>
      </div>
      <div>
        <dt>Custo restante</dt>
        <dd>{format(s.missing ? null : s.held, coin)}</dd>
      </div>
      {walletMode(coin) && (
        <>
          <div>
            <dt>Taxas {s.fees?.pending ? 'parciais' : 'incluídas'}</dt>
            <dd>{format(s.fees?.total, coin)}</dd>
          </div>
          <div>
            <dt>Diferença de odd</dt>
            <dd>{oddDelta(s.diff)}</dd>
          </div>
        </>
      )}
      <div>
        <dt>Acerto</dt>
        <dd>{pct(s.hit)}</dd>
      </div>
      <div>
        <dt>Dias positivos</dt>
        <dd>{s.days ? s.positive + ' de ' + s.days : '—'}</dd>
      </div>
      <div>
        <dt>Maior queda</dt>
        <dd>{format(s.used.length ? s.dip : null, coin)}</dd>
      </div>
      <div>
        <dt>Vitórias seguidas · máx.</dt>
        <dd>{s.settled ? s.winRun : '—'}</dd>
      </div>
      <div>
        <dt>Derrotas seguidas · máx.</dt>
        <dd>{s.settled ? s.lossRun : '—'}</dd>
      </div>
    </dl>
  );
}

function Trend({ stats: s, name }: { stats: Stat; name: string }) {
  return s.used.length ? (
    <div className={'sf-tp-trend ' + (s.net < 0 ? 'sf-loss' : 'sf-gain')}>
      <Chart series={s.series} label={'Evolução do realizado · ' + name} />
    </div>
  ) : (
    <small>Sem resultado realizado</small>
  );
}

function Comparison({
  items,
  coin,
  close,
  scope,
}: {
  items: Tipster[];
  coin: Currency;
  close: () => void;
  scope: string;
}) {
  return (
    <Sheet big title="Comparar minha carteira" close={close}>
      <p>
        {scope} · Data do evento · {coin} · Mesmos filtros para todos
      </p>
      <div className="sf-tp-compare">
        {items.map(({ id, name, stats }) => (
          <article key={id}>
            <h3 title={id}>{short(name)}</h3>
            {walletMode(coin) && <small>{short(id)}</small>}
            <strong>
              <Delta v={stats.realized} coin={coin} />
            </strong>{' '}
            · ROI {pct(stats.roi)}
            <Trend stats={stats} name={name} />
            <Stats stats={stats} coin={coin} />
          </article>
        ))}
      </div>
      <p>
        Curvas por entrada com escalas individuais. O ROI considera o custo realizado. A diferença
        de odd é a média da odd executada menos a do sinal, onde ambas estão disponíveis.
      </p>
    </Sheet>
  );
}

function History({ rows, ctx }: { rows: Entry[]; ctx: Context }) {
  const [status, change] = useState('');
  const [limit, expand] = useState(15);
  const shown = rows.filter((r) => !status || entryStatus(r) === status);
  return (
    <section aria-label="Histórico pessoal">
      <div className="sf-line">
        <h2>Entradas · {shown.length}</h2>
        <select
          aria-label="Situação das entradas"
          value={status}
          onChange={(e) => {
            change(e.target.value);
            expand(15);
          }}
        >
          <option value="">Todas</option>
          <option value="Aberta">Abertas</option>
          <option value="Encerrada">Encerradas</option>
          {walletMode(ctx.coin) && <option value="Saldo residual">Saldo residual</option>}
        </select>
      </div>
      {shown.slice(0, limit).map((r) => (
        <button className="sf-entry sf-tp-entry" key={r.id} onClick={() => ctx.detail(r)}>
          <span>
            {r.event} · {r.choice}
            <small>
              {eventLabel(r)} · {short(r.name)} · {r.sport} · {r.house}
              {r.archived ? ' · Arquivada' : ''}
            </small>
            <small>{r.pm ? 'Ordem ' + short(r.id) : 'Bilhete #' + r.bet?.ticketNumber}</small>
          </span>
          <span>
            {format(r.cost, ctx.coin)}
            <small>Odd {r.odd?.toFixed(2).replace('.', ',') ?? '—'}</small>
          </span>
          <span>
            <Delta v={r.net} coin={ctx.coin} />
            <small>{entryStatus(r)}</small>
          </span>
        </button>
      ))}
      {!shown.length && <p>Nenhuma entrada nesta seleção.</p>}
      {limit < shown.length && (
        <button onClick={() => expand(limit + 30)}>Ver mais entradas</button>
      )}
      {shown.length > 0 && <Export rows={shown} coin={ctx.coin} />}
    </section>
  );
}

function PeriodChange({
  person,
  period,
  sport,
  ctx,
}: {
  person: Tipster;
  period: Period;
  sport: string;
  ctx: Context;
}) {
  const { length, current, previous, change, short } = personalChange(
    person.all,
    period,
    ctx.today,
    sport,
  );
  const date = (day: string) => day.split('-').reverse().join('/');
  const difference = change === null ? null : Math.round(change * 10) / 10 || 0;
  return (
    <section aria-label="Comparação temporal">
      <div className="sf-line">
        <h2>ROI das encerradas · {length === 1 ? 'Hoje e ontem' : length + ' dias por período'}</h2>
        <strong className={short || !difference ? '' : difference < 0 ? 'sf-loss' : 'sf-gain'}>
          {difference === null
            ? 'Sem base para comparar'
            : difference === 0
              ? 'Sem variação'
              : (difference < 0 ? 'Queda de ' : 'Alta de ') +
                Math.abs(difference).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) +
                ' p.p.'}
        </strong>
      </div>
      <div className="sf-tp-windows">
        {[previous, current].map(({ start, end, stats }) => (
          <div key={start}>
            <small>
              {date(start)}
              {end !== start ? ' – ' + date(end) : ''}
            </small>
            <strong>{pct(stats.roi)}</strong> · <Delta v={stats.realized} coin={ctx.coin} />
            <small>
              {count(stats.settled, 'entrada')} · {count(stats.days, 'dia')} com resultado
            </small>
          </div>
        ))}
      </div>
      <small>
        {short && 'Amostra curta em pelo menos um período. '}
        {sport || 'Todos os esportes'} · Pela data do evento. O dia de hoje ainda está em andamento.
      </small>
    </section>
  );
}

function Profile({
  person,
  ctx,
  scope,
  sport,
  setSport,
  back,
  period,
}: {
  person: Tipster;
  ctx: Context;
  scope: string;
  sport: string;
  setSport: (name: string) => void;
  back: string;
  period: Period;
}) {
  const { id, name, favorite, stats: s } = person;
  const coin = ctx.coin;
  const pm = walletMode(coin);
  const publicRow = ctx.data.ranking.data?.get(id);
  const sports = by(person.window, (r) => r.sport)
    .map(([name, list]) => ({ name, stats: summarizeTipster(list) }))
    .sort((a, b) => b.stats.rows.length - a.stats.rows.length);
  return (
    <>
      <section>
        <div className="sf-line">
          <div className="sf-tp-identity">
            <Badge name={name} />
            <div>
              <h2>{short(name)}</h2>
              {pm && (
                <>
                  <small title={id}>{short(id)}</small>
                  <Status person={person} />
                </>
              )}
            </div>
          </div>
          <a href={back}>← Minha carteira</a>
        </div>
        {pm && (
          <div className="sf-tools">
            {favorite && <a href={copySettingsHref(id)}>Editar cópia e esportes</a>}
            <a onClick={rememberProfileOrigin} href={'#/polymarket/tipster/' + id}>
              Perfil público ↗
            </a>
            {ctx.data.state?.settings.paperUniverse && (
              <a href={'#pm-bot-results?tipster=' + id}>Abrir histórico no modo Teste</a>
            )}
          </div>
        )}
        <Measures
          items={[
            ['Entradas', s.rows.length],
            ['Abertas', s.open],
            ['Encerradas', s.settled],
            ['Realizado', <Delta v={s.realized} coin={coin} />],
            ['ROI pessoal', pct(s.roi)],
          ]}
        />
        {s.residual > 0 && (
          <p>
            {count(s.residual, 'entrada')} com saldo residual. As vendas parciais entram no
            realizado.
          </p>
        )}
        {!s.rows.length && (
          <p>
            {person.all.length
              ? 'Nenhuma entrada corresponde aos filtros.'
              : 'Nenhuma entrada registrada neste perfil.'}
          </p>
        )}
      </section>
      <div className="sf-grid">
        <section>
          <h2>Evolução pessoal</h2>
          <p>{scope} · Resultado acumulado por entrada na ordem dos jogos.</p>
          <Trend stats={s} name={name} />
          {pm && (
            <p>
              ROI público · 30 dias · Todos os esportes · {pct(publicRow?.metrics?.roi)}
              {publicRow?.coverage && publicRow.coverage !== 'complete'
                ? ' · Histórico incompleto'
                : ''}
              {(period !== '30' || sport) && ' · Período ou esporte diferente do filtro pessoal.'}
            </p>
          )}
          {pm && (
            <small>
              Diferença de odd = odd executada menos a do sinal, em média. As taxas conhecidas já
              estão descontadas.
            </small>
          )}
        </section>
        <section>
          <h2>Indicadores</h2>
          <Stats stats={s} coin={coin} />
        </section>
      </div>
      {person.all.length > 0 && (
        <PeriodChange person={person} period={period} sport={sport} ctx={ctx} />
      )}
      {sports.length > 0 && (
        <section>
          <div className="sf-line">
            <h2>Por esporte</h2>
            <small>{elapsedLabel(period)} · Todos os esportes do perfil</small>
          </div>
          {sports.map(({ name: label, stats }) => (
            <button
              type="button"
              key={label}
              className="sf-tp-sport"
              aria-pressed={sport === label}
              onClick={() => setSport(sport === label ? '' : label)}
            >
              <span>
                {label}
                <small>
                  {count(stats.rows.length, 'entrada')} · {count(stats.settled, 'encerrada')}
                </small>
              </span>
              <span>ROI {pct(stats.roi)}</span>
              <Delta v={stats.realized} coin={coin} />
            </button>
          ))}
        </section>
      )}
      <History key={scope} rows={s.rows} ctx={ctx} />
    </>
  );
}
type FilterState = {
  period: Period;
  sport: string;
  group: string;
  activity: string;
  search: string;
  order: string;
};
const initial: FilterState = {
  period: 'all',
  sport: '',
  group: 'favorites',
  activity: '',
  search: '',
  order: 'net',
};
function portfolioMatches(t: Tipster, f: FilterState, pm: boolean) {
  if (pm) {
    if (f.group === 'favorites' && !t.favorite) return false;
    if (f.group === 'copy' && (!t.favorite || t.favorite.tipsPaused)) return false;
    if (f.group === 'paused' && !t.favorite?.tipsPaused) return false;
    if (f.group === 'past' && t.favorite) return false;
  }
  if (f.activity === 'open' && !t.stats.open) return false;
  if (f.activity === 'used' && !t.stats.rows.length) return false;
  if (f.activity === 'empty' && t.stats.rows.length) return false;
  if (f.sport && f.activity !== 'empty' && !t.stats.rows.length) return false;
  const term = searchKey(f.search.trim());
  return (
    !term ||
    searchKey([t.id, t.name, short(t.id), ...t.all.map((r) => r.name)].join(' ')).includes(term)
  );
}

export function MyTipsters({ ctx, owner }: { ctx: Context; owner: string }) {
  const { coin, data, rows, today } = ctx;
  const pm = walletMode(coin);
  const key = [
    'tipsters',
    owner,
    coin,
    pm ? (data.scope.wallet ?? '') : '',
    pm ? data.scope.from : '',
  ].join('.');
  const [f, change] = useSavedFilter<FilterState>(key, initial);
  const [ids, select] = useSavedFilter<string>(key + '.compare', '');
  const [show, compare] = useState(false);
  const [limit, more] = useState(40);
  const filters = (patch: Partial<FilterState>) => {
    change({ ...f, ...patch });
    more(40);
  };
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema, { signal }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    staleTime: 30000,
    retry: 1,
    enabled: pm,
  });
  const roster = useMemo(
    () =>
      buildTipsters(rows, pm ? (favorites.data?.favorites ?? []) : [], f.period, today, f.sport),
    [rows, pm, favorites.data, f.period, today, f.sport],
  );
  const sports = useMemo(
    () => [...new Set(rows.map((r) => r.sport))].sort((a, b) => a.localeCompare(b, 'pt-BR')),
    [rows],
  );
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const id = params.get(pm ? 'wallet' : 'id')?.toLowerCase();
  const person = roster.find((t) => t.id === id);
  const list = roster
    .filter((t) => portfolioMatches(t, f, pm))
    .sort((a, b) => orderTipsters(a, b, f.order));
  const selected = ids
    .split(',')
    .flatMap((x) => roster.find((t) => t.id === x) ?? [])
    .slice(0, 4);
  const selectedIds = selected.map((t) => t.id);
  const toggle = (id: string) =>
    select(
      (selectedIds.includes(id)
        ? selectedIds.filter((x) => x !== id)
        : [...selectedIds, id].slice(0, 4)
      ).join(','),
    );
  const scope = elapsedLabel(f.period) + ' · ' + (f.sport || 'Todos os esportes');
  const back = '#central/tipsters';
  const stats = summarizeTipster(list.flatMap((t) => t.stats.rows));
  if (params.has(pm ? 'id' : 'wallet')) {
    const currency = pm ? 'BRL' : 'USD';
    return (
      <div className="sf-alert">
        Este perfil pertence à outra banca.{' '}
        <button onClick={() => ctx.save({ currency })}>
          Ver carteira {pm ? 'das outras casas' : 'da Polymarket'} · {currency}
        </button>{' '}
        <a href={back}>Voltar à minha carteira</a>
      </div>
    );
  }
  if (pm && favorites.isPending)
    return (
      <div className="sf-loading" role="status">
        Carregando minha carteira…
      </div>
    );
  if (pm && !favorites.data)
    return (
      <div className="sf-alert" role="alert">
        Não foi possível carregar os favoritos.{' '}
        <button onClick={() => void favorites.refetch()}>Tentar novamente</button>
      </div>
    );
  return (
    <div className="sf-tp">
      {pm && favorites.isError && (
        <div role="alert" className="sf-alert">
          Não foi possível atualizar os favoritos.{' '}
          <button onClick={() => void favorites.refetch()}>Atualizar</button>
        </div>
      )}
      <div className="sf-line">
        <div className="sf-tools">
          <select
            aria-label="Período dos jogos"
            value={f.period}
            onChange={(e) => filters({ period: e.target.value as Period })}
          >
            {periods.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Esporte das entradas"
            value={f.sport}
            onChange={(e) => filters({ sport: e.target.value })}
          >
            <option value="">Todos os esportes</option>
            {f.sport && !sports.includes(f.sport) && <option value={f.sport}>{f.sport}</option>}
            {sports.map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
          <button onClick={() => filters(initial)}>Limpar filtros</button>
        </div>
        {pm && !id && <a href="#pm-favorites">Gerenciar favoritos →</a>}
      </div>
      {id ? (
        person ? (
          <Profile
            person={person}
            ctx={ctx}
            scope={scope}
            sport={f.sport}
            setSport={(sport) => filters({ sport })}
            period={f.period}
            back={back}
          />
        ) : (
          <div className="sf-alert">
            Este perfil não aparece na sua carteira ou no histórico desta banca.{' '}
            <a href={back}>Ver minha carteira</a>
          </div>
        )
      ) : (
        <>
          <Measures
            items={[
              [pm ? 'Tipsters na seleção' : 'Tipsters', list.length],
              ['Entradas', stats.rows.length],
              ['Em aberto', stats.open],
              ['Encerradas', stats.settled],
              ['Realizado', <Delta v={stats.realized} coin={coin} />],
            ]}
          />
          <section aria-label="Desempenho dos tipsters">
            <div className="sf-line">
              <h2>Desempenho pessoal</h2>
              <small>
                {pm ? count(favorites.data!.favorites.length, 'favorito') + ' · ' : ''}Por data do
                jogo
              </small>
            </div>
            <div className="sf-tools sf-tp-filters">
              <input
                type="search"
                aria-label="Pesquisar tipster"
                placeholder={pm ? 'Nome ou carteira' : 'Nome do tipster'}
                value={f.search}
                onChange={(e) => filters({ search: e.target.value })}
              />
              {pm && (
                <select
                  aria-label="Vínculo do tipster"
                  value={f.group}
                  onChange={(e) => filters({ group: e.target.value })}
                >
                  <option value="favorites">Meus favoritos</option>
                  <option value="copy">Em cópia</option>
                  <option value="paused">Pausados</option>
                  <option value="past">Fora dos favoritos</option>
                  <option value="all">Todos os perfis</option>
                </select>
              )}
              <select
                aria-label="Atividade do tipster"
                value={f.activity}
                onChange={(e) => filters({ activity: e.target.value })}
              >
                <option value="">Toda atividade</option>
                <option value="used">Com entradas</option>
                <option value="open">Com abertas</option>
                <option value="empty">Sem entradas</option>
              </select>
              <select
                aria-label="Ordenar tipsters"
                value={f.order}
                onChange={(e) => filters({ order: e.target.value })}
              >
                <option value="net">Maior resultado</option>
                <option value="roi">Maior ROI</option>
                <option value="count">Mais entradas</option>
                <option value="open">Mais abertas</option>
                <option value="name">Nome A–Z</option>
              </select>
            </div>
            <div className="sf-line sf-tp-select">
              <small role="status">
                {count(list.length, 'perfil', 'perfis')} · Selecione de 2 a 4 para comparar.
              </small>
              {selected.length > 0 && (
                <div className="sf-tools">
                  {selected.map((t) => (
                    <button
                      key={t.id}
                      aria-label={'Retirar ' + short(t.name) + ' da comparação'}
                      onClick={() => toggle(t.id)}
                    >
                      {short(t.name)} ×
                    </button>
                  ))}
                  <button
                    className="sf-primary"
                    disabled={selected.length < 2}
                    onClick={() => compare(true)}
                  >
                    Comparar {selected.length}/4
                  </button>
                </div>
              )}
            </div>
            <div className="sf-tp-table">
              <div className="sf-tp-columns sf-tp-head" aria-hidden="true">
                <span>Tipster</span>
                <span>Evolução</span>
                <span>Entradas</span>
                <span>Abertas</span>
                <span>Encerradas</span>
                <span>ROI</span>
                <span>Realizado</span>
              </div>
              {list.slice(0, limit).map((t) => {
                const { id, name, stats: s } = t;
                const checked = selectedIds.includes(id);
                return (
                  <div className="sf-tp-row" key={id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selected.length === 4}
                        aria-label={'Comparar ' + short(name)}
                        onChange={() => toggle(id)}
                      />
                    </label>
                    <a
                      className="sf-tp-columns"
                      href={profileLink(coin, id)}
                      title={name + (pm ? ' · ' + id : '')}
                    >
                      <div className="sf-tp-identity">
                        <Badge name={name} />
                        <div>
                          <strong>{short(name)}</strong>
                          {pm && <Status person={t} />}
                          {!s.rows.length && <small>Sem entradas</small>}
                        </div>
                      </div>
                      <div className="sf-tp-spark">
                        {s.used.length ? <Trend stats={s} name={name} /> : '—'}
                      </div>
                      <span>
                        <small>Entradas</small>
                        {s.rows.length}
                      </span>
                      <span>
                        <small>Abertas</small>
                        {s.open}
                      </span>
                      <span>
                        <small>Encerradas</small>
                        {s.settled}
                      </span>
                      <span>
                        <small>ROI</small>
                        {pct(s.roi)}
                      </span>
                      <span>
                        <small>Realizado</small>
                        <Delta v={s.realized} coin={coin} />
                      </span>
                    </a>
                  </div>
                );
              })}
            </div>
            {limit < list.length && <button onClick={() => more(limit + 40)}>Carregar mais</button>}
            {!list.length && (
              <p>
                Nenhum tipster neste recorte.{' '}
                {pm && <a href="#pm-recommendations">Explorar tipsters</a>}
              </p>
            )}
            <small>
              {stats.residual > 0 && count(stats.residual, 'entrada') + ' com saldo residual. '}O
              realizado inclui vendas parciais e desconta as taxas conhecidas.{' '}
              {f.period !== 'all' && 'Jogos sem data ficam fora do período.'}
            </small>
          </section>
          {show && selected.length >= 2 && (
            <Comparison coin={coin} items={selected} close={() => compare(false)} scope={scope} />
          )}
        </>
      )}
    </div>
  );
}
