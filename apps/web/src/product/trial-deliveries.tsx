import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { telegramReceiptReviewSchema, type TrialReport, type TrialAudit } from '@stakeframe/shared';
import { request } from './api.js';
import { cash, signed, percent, stamp } from './trial-model.js';
import { Button } from '../components/ui/button.js';
import './trial-health.css';
type Batch = NonNullable<NonNullable<TrialReport['health']>['batches']>[number];
const kinds = { entry: 'Entradas', hourly: 'Resumo da hora', daily: 'Fechamento diário' };
const states = {
  sent: 'Aceita',
  sending: 'Em envio',
  pending: 'Pendente',
  failed: 'Falha confirmada',
  unconfirmed: 'Sem confirmação',
};

export function ReviewPart({ receipt, reviewed }: { receipt: string; reviewed: number | null }) {
  const cache = useQueryClient();
  const review = useMutation({
    mutationFn: () =>
      request(
        '/api/v1/polymarket/telegram-receipts/' + receipt + '/review',
        telegramReceiptReviewSchema,
        { method: 'POST' },
      ),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['product', 'bot-receipts'] }),
        cache.invalidateQueries({ queryKey: ['polymarket', 'paper-trial'] }),
        cache.invalidateQueries({ queryKey: ['product', 'central', 'receipts'] }),
      ]);
    },
  });
  if (reviewed !== null) return <small>Conferida em {stamp(reviewed)} · sem reenvio</small>;
  return (
    <div>
      <Button variant="secondary" disabled={review.isPending} onClick={() => review.mutate()}>
        Marcar como conferida
      </Button>
      {review.isError && <small role="alert">Não foi possível registrar a conferência.</small>}
      {review.isSuccess && (
        <small role="status">
          {review.data.reviewed ? 'Conferência registrada.' : 'Confira o estado atualizado.'}
        </small>
      )}
    </div>
  );
}

export function BatchTotals({ audit: a, entry }: { audit: TrialAudit; entry: boolean }) {
  return (
    <div className="th-figures">
      <div>
        <small>Entradas</small>
        <strong>
          {a.entries} · {cash(a.stake)}
        </strong>
      </div>
      <div>
        <small>{entry ? 'Taxas de entrada' : 'Taxas do período'}</small>
        <strong>{cash(a.fees)}</strong>
      </div>
      {!entry && (
        <>
          <div>
            <small>Liquidações · {a.closed}</small>
            <strong>
              {signed(a.net)} · ROI {percent(a.net, a.cost)}
            </strong>
          </div>
          <div>
            <small>Em aberto no corte</small>
            <strong>{a.open}</strong>
          </div>
          {a.eventNet !== null && (
            <div>
              <small>Por data do evento · {a.eventCount}</small>
              <strong>{signed(a.eventNet)}</strong>
            </div>
          )}
        </>
      )}
    </div>
  );
}
const issue = (b: Batch) =>
  b.incomplete ||
  !!b.audit?.differences.length ||
  b.items.some((p) => p.state === 'failed' || (p.state === 'unconfirmed' && p.reviewed === null));
export function DeliveryBatches({ batches }: { batches: Batch[] }) {
  const [filter, choose] = useState('all');
  const [limit, show] = useState(6);
  const flagged = batches.filter(issue);
  const list =
    filter === 'all'
      ? batches
      : filter === 'issues'
        ? flagged
        : batches.filter((b) => b.kind === filter);
  return (
    <div className="th-batches">
      <div className="lab-line">
        <h3>Conferência por lote</h3>
        <select
          aria-label="Filtrar lotes"
          value={filter}
          onChange={(e) => {
            choose(e.target.value);
            show(6);
          }}
        >
          <option value="all">Todos os lotes ({batches.length})</option>
          <option value="issues">Lotes para conferir ({flagged.length})</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <small>
        Valores do teste no horário de Brasília. O contador mostra as partes aceitas pelo Telegram
        sobre o total do lote. O aceite não confirma a leitura.
      </small>
      {list.slice(0, limit).map((b) => {
        const a = b.audit;
        const sent = b.items.filter((p) => p.state === 'sent').length;
        const total = a?.parts ?? b.items.length;
        const label = b.incomplete
          ? 'Partes inconsistentes'
          : a?.differences.length
            ? 'Valores divergentes'
            : issue(b)
              ? 'Conferir entrega'
              : b.items.some((p) => p.state === 'pending' || p.state === 'sending')
                ? 'Em andamento'
                : sent === total
                  ? a
                    ? 'Aceito'
                    : 'Histórico parcial'
                  : 'Conferido manualmente';
        return (
          <details key={b.kind + b.at} className="th-lot">
            <summary>
              <span>
                {kinds[b.kind]} · {stamp(b.at)}
              </span>{' '}
              <strong className={issue(b) ? 'th-warn' : sent === total ? 'th-good' : ''}>
                {label} · {sent}/{a ? total : '?'}
              </strong>
            </summary>
            {a ? (
              <>
                <small>
                  Lote {a.id} · {stamp(a.from)} até {stamp(b.at)}
                </small>
                <BatchTotals audit={a} entry={b.kind === 'entry'} />
                {a.differences.length ? (
                  <b className="th-warn">
                    Divergência com os registros de teste em {a.differences.join(', ')}
                  </b>
                ) : (
                  <small>Entradas, valores e taxas conferidos com o histórico nesse horário.</small>
                )}
                {b.kind !== 'entry' && (
                  <small>
                    O líquido inclui taxas. O calendário considera a data do evento e pode mudar com
                    liquidações posteriores.
                  </small>
                )}
              </>
            ) : (
              <small>Envio anterior à auditoria de valores. Total de partes desconhecido.</small>
            )}
            {b.incomplete && (
              <b className="th-warn">Numeração ou quantidade de partes inconsistente.</b>
            )}
            {b.items.map((p) => (
              <div className="lab-line" key={p.part}>
                <span>
                  Parte {p.part} · {states[p.state]}
                  {p.state === 'unconfirmed' && p.reviewed === null && (
                    <small>Confira no Telegram. Esta ação não reenvia a mensagem.</small>
                  )}
                </span>
                {p.state === 'unconfirmed' && <ReviewPart receipt={p.key} reviewed={p.reviewed} />}
                {p.state === 'failed' && <a href="#pm-telegram">Ver opções de reenvio →</a>}
              </div>
            ))}
          </details>
        );
      })}
      {!list.length && <small>Nenhum lote neste filtro.</small>}
      {list.length > limit && (
        <button type="button" className="th-refresh" onClick={() => show(limit + 12)}>
          Mostrar mais lotes
        </button>
      )}
      <a href="#pm-telegram">Configurações e recibos do Telegram →</a>
    </div>
  );
}
