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
import { ChartCard, Delta, Export, List, Summary, type Context } from './central-ui.js';
import { BotUptime } from './app-shell.js';

export function Bank({ ctx, workspace }: { ctx: Context; workspace: Workspace }) {
  const { rows, coin, data, open, detail } = ctx,
    pm = coin === 'USD';
  const { value, cash, positions, profit, float, seen, sum } = account(
    data.state,
    workspace,
    coin,
    rows,
  );
  const bank = data.state?.bankroll;
  const [tab, choose] = useState(0);
  const movements = [...(bank?.movements ?? [])].sort((a, b) => b.at - a.at);
  const deposits = movements.reduce((n, m) => n + (m.kind === 'deposit' ? m.amount : 0), 0);
  const withdrawals = movements.reduce((n, m) => n + (m.kind === 'withdrawal' ? m.amount : 0), 0);
  const ratio =
    value != null && value > 0 && cash != null && cash >= 0 && cash <= value ? cash / value : null;
  const capital = bank?.initial == null ? null : bank.initial + deposits - withdrawals;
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
          </dl>
          <div className="sf-tools">
            <a className="sf-primary" href={url}>
              {pm ? 'Abrir extrato da carteira' : 'Registrar depósito ou saque'}
            </a>
            <a href="#central/conciliacao">Conferir valores</a>
          </div>
        </section>
        <ChartCard
          rows={rows}
          coin={coin}
          base={pm ? (bank?.initial ?? null) : null}
          variation={float}
        />
      </div>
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
          {workspace.accounts.map((a) => (
            <a className="sf-line sf-record" href={url} key={a.id}>
              {a.name}
              <strong>{format(Number(a.balance), coin)}</strong>
            </a>
          ))}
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
            {subset.map((r) => (
              <button className="sf-line sf-record" key={r.id} onClick={() => detail(r)}>
                <span>
                  {r.event}
                  <small>{stamp(r.entered)}</small>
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
  const stale = data.ledger.data?.executor?.lastSeenAt;
  const odd = (n?: number) => (n == null ? '—' : n.toFixed(2).replace('.', ','));
  return (
    <>
      <div className="sf-grid">
        <section>
          <div className="sf-line">
            <h2>{data.state?.startedAt != null ? 'Simulação em andamento' : 'Execução real'}</h2>
            <BotUptime ownerId={owner} />
          </div>
          <p>
            {stale
              ? 'Comunicação com a VPS · ' + stamp(Date.parse(stale))
              : 'Última comunicação não informada'}
          </p>
          {!!settings?.paperUniverse && (
            <p>
              <a href="#pm-bot-results">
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
              Ativação e decisões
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
