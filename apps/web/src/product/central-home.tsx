import { useMemo, useState } from 'react';
import { account, format, rangeRows, shift, stamp, totals } from './central-model.js';
import type { Workspace } from '@stakeframe/shared';
import { Delta, List, Summary, dayName, type Context } from './central-ui.js';
import { reportWindow, type Horizon } from './central-performance.js';
import { Evolution, PeriodRanking } from './central-evolution.js';
import { defaultWidgets } from './central-bets.js';
import { PolymarketProfit } from './polymarket-profit.js';

const allRows = (rows: Context['rows']) => rows;
const openPositions = (rows: Context['rows']) => rows.filter((row) => row.open && row.pm);
const withoutDate = (rows: Context['rows']) => rows.filter((r) => !r.day && r.net !== null);
function wealthNote({ data, coin, rows }: Context, workspace: Workspace) {
  const { cash, positions } = account(data.state, workspace, coin, rows);
  return 'Disponível + posições. ' + format(cash, coin) + ' + ' + format(positions, coin);
}
function priceNote({ data, rows }: Context) {
  const marks = data.portfolio.data?.marks;
  const missing = openPositions(rows).filter(
    (r) => r.pm && marks?.get(r.pm.token)?.currentPrice == null,
  );
  return (
    'Preços de referência da Polymarket. A oferta de venda pode variar. ' +
    (marks ? missing.length + ' sem preço nesta consulta.' : 'Aguardando leitura de preços.')
  );
}
export function Home({ ctx, workspace }: { ctx: Context; workspace: Workspace }) {
  const { coin, rows, today, open, detail, data, prefs } = ctx;
  const [period, setPeriod] = useState<Horizon>(7);
  const report = useMemo(() => reportWindow(rows, today, period), [rows, today, period]);
  const lastContact = data.ledger.data?.executor?.lastSeenAt;
  const recentContact = lastContact && Date.now() - Date.parse(lastContact) < 120000;
  const { value, cash, profit, float, positions, seen, sum } = account(
    data.state,
    workspace,
    coin,
    rows,
  );
  const pm = coin === 'USD',
    bank = data.state?.bankroll;
  const widgets = prefs.widgets ?? defaultWidgets;
  const initial = bank?.initial == null ? 'Pendente' : format(bank.initial, coin);
  const opened = pm ? openPositions(rows) : [];
  const { portfolio } = data;
  const priced = opened.filter(
    (row) => row.pm && portfolio.data?.marks.get(row.pm.token)?.currentPrice != null,
  );
  const priceTime = portfolio.dataUpdatedAt;
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
  const days = Array.from({ length: 7 }, (_, i) => shift(today, i - weekday));
  const undated = withoutDate(rows);
  const futureRows = (all: Context['rows']) =>
    all.filter((r) => r.day > today && r.day.slice(0, 7) === today.slice(0, 7) && r.net !== null);
  const future = futureRows(rows);
  const measures = [
    ['Hoje', today, today],
    ['Ontem', shift(today, -1), shift(today, -1)],
    ['Semana', shift(today, -weekday), today],
    ['Mês até hoje', today.slice(0, 7) + '-01', today],
  ] as const;
  const parts = {
    wealth: (
      <div className="sf-grid">
        <section className="sf-wealth">
          <div className="sf-line">
            <h2>Patrimônio</h2>
            <small>
              {pm ? (seen ? 'Leitura de ' + stamp(seen) : 'Sem leitura') : 'Contas em reais'}
            </small>
          </div>
          <button className="sf-money" onClick={() => open('Patrimônio', allRows, wealthNote)}>
            {format(value, coin)}
          </button>
          <dl>
            {pm && (
              <div>
                <dt>Banca inicial</dt>
                <dd>{initial}</dd>
              </div>
            )}
            <div>
              <dt>Disponível</dt>
              <dd>
                <a href={pm ? '#finance?bank=polymarket' : '#finance'}>{format(cash, coin)} ›</a>
              </dd>
            </div>
            <div>
              <dt>{pm ? 'Posições a mercado' : 'Em aberto'}</dt>
              <dd>
                <button
                  onClick={() =>
                    open(
                      'Exposição',
                      (all) => all.filter((r) => r.open || r.held),
                      'Custo das entradas, sem reavaliação individual.',
                    )
                  }
                >
                  {format(positions, coin)} ›
                </button>
              </dd>
            </div>
            {opened.length > 0 && (
              <div>
                <dt>
                  Entradas cotadas
                  <small style={{ display: 'block' }}>
                    {priceTime
                      ? (portfolio.isError || Date.now() - priceTime > 120000
                          ? 'Última leitura '
                          : 'Consulta ') +
                        stamp(priceTime) +
                        ' BRT'
                      : 'Sem leitura'}
                  </small>
                </dt>
                <dd>
                  <button
                    type="button"
                    onClick={() => open('Cotações das entradas abertas', openPositions, priceNote)}
                  >
                    {portfolio.data
                      ? priced.length +
                        ' de ' +
                        opened.length +
                        ' · ' +
                        Math.round((priced.length / opened.length) * 100) +
                        '%'
                      : '—'}{' '}
                    ›
                  </button>
                </dd>
              </div>
            )}
            <div>
              <dt>Resultado total</dt>
              <dd>
                <button
                  onClick={() =>
                    open(
                      'Resultado total',
                      allRows,
                      pm
                        ? 'Patrimônio menos o capital líquido. Inclui a variação em aberto e eventuais operações externas ao bot.'
                        : 'Resultado das apostas registradas.',
                    )
                  }
                >
                  <Delta coin={coin} v={profit} />
                </button>
              </dd>
            </div>
            {pm && (
              <div>
                <dt>Variação e diferenças</dt>
                <dd>
                  <a href="#central/conciliacao">
                    <Delta coin={coin} v={float} />
                  </a>
                </dd>
              </div>
            )}
            {pm && (
              <div>
                <dt>
                  Executor do bot
                  <small>
                    Última comunicação ·{' '}
                    {lastContact ? stamp(Date.parse(lastContact)) + ' BRT' : 'Sem registro'}
                  </small>
                </dt>
                <dd>
                  <a href="#central/bot">
                    {data.ledger.isError
                      ? 'Leitura falhou'
                      : !lastContact
                        ? 'Sem leitura'
                        : recentContact
                          ? 'Sinal recente'
                          : 'Sinal atrasado'}{' '}
                    ›
                  </a>
                </dd>
              </div>
            )}
          </dl>
          <div className="sf-tools">
            <a className="sf-primary" href={pm ? '#finance?bank=polymarket' : '#finance'}>
              Ver extrato
            </a>
            <a href="#central/relatorio">Relatório diário</a>
          </div>
        </section>
        <Evolution ctx={ctx} period={period} setPeriod={setPeriod} report={report} />
      </div>
    ),
    performance: (
      <section>
        <div className="sf-line">
          <h2>Desempenho</h2>
          <a href="#central/relatorio">Comparar períodos →</a>
        </div>
        <div className="sf-tiles">
          {measures.map(([title, start, end]) => {
            const a = rangeRows(rows, start, end),
              s = totals(a);
            return (
              <button
                key={title}
                onClick={() =>
                  open(title, (all) => rangeRows(all, start, end), 'Pela data do jogo em Brasília.')
                }
              >
                <small>{title}</small>
                <strong>{s.used.length ? <Delta v={s.net} coin={coin} /> : '—'}</strong>
                <small>{s.used.length} com resultado</small>
              </button>
            );
          })}
        </div>
        <p>
          Histórico completo · Maiores sequências por data de jogo · {sum.winRun} ganhos ·{' '}
          {sum.lossRun} perdas · Queda máxima {format(sum.dip, coin)}
        </p>
        {future.length > 0 && (
          <button
            className="sf-line"
            onClick={() =>
              open('Resultados já realizados em eventos futuros deste mês', futureRows)
            }
          >
            Eventos futuros do mês · {format(totals(future).net, coin)}
          </button>
        )}
        {undated.length > 0 && (
          <button
            className="sf-line"
            onClick={() => open('Resultados fora dos períodos por data', withoutDate)}
          >
            Sem data do evento · {format(totals(undated).net, coin)} no histórico
          </button>
        )}
        <Summary rows={rows} coin={coin} open={open} selectRows={allRows} />
        <PeriodRanking ctx={ctx} period={period} setPeriod={setPeriod} report={report} />
        {pm && <PolymarketProfit sync={bank?.sync} />}
      </section>
    ),
    calendar: (
      <section>
        <div className="sf-line">
          <h2>Semana de jogos</h2>
          <a href="#calendar">Abrir calendário →</a>
        </div>
        <div className="sf-week sf-week-summary">
          {days.map((day, i) => {
            const list = rangeRows(rows, day, day),
              s = totals(list);
            return (
              <button
                key={day}
                aria-current={day === today ? 'date' : undefined}
                onClick={() => open(dayName(day), (all) => rangeRows(all, day, day))}
              >
                <small>
                  {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][i]} ·{' '}
                  {dayName(day).slice(0, 5)}
                </small>
                <b>{s.used.length ? <Delta v={s.net} coin={coin} /> : '—'}</b>
                <small>
                  {list.length} {list.length === 1 ? 'aposta' : 'apostas'}
                </small>
              </button>
            );
          })}
        </div>
      </section>
    ),
    activity: (
      <section>
        <div className="sf-line">
          <h2>{pm ? 'Capital da carteira' : 'Contas e saldos'}</h2>
          <a href={pm ? '#finance?bank=polymarket' : '#finance'}>
            {pm ? 'Movimentações automáticas' : 'Registrar lançamento'} →
          </a>
        </div>
        {pm ? (
          <>
            <p>
              {!widgets.includes('wealth') && <>Banca inicial · {initial} · </>}
              {bank?.sync ? 'Importação automática' : 'Verifique a sincronização na Banca'}
            </p>
            {[...(bank?.movements ?? [])]
              .sort((a, b) => b.at - a.at)
              .slice(0, 5)
              .map((m) => (
                <a
                  className="sf-line sf-record"
                  key={m.id}
                  href={pm ? '#finance?bank=polymarket' : '#finance'}
                >
                  <span>
                    {m.kind === 'deposit' ? 'Depósito' : 'Saque'}
                    <small>{stamp(m.at)}</small>
                  </span>
                  <Delta v={m.kind === 'deposit' ? m.amount : -m.amount} coin={coin} />
                </a>
              ))}
          </>
        ) : (
          <>
            <p>Bilhetes pelo Telegram e depósitos e saques registrados manualmente.</p>
            {workspace.accounts.map((a) => (
              <a
                key={a.id}
                className="sf-line sf-record"
                href={pm ? '#finance?bank=polymarket' : '#finance'}
              >
                {a.name}
                <b>{format(Number(a.balance), coin)}</b>
              </a>
            ))}
          </>
        )}
      </section>
    ),
    positions: (
      <section>
        <div className="sf-line">
          <h2>Em aberto · {sum.open}</h2>
          <a href="#central/acompanhar">Acompanhar →</a>
        </div>
        <List rows={rows.filter((r) => r.open && !r.archived)} detail={detail} />
      </section>
    ),
  };
  return (
    <>
      {widgets.map((key) => (
        <div key={key}>{parts[key]}</div>
      ))}
    </>
  );
}
