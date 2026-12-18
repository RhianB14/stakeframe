import { type TrialReport } from '@stakeframe/shared';
import { dateOf } from './central-model.js';
import { odds, shortTipster } from './polymarket-paper-engine.js';
import { cash, linkTo, retryText, signed, stamp, tone, type Entry } from './trial-model.js';

const scheduleLabels = {
  manual: 'Horário corrigido manualmente',
  game: 'Início da partida',
  market: 'Início informado no contrato',
  event: 'Agenda do evento',
  round: 'Início da rodada',
  flexible: 'Sem horário fixo',
  conflict: 'Horários divergentes',
  unavailable: 'Consulta indisponível',
  pending: 'Horário a confirmar',
};
function missingStart(r: Entry) {
  return r.schedule && ['flexible', 'conflict', 'unavailable'].includes(r.schedule)
    ? scheduleLabels[r.schedule]
    : scheduleLabels.pending;
}

const precise = (n: number) =>
  n.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 5,
  });
function RecordDetails({ entry: r }: { entry: Entry }) {
  const closed = r.pnl != null;
  const gross = r.received ?? 0;
  const fees = r.fees ?? r.entryFee;
  const diff = gross - r.stake - fees;
  const ref = r.price ? 1 / r.price : null;
  const check = closed && r.received != null && Math.abs(diff - r.pnl!) <= 0.00001;
  const delta = ref !== null ? r.odd - ref : undefined;
  return (
    <div className="tr-record">
      <dl>
        <div>
          <dt>Sinal · Brasília</dt>
          <dd>{r.signal ? stamp(r.signal, true) : '—'}</dd>
        </div>
        <div>
          <dt>Entrada · Brasília</dt>
          <dd>{stamp(r.at, true)}</dd>
        </div>
        <div>
          <dt>Tempo de espera</dt>
          <dd>{r.signal != null ? odds.format((r.at - r.signal) / 1000) + ' s' : '—'}</dd>
        </div>
        <div>
          <dt>Horário do evento</dt>
          <dd>
            {r.start && Number.isFinite(Date.parse(r.start)) ? (
              <>
                {stamp(Date.parse(r.start))}
                {r.schedule && <small>{scheduleLabels[r.schedule]}</small>}
              </>
            ) : (
              <>
                {missingStart(r)}
                <small>Calendário pela data da entrada</small>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Odd do sinal</dt>
          <dd>{ref ? odds.format(ref) : '—'}</dd>
        </div>
        <div>
          <dt>Odd de entrada</dt>
          <dd>
            {odds.format(r.odd)}{' '}
            {delta != null && (
              <small>
                ({delta > 0 ? '+' : ''}
                {odds.format(delta)})
              </small>
            )}
          </dd>
        </div>
        <div>
          <dt>Cotas compradas</dt>
          <dd>{(r.stake * r.odd).toLocaleString('pt-BR', { maximumFractionDigits: 5 })}</dd>
        </div>
        <div>
          <dt>Saída</dt>
          <dd>
            {r.reason ?? (r.filled ? 'Venda parcial' : 'Em aberto')}{' '}
            {r.settled && <small>{stamp(r.settled, true)}</small>}
          </dd>
        </div>
      </dl>
      <div className="tr-equation">
        <span>
          Retorno bruto<b>{r.received != null ? precise(gross) : '—'}</b>
        </span>
        <span>
          Valor apostado<b>{cash(r.stake)}</b>
        </span>
        <span>
          Taxa de entrada<b>{precise(r.entryFee)}</b>
        </span>
        <span>
          Taxa de saída<b>{precise(Math.max(0, fees - r.entryFee))}</b>
        </span>
        <span>
          Líquido<b className={tone(r.pnl ?? 0)}>{closed ? precise(r.pnl!) : '—'}</b>
        </span>
      </div>
      {closed ? (
        <small className={check ? 'up' : 'down'}>
          {check
            ? '✓ Resultado conferido com o retorno bruto, a entrada e as duas taxas.'
            : 'Revisar a diferença entre retorno, custo e taxas.'}
        </small>
      ) : (
        <small>
          {r.filled ? odds.format(r.filled) + ' cotas vendidas. ' : ''}O líquido só é contabilizado
          quando a posição é encerrada.
        </small>
      )}
      {!closed && (
        <small>
          {r.exitQuote && Date.now() - r.exitQuote.at < 300000
            ? 'Saída estimada após taxa ' +
              precise(r.exitQuote.proceeds) +
              ' · Resultado estimado ' +
              precise(r.exitQuote.proceeds + gross - r.stake - fees) +
              ' · Livro às ' +
              stamp(r.exitQuote.at, true)
            : 'Sem cotação recente para venda integral.'}
        </small>
      )}
      {r.lab && (
        <details className="lab-trace">
          <summary>Auditar execução · {r.lab.attempts} avaliações</summary>
          <p>
            Coleta {stamp(r.lab.seen, true)} · Primeiro livro{' '}
            {r.lab.firstBook ? stamp(r.lab.firstBook, true) : '—'} · Oferta usada{' '}
            {r.lab.bookAt ? stamp(r.lab.bookAt, true) : '—'}
          </p>
          <p>
            Odds {odds.format(r.lab.minOdd)} a {odds.format(r.lab.maxOdd)} · Queda máxima{' '}
            {odds.format(r.lab.drop)} ·{' '}
            {r.lab.queuedAt
              ? 'Espera por liquidez desde ' + stamp(r.lab.queuedAt, true)
              : 'Sem espera por liquidez'}
          </p>
          {r.dataRetry && <p>{retryText(r.dataRetry)}</p>}
          {r.lab.quotes.map((q) => (
            <p key={q.seconds}>
              +{q.seconds} s · {stamp(q.at, true)} ·{' '}
              {q.cost !== undefined ? precise(q.cost) + ' por cota com taxa' : q.reason}
            </p>
          ))}
          {r.lab.credits.map((c, i) => (
            <p key={i}>
              {stamp(c.at, true)} · {c.kind} · {odds.format(c.shares)} cotas · Bruto{' '}
              {precise(c.gross)} · Taxa {precise(c.fee)}
            </p>
          ))}
          {r.lab.holdNet !== undefined && (
            <p>
              Até a resolução {signed(r.lab.holdNet)} · Venda a 99,9¢ {signed(r.lab.targetNet!)} ·
              Proporcional {r.lab.incomplete ? 'dados incompletos' : signed(r.lab.followNet!)}
            </p>
          )}
        </details>
      )}
      {r.token && <small className="tr-token">ID da seleção · {r.token}</small>}
    </div>
  );
}
export function Entries({
  report,
  waiting,
  category,
  individual,
}: {
  report: TrialReport;
  waiting: boolean;
  category: string;
  individual: boolean;
}) {
  if (waiting)
    return (
      <div className="tr-entries">
        <p>
          Até 15 minutos a partir do sinal, sem reservar saldo. Se faltarem dados, o bot faz até
          três novas consultas. A espera termina antes se a rodada de Bitcoin acabar.
        </p>
        {report.pending?.map((r) => (
          <div className="tr-wait" key={r.wallet + r.token}>
            <span>
              {r.market} <b>· {r.side}</b>
              {r.previousSettled && (
                <small>Reentrada · Saída anterior em {stamp(r.previousSettled, true)}</small>
              )}
              <small>
                {r.category} · <a href={linkTo(r.wallet, category)}>{shortTipster(r.name)}</a>
              </small>
            </span>
            <span>
              Odd {odds.format(1 / r.price)}
              <small>Sinal às {stamp(r.signal, true).slice(-8)}</small>
            </span>
            <span>
              Até{' '}
              {stamp(Math.min(r.signal + 900000, (r.lab?.round ?? Infinity) + 300000), true).slice(
                -8,
              )}
              {r.waitReason !== r.dataRetry?.reason && <small>{r.waitReason}</small>}
              {r.dataRetry && <small>{retryText(r.dataRetry)}</small>}
            </span>
          </div>
        ))}
        {!report.pending?.length && <div className="tr-blank">Nenhum sinal nesta fila.</div>}
      </div>
    );
  return (
    <div className="tr-entries">
      {report.latest.map((r, i) => (
        <details key={[r.wallet, r.token, r.at, r.token ? '' : i].join('-')}>
          <summary>
            <span>
              <b>
                {r.market} <em>· {r.side}</em>
              </b>
              {r.previousSettled && (
                <small>
                  Reentrada · {r.cycle}ª compra · Saída anterior em {stamp(r.previousSettled, true)}
                </small>
              )}
              <small>
                {r.start && Number.isFinite(Date.parse(r.start))
                  ? 'Evento ' + stamp(Date.parse(r.start))
                  : missingStart(r) + ' · Entrada ' + stamp(r.at)}{' '}
                · {r.category}
                {!individual && ' · ' + shortTipster(r.name)}
              </small>
              {r.start &&
                Number.isFinite(Date.parse(r.start)) &&
                dateOf(Date.parse(r.start)).slice(0, 7) !== dateOf(r.at).slice(0, 7) && (
                  <small className="tr-other-month">
                    Entrada em {dateOf(r.at).split('-').reverse().join('/')} · outro mês
                  </small>
                )}
            </span>
            <span>
              {cash(r.stake)}
              <small>Odd {odds.format(r.odd)}</small>
            </span>
            <span className={tone(r.pnl ?? 0)}>
              {r.pnl != null ? signed(r.pnl) : 'Em aberto'}
              <small>
                {r.reason ??
                  (r.filled
                    ? 'Venda parcial'
                    : r.exitQuote && Date.now() - r.exitQuote.at < 300000
                      ? 'Venda est. ' + cash(r.exitQuote.proceeds)
                      : 'Simulação')}
              </small>
            </span>
            <i aria-hidden="true">⌄</i>
          </summary>
          <RecordDetails entry={r} />
          {!individual && r.wallet && (
            <a href={linkTo(r.wallet, category)}>Auditar {shortTipster(r.name)} →</a>
          )}
        </details>
      ))}
      {!report.latest.length && <div className="tr-blank">Nenhuma entrada neste recorte.</div>}
    </div>
  );
}
