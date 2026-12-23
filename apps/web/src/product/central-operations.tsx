import { useState } from 'react';
import type { Workspace } from '@stakeframe/shared';
import {
  reconciliation,
  activeQueue,
  account,
  format,
  pct,
  stamp,
  totals,
} from './central-model.js';
import { Delta, Export, List, Summary, type Context } from './central-ui.js';
import { Evolution } from './central-evolution.js';
import { bankHouses, reportWindow, type Horizon } from './central-performance.js';
import { BotUptime } from './app-shell.js';
import { DailyEquity, Latency } from './central-diagnostics.js';

export function Bank({ ctx, workspace }: { ctx: Context; workspace: Workspace }) {
  const { rows, coin, data, open, detail } = ctx,
    pm = coin === 'USD';
  const { value, cash, positions, profit, seen, sum } = account(data.state, workspace, coin, rows);
  const bank = data.state?.bankroll;
  const [selectedTab, choose] = useState(0);
  const tab = !pm && selectedTab === 2 ? 0 : selectedTab;
  const [period, setPeriod] = useState<Horizon>(30);
  const report = reportWindow(rows, ctx.today, period);
  const [feeCount, setFeeCount] = useState(20);
  const movements = [...(bank?.movements ?? [])].sort((a, b) => b.at - a.at);
  const deposits = movements.reduce((n, m) => n + (m.kind === 'deposit' ? m.amount : 0), 0);
  const withdrawals = movements.reduce((n, m) => n + (m.kind === 'withdrawal' ? m.amount : 0), 0);
  const ratio =
    value != null && value > 0 && cash != null && cash >= 0 && cash <= value ? cash / value : null;
  const capital =
    bank?.initial == null || bank.sync?.issue ? null : bank.initial + deposits - withdrawals;
  const url = pm ? '#finance?bank=polymarket' : '#finance';
  const residual = rows.filter((r) => r.residual);
  const selectRows = (all: Context['rows']) =>
    tab === 0 ? all.filter((r) => r.open) : tab === 1 ? all : all.filter((r) => r.pm);
  const subset = selectRows(rows);
  return (
    <>
      <div className="sf-grid">
        <section>
          <div className="sf-line">
            <h2>Patrimônio total</h2>
            <small>{seen ? stamp(seen) : pm ? 'Sem leitura' : 'Banca geral'}</small>
          </div>
          <div className="sf-allocation">
            <div>
              <strong className="sf-money">{format(value, coin)}</strong>
              <Delta v={profit} coin={coin} />
              <small>{pm ? 'Em relação ao capital líquido' : 'Resultado dos bilhetes'}</small>
            </div>
            {ratio != null && (
              <div className="sf-ring">
                <svg viewBox="0 0 100 100" aria-hidden="true" fill="none" strokeWidth="9">
                  <circle cx="50" cy="50" r="44" stroke="var(--sf-brand)" />
                  <circle
                    cx="50"
                    cy="50"
                    r="44"
                    stroke="var(--sf-positive)"
                    pathLength="100"
                    strokeDasharray={ratio * 100 + ' 100'}
                    transform="rotate(-90 50 50)"
                  />
                </svg>
                <b>{pct(ratio)}</b>
                <small>em caixa</small>
              </div>
            )}
          </div>
          <dl>
            <div>
              <dt>Disponível</dt>
              <dd>{format(cash, coin)}</dd>
            </div>
            <div>
              <dt>{pm ? 'Posições a mercado' : 'Em jogo'}</dt>
              <dd>{format(positions, coin)}</dd>
            </div>
            {pm && (
              <>
                <div>
                  <dt>Custo restante</dt>
                  <dd>{format(sum.held, coin)}</dd>
                </div>
                <div>
                  <dt>
                    Taxas conhecidas
                    <small>
                      {sum.fees?.pending
                        ? sum.fees.pending + ' pendentes'
                        : 'Já incluídas no resultado'}
                    </small>
                  </dt>
                  <dd>
                    <button type="button" onClick={() => choose(2)}>
                      {format(sum.fees?.total, coin)} ›
                    </button>
                  </dd>
                </div>
              </>
            )}
          </dl>
          <div className="sf-tools">
            <a className="sf-primary" href={url}>
              {pm ? 'Abrir extrato da carteira' : 'Registrar depósito ou saque'}
            </a>
            <a href="#central/conciliacao">Conferir valores</a>
          </div>
        </section>
        <Evolution ctx={ctx} period={period} setPeriod={setPeriod} report={report} />
      </div>
      {pm && <DailyEquity state={data.state} />}
      {pm ? (
        <section>
          <div className="sf-line">
            <h2>Capital e movimentações</h2>
            <small>
              {bank?.sync?.checkedAt
                ? 'Última sincronização · ' + stamp(bank.sync.checkedAt)
                : 'Sincronização pendente'}
            </small>
          </div>
          <div className="sf-tiles">
            {[
              ['Inicial', bank?.initial],
              ['Depósitos', bank ? deposits : null],
              ['Saques', bank ? withdrawals : null],
              ['Capital líquido', capital],
            ].map(([title, v]) => (
              <div key={String(title)}>
                <small>{title}</small>
                <strong>{format(typeof v === 'number' ? v : null)}</strong>
              </div>
            ))}
          </div>
          <details>
            <summary>Depósitos e saques · {movements.length}</summary>
            {movements.map((m) => (
              <div key={m.id} className="sf-line sf-record">
                <span>
                  {m.kind === 'deposit' ? 'Depósito' : 'Saque'}
                  <small>
                    {stamp(m.at)} · {m.transactionHash ? 'Polymarket' : 'Registro da banca'}
                  </small>
                </span>
                <Delta coin={coin} v={m.kind === 'deposit' ? m.amount : -m.amount} />
              </div>
            ))}
          </details>
        </section>
      ) : (
        <section>
          <div className="sf-line">
            <h2>Contas em reais</h2>
            <a href="#telegram-bilhetes">Bilhetes via Telegram →</a>
          </div>
          <p>
            Os bilhetes entram pelo Telegram. Registre os depósitos e saques de cada casa na banca
            geral.
          </p>
          <div className="sf-house-list">
            {bankHouses(rows, workspace.accounts).map(({ account: a, summary: s, matches }) =>
              a.kind === 'reserve' ? (
                <a href={url} key={a.id}>
                  {a.name}
                  <strong>{format(Number(a.balance), coin)}</strong>
                  <small>Reserva da banca ›</small>
                </a>
              ) : (
                <button
                  type="button"
                  key={a.id}
                  onClick={() =>
                    open(
                      a.name,
                      (all) =>
                        all.filter((r) => !!a.bookmakerId && r.bet?.bookmakerId === a.bookmakerId),
                      'Saldo disponível na conta. O resultado considera os bilhetes desta casa.',
                    )
                  }
                >
                  {a.name}
                  <strong>{format(Number(a.balance), coin)}</strong>
                  <small>
                    {matches.length} bilhetes · {s.open} em aberto
                  </small>
                  <small>
                    Em jogo {format(s.missing ? null : s.held, coin)} · Resultado{' '}
                    <Delta v={s.used.length ? s.net : null} coin={coin} />
                  </small>
                </button>
              ),
            )}
          </div>
          {!workspace.accounts.length && <p>Nenhuma conta cadastrada.</p>}
          <div className="sf-tools">
            <a href={url}>Abrir banca geral →</a>
          </div>
        </section>
      )}
      <section>
        <div className="sf-line">
          <div className="sf-tabs">
            {(pm ? ['Em aberto', 'Histórico', 'Taxas'] : ['Em aberto', 'Histórico']).map(
              (label, i) => (
                <button key={label} aria-pressed={i === tab} onClick={() => choose(i)}>
                  {label}
                </button>
              ),
            )}
          </div>
          <Export rows={subset} coin={coin} />
        </div>
        {tab === 2 ? (
          <>
            <h3>Taxas conhecidas · {format(sum.fees?.total)}</h3>
            <p>
              Compras {format(sum.fees?.buys)} · Vendas {format(sum.fees?.sales)} ·{' '}
              {sum.fees?.pending ?? 0} sem confirmação. As taxas já estão incluídas no resultado.
            </p>
            {!subset.length && <p>Nenhuma operação neste histórico.</p>}
            {subset.slice(0, feeCount).map((r) => (
              <button className="sf-line sf-record sf-fee-row" key={r.id} onClick={() => detail(r)}>
                <span>
                  {r.event}
                  <small>
                    {stamp(r.entered)} · {r.name}
                  </small>
                </span>
                <b>
                  {r.fee == null
                    ? 'Pendente'
                    : r.fee.toLocaleString('pt-BR', {
                        style: 'currency',
                        currency: 'USD',
                        maximumFractionDigits: 6,
                      })}
                </b>
              </button>
            ))}
            {subset.length > feeCount && (
              <button type="button" onClick={() => setFeeCount(feeCount + 20)}>
                Ver mais taxas
              </button>
            )}
          </>
        ) : (
          <>
            {pm && tab === 0 && residual.length > 0 && (
              <button
                className="sf-line"
                onClick={() => open('Frações após vendas', (all) => all.filter((r) => r.residual))}
              >
                {residual.length} com saldo residual · {format(totals(residual).held)} incluídos na
                banca
              </button>
            )}
            <Summary rows={subset} coin={coin} open={open} selectRows={selectRows} />
            <List rows={subset} detail={detail} />
          </>
        )}
      </section>
    </>
  );
}

export function BotDesk({ ctx, owner }: { ctx: Context; owner: string }) {
  const { data, rows, open, detail } = ctx;
  const { real, settings } = data.state ?? {};
  const queue = activeQueue(data.state);
  const current = rows.filter((r) => r.open);
  const { review } = reconciliation(
    rows,
    data.portfolio.data?.resolved,
    data.portfolio.data?.marks,
  );
  const lastSeen = data.ledger.data?.executor?.lastSeenAt;
  const now = Date.now();
  const requested = real?.requestedAt;
  const lastMonitor = data.state?.log?.findLast(
    (event) => event.title === 'Monitoramento real' || event.title === 'Feed real indisponível',
  );
  function health() {
    if (data.ledger.isError) return 'Falha de sincronização';
    if (data.ledger.isPending) return 'Consultando executor…';
    if (requested == null) return 'Pausado';
    const seen = Date.parse(lastSeen ?? '');
    if (!Number.isFinite(seen) || now - seen >= 120_000) return 'Sem comunicação recente com a VPS';
    if (seen < requested) return 'Aguardando confirmação da VPS';
    if (data.state?.startedAt != null) return 'Teste em andamento';
    if (real?.closedOnly) return 'Somente encerramentos';
    if (real?.issue) return 'Com aviso';
    if (!real?.checkedAt || real.checkedAt < requested || now - real.checkedAt >= 120_000)
      return 'Aguardando verificação da carteira';
    // The executor writes the feed status every five minutes. Allow one minute for sync.
    if (!lastMonitor || lastMonitor.at < requested || now - lastMonitor.at >= 6 * 60_000)
      return 'Aguardando leitura dos sinais';
    return lastMonitor.title === 'Feed real indisponível'
      ? 'Leitura dos sinais indisponível'
      : 'Monitoramento ativo';
  }
  const odd = (n?: number) => (n == null ? '—' : n.toFixed(2).replace('.', ','));
  return (
    <>
      <div className="sf-grid">
        <section>
          <div className="sf-line">
            <h2>Modo real · {health()}</h2>
            {requested != null && data.state?.startedAt == null && <BotUptime ownerId={owner} />}
          </div>
          <p>
            {lastSeen
              ? 'Comunicação com a VPS · ' + stamp(Date.parse(lastSeen))
              : 'Última comunicação não informada'}
          </p>
          <p>
            {lastMonitor
              ? lastMonitor.title + ' · ' + stamp(lastMonitor.at)
              : 'Sem registro de monitoramento real.'}
            {requested != null && ' · Ativação solicitada em ' + stamp(requested)}
          </p>
          {data.state?.startedAt != null && (
            <p>Há uma sessão de teste iniciada. Os dados desta tela são do modo real.</p>
          )}
          {!!settings?.paperUniverse && (
            <p>
              <a href="#pm-bot-results?lab=run">
                Teste por tipster · {settings.paperUniverse.toLocaleString('pt-BR')} perfis ·{' '}
                {format(settings.paperCapital ?? 0)} iniciais por carteira ›
              </a>
            </p>
          )}
          {real?.requestedAt != null && real.issue && <p role="alert">{real.issue}</p>}
          <dl>
            <div>
              <dt>Posições abertas</dt>
              <dd>{new Set(current.map((r) => r.pm?.token)).size}</dd>
            </div>
            <div>
              <dt>Custo em aberto</dt>
              <dd>{format(totals(rows).held)}</dd>
            </div>
            <div>
              <dt>A conferir {data.portfolio.isError && '· leitura parcial'}</dt>
              <dd>
                <button onClick={() => open('Saídas e resoluções a conferir', review)}>
                  {data.scope.wallet && data.portfolio.isPending
                    ? 'Conferindo…'
                    : review.length + ' entradas ›'}
                </button>
              </dd>
            </div>
          </dl>
          <div className="sf-tools">
            <a href="#pm-bot-activate" className="sf-primary">
              Ativação
            </a>
            <a href="#pm-bot-results">Resultados</a>
            <a href="#pm-telegram">Telegram</a>
          </div>
        </section>
        <section>
          <div className="sf-line">
            <h2>Regras salvas</h2>
            <a href="#pm-bot-settings">Editar regras →</a>
          </div>
          <dl>
            <div>
              <dt>Valor por entrada</dt>
              <dd>{format(settings?.stake)}</dd>
            </div>
            <div>
              <dt>Faixa de odds</dt>
              <dd>
                {odd(settings?.minOdd)} a {odd(settings?.maxOdd)}
              </dd>
            </div>
            <div>
              <dt>Queda máxima</dt>
              <dd>{odd(settings?.maxOddDrop)}</dd>
            </div>
            <div>
              <dt>Posições simultâneas</dt>
              <dd>{settings?.maxOpen === 0 ? 'Sem teto' : (settings?.maxOpen ?? '—')}</dd>
            </div>
            <div>
              <dt>Exposição máxima</dt>
              <dd>{settings?.maxExposure === 0 ? 'Sem teto' : format(settings?.maxExposure)}</dd>
            </div>
          </dl>
          <div className="sf-tools">
            <a href="#central/avisos">Alterações e avisos</a>
            <a href="#pm-bot-account">Conta Polymarket</a>
          </div>
        </section>
      </div>
      <section>
        <div className="sf-line">
          <h2>Decisões do bot</h2>
          <a href="#pm-bot-activate?section=log">Linha do tempo →</a>
        </div>
        <div className="sf-tools">
          <a href="#pm-bot-activate?section=log&kind=entry">Entradas</a>
          <a href="#pm-bot-activate?section=log&kind=exit">Saídas</a>
          <a href="#pm-bot-activate?section=log&kind=discard">Descartes</a>
          <a href="#pm-bot-activate?section=log&kind=blocked">Bloqueios</a>
          <a href="#pm-bot-activate?section=log&kind=system">Monitoramento</a>
        </div>
      </section>
      <Latency state={data.state} now={now} />
      <section>
        <div className="sf-line">
          <h2>Fila de liquidez · {queue.length}</h2>
          <a href="#central/acompanhar">Acompanhar posições →</a>
        </div>
        {queue.map(({ trade, expiresAt }) => (
          <div className="sf-line sf-record" key={trade.id}>
            <span>
              {trade.market} · {trade.outcome}
            </span>
            <small>Até {stamp(expiresAt)}</small>
          </div>
        ))}
        {!!queue.length && <a href="#pm-bot-activate?section=log&kind=queue">Ver fila no log →</a>}
        {!queue.length && (
          <p>
            {data.scope.wallet
              ? 'Sem sinais em espera na última consulta.'
              : 'Aguardando a identificação da carteira.'}
          </p>
        )}
      </section>
      <section>
        <h2>Entradas mais recentes</h2>
        <List rows={rows.slice(0, 10)} detail={detail} />
      </section>
    </>
  );
}
