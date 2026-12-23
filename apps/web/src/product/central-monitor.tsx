import { useState } from 'react';
import { searchKey } from './central-more.js';
import { positionBalance, type BotRuleChange } from '@stakeframe/shared';
import { receiptHref, receiptTitle } from './polymarket-delivery.js';
import {
  reconciliation,
  activeQueue,
  by,
  format,
  positions,
  stamp,
  totals,
  type Entry,
} from './central-model.js';
import { Badge, Delta, dayName, short, type Context } from './central-ui.js';
export function Watch({ rows, data, coin, detail }: Context) {
  const [mode, choose] = useState(0),
    [q, set] = useState('');
  const { portfolio, state } = data;
  const now = Date.now(),
    resolved = portfolio.data?.resolved;
  const active = rows.filter((x) => x.open);
  const { closing, pending, redeem, untracked } = reconciliation(
    rows,
    resolved,
    portfolio.data?.marks,
  );
  const waiting = new Set([...closing, ...pending]);
  const regular = active.filter((r) => !waiting.has(r));
  const groups = [
    active,
    regular.filter((x) => x.time && x.time > now),
    regular.filter((x) => x.time && x.time <= now),
    regular.filter((x) => !x.time),
    redeem,
    closing,
    pending,
    untracked,
  ];
  const matches = (x: Context['rows'][number]) =>
    searchKey(
      [x.name, x.event, x.choice, x.sport, x.league, x.source, x.pm?.wallet, x.pm?.orderId].join(
        ' ',
      ),
    ).includes(searchKey(q.trim()));
  const lists = groups.map((g) => g.filter(matches));
  const list = lists[mode]!.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  const positionsCount = new Set(active.map((r) => r.pm?.token ?? r.id)).size;
  return (
    <section>
      <div className="sf-line">
        <div>
          <h2>
            {positionsCount} {positionsCount === 1 ? 'posição' : 'posições'} · {active.length}{' '}
            {active.length === 1 ? 'entrada aberta' : 'entradas abertas'}
          </h2>
          <small>Horários de Brasília · O horário previsto não confirma o início do jogo.</small>
        </div>
        <input
          type="search"
          placeholder="Evento ou tipster"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      {coin === 'USD' && (
        <p>
          {data.scope.wallet ? activeQueue(state, now).length : '—'} sinais em fila ·{' '}
          {portfolio.data
            ? 'Preços consultados em ' + stamp(portfolio.dataUpdatedAt)
            : 'Preços indisponíveis'}{' '}
          · Variações estimadas antes de custos de saída.
        </p>
      )}
      <div className="sf-tabs">
        {[
          'Abertas',
          'Próximas',
          'Horário passou',
          'Sem horário',
          'Conferir resgate',
          'Resolvidas',
          'Saída pendente',
          'Sem cotação',
        ].map((key, i) =>
          i >= 4 && coin === 'BRL' ? null : (
            <button key={key} aria-pressed={mode === i} onClick={() => choose(i)}>
              {key} · {(i === 4 || i === 7) && !resolved ? '—' : lists[i]!.length}
            </button>
          ),
        )}
      </div>
      {mode >= 4 && (
        <small>
          As verificações podem incluir a mesma posição. A confirmação da saída depende do extrato.
        </small>
      )}
      {mode === 5 && <p>O mercado foi resolvido, mas o encerramento ainda não foi conciliado.</p>}
      {mode === 6 && (
        <p>Há uma saída em verificação. Consulte o extrato antes de repetir a operação.</p>
      )}
      {mode === 7 && (
        <p>A posição não apareceu na consulta da carteira. Isso não confirma o encerramento.</p>
      )}
      {mode === 4 && (
        <p>
          Mercados listados como resolvidos sem transação de resgate associada. Podem incluir perdas
          sem crédito.
        </p>
      )}
      {list.map((r) => {
        const price = r.pm && portfolio.data?.marks.get(r.pm.token)?.currentPrice;
        const v =
          price != null && r.pm && r.held != null
            ? positionBalance(r.pm).remaining * price - r.held
            : null;
        return (
          <button className="sf-watch" key={r.id} onClick={() => detail(r)}>
            <Badge name={r.name} />
            <span>
              {r.event} · {r.choice}
              <small>
                {short(r.name)} · {r.source} · {r.time ? stamp(r.time) : dayName(r.day)}
              </small>
            </span>
            <span>
              <small>Odd inicial → atual</small>
              {r.odd?.toFixed(2) ?? '—'} →{' '}
              {price != null && price > 0 && price <= 1
                ? price < 0.01
                  ? (100 * price).toFixed(2) + '¢'
                  : (1 / price).toFixed(2)
                : '—'}
            </span>
            <span>
              <small>Variação</small>
              <Delta v={v} coin={coin} />
            </span>
          </button>
        );
      })}
      {!list.length && (
        <p>
          {(mode === 4 || mode === 7) && !resolved
            ? 'Consulta da carteira indisponível.'
            : 'Nenhum registro disponível neste filtro.'}
        </p>
      )}
    </section>
  );
}
const ruleNames: Record<string, string> = {
  stake: 'Valor por entrada',
  minOdd: 'Odd mínima',
  maxOdd: 'Odd máxima',
  maxOpen: 'Posições simultâneas',
  maxExposure: 'Exposição máxima',
  maxOddDrop: 'Queda máxima da odd',
  reinforcementMin: 'Reforço mínimo',
  maxPositionStake: 'Limite por posição',
  minExitPrice: 'Preço mínimo de saída',
  autoSell999: 'Venda a 99,9¢',
};
export function Audit({
  ctx,
  changes,
  alerts,
}: {
  ctx: Context;
  changes: BotRuleChange[];
  alerts: boolean;
}) {
  const { rows, coin, data, open, prefs, save } = ctx;
  const raw = positions(data.state),
    wallet = data.scope;
  const groups = by(raw, (r) => r.orderId);
  const repeated = new Set(groups.filter(([, a]) => a.length > 1).map(([k]) => k));
  const { portfolio, delivery } = data;
  const marks = portfolio.data?.marks,
    resolved = portfolio.data?.resolved;
  const active = rows.filter((r) => r.open);
  const checks = reconciliation(rows, resolved, marks);
  const { closing } = checks;
  const tokens = new Set(rows.map((r) => r.pm?.token));
  const untracked = marks ? [...marks].filter(([id]) => !tokens.has(id)) : null;
  const issues: [string, Entry[], string][] = [
    [
      'Sem dia ou horário',
      rows.filter((r) => !r.day || !r.time),
      'O resultado usa o dia do evento quando confirmado.',
    ],
    [
      'Sem esporte',
      rows.filter((r) => r.sport === 'Sem esporte'),
      'Revise a modalidade da seleção.',
    ],
    [
      'Na lixeira',
      rows.filter((r) => r.archived),
      'A remoção da lista preserva o histórico financeiro.',
    ],
  ];
  if (coin === 'USD') {
    issues.push(
      [
        'Ordens duplicadas',
        rows.filter((r) => repeated.has(r.id)),
        'Apenas uma entrada por identificador é contabilizada.',
      ],
      [
        'Resolução informada e ainda aberta',
        closing,
        'Confira a liquidação antes de considerar a posição encerrada.',
      ],
      ['Vendas pendentes', checks.pending, 'Uma pendência pode exigir confirmação do executor.'],
    );
    if (marks && resolved)
      issues.push(
        [
          'Sem correspondência na carteira',
          checks.untracked,
          'Compare os horários das leituras antes de revisar uma posição.',
        ],
        [
          'Resgates a verificar',
          checks.redeem,
          'Inclui mercados sem crédito. Não indica prêmio a receber.',
        ],
      );
  }
  const messages = data.messages ?? [];
  const [issuesOnly, showIssues] = useState(false);
  const [shown, showMore] = useState(30);
  const visibleMessages = issuesOnly
    ? messages.filter((m) => m.state === 'unconfirmed' || m.state === 'failed')
    : messages;
  const balance = data.state?.real?.balances;
  const gap =
    balance?.portfolio != null && balance.available != null && balance.positionsValue != null
      ? balance.portfolio - balance.positionsValue - balance.available
      : null;
  const priced = rows.filter((r) => r.pm && positionBalance(r.pm).remaining > 0);
  const estimates =
    marks && priced.every((r) => marks.get(r.pm!.token)?.currentPrice != null)
      ? priced.reduce(
          (n, r) => n + positionBalance(r.pm!).remaining * marks.get(r.pm!.token)!.currentPrice!,
          0,
        )
      : null;
  return (
    <>
      {!alerts && (
        <section>
          <h2>Conferência · {coin}</h2>
          <p>
            {rows.length} entradas · {active.length} abertas ·{' '}
            {new Set(active.map((r) => r.pm?.token ?? r.id)).size} posições distintas
          </p>
          {issues.map(([name, a, note]) => (
            <button key={name} className="sf-line sf-record" onClick={() => open(name, a, note)}>
              <span>
                {name}
                <small>{note}</small>
              </span>
              <strong className={a.length ? 'sf-warn' : 'sf-gain'}>{a.length} ›</strong>
            </button>
          ))}
          {coin === 'USD' && (
            <>
              <p>Patrimônio menos disponível e posições na mesma leitura · {format(gap)}</p>
              <p>
                Custo das posições · {format(totals(rows).held)} · Estimativa pelas cotações
                individuais · {format(estimates)}
              </p>
              <small>
                Carteira {balance?.checkedAt ? stamp(balance.checkedAt) : 'sem leitura'} · Preços{' '}
                {marks ? stamp(portfolio.dataUpdatedAt) : 'indisponíveis'}. A estimativa pode variar
                com o horário e não substitui o patrimônio da carteira.
              </small>
              <details>
                <summary>Ativos da carteira fora do histórico · {untracked?.length ?? '—'}</summary>
                {untracked?.map(([k, p]) => (
                  <p key={k}>
                    {p.title} · {p.outcome}
                  </p>
                ))}
                <small>Podem ser operações manuais.</small>
              </details>
            </>
          )}
        </section>
      )}
      {coin === 'BRL' ? (
        <section>
          <h2>Telegram · Bilhetes</h2>
          <p>Confira os comprovantes e as revisões das outras casas na área de importações.</p>
          <a className="sf-primary" href="#telegram-bilhetes">
            Abrir bilhetes
          </a>
        </section>
      ) : (
        <>
          <section>
            <div className="sf-line">
              <h2>Avisos do bot · Telegram</h2>
              <button onClick={() => save({ readAt: Date.now() })}>Marcar como lidos</button>
            </div>
            <p>
              Histórico recente e pendências de todo o período ·{' '}
              {messages.filter((r) => r.state === 'unconfirmed').length} sem confirmação ·{' '}
              {messages.filter((r) => r.state === 'failed').length} falhas
            </p>
            <button
              aria-pressed={issuesOnly}
              onClick={() => {
                showIssues(!issuesOnly);
                showMore(30);
              }}
            >
              {issuesOnly ? 'Mostrar recentes' : 'Ver apenas pendências'}
            </button>
            {issuesOnly && (
              <p>
                Sem confirmação significa que a resposta não chegou. Confira a conversa antes de
                reenviar.
              </p>
            )}
            {delivery.isError ? (
              <p role="alert">Não foi possível consultar os avisos.</p>
            ) : delivery.isPending ? (
              <p>Consultando…</p>
            ) : (
              visibleMessages.slice(0, shown).map((x) => (
                <a className="sf-line sf-record" key={x.key} href={receiptHref(x)}>
                  <span>
                    {Date.parse(x.updatedAt ?? x.createdAt) > (prefs.readAt ?? 0) ? '● ' : ''}
                    {receiptTitle(x)}
                  </span>
                  <small>{stamp(Date.parse(x.updatedAt ?? x.createdAt))}</small>
                </a>
              ))
            )}
            {visibleMessages.length > shown && (
              <button onClick={() => showMore(shown + 30)}>Ver mais recibos</button>
            )}
            <a href="#pm-telegram">Ver recibos e opções de reenvio →</a>
          </section>
          <section>
            <h2>Histórico de regras</h2>
            <small>Até 100 alterações salvas na web desde a atualização.</small>
            {changes
              .filter((c) => c.at >= wallet.from)
              .map((c, i) => (
                <div className="sf-line sf-record" key={i}>
                  <span>
                    {ruleNames[c.rule]}
                    <small>{stamp(c.at)}</small>
                  </span>
                  <strong>
                    {c.before ?? '—'} → {c.after ?? '—'}
                  </strong>
                </div>
              ))}
            {!changes.some((c) => c.at >= wallet.from) && <p>Sem alterações registradas.</p>}
          </section>
        </>
      )}
    </>
  );
}
