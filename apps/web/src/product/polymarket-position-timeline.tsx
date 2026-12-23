import { useState } from 'react';
import { positionCost, positionEntryTime, type RealPosition } from '@stakeframe/shared';
import { receiptTitle, useBotReceipts } from './polymarket-delivery.js';
const stamp = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'America/Sao_Paulo',
});
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const qty = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 });
type PositionEvent = { key: string; at: number; title: string; detail?: string };
export function positionEvents(row: RealPosition): PositionEvent[] {
  const events: PositionEvent[] = [];
  events.push({
    key: 'signal',
    at: row.signalAt ?? row.at,
    title: 'Sinal do tipster',
    detail: row.trader + (row.signalOdd ? ' · Odd ' + qty.format(row.signalOdd) : ''),
  });
  if (row.observedAt != null)
    events.push({ key: 'observed', at: row.observedAt, title: 'Sinal recebido pelo coletor' });
  if (row.decisionAt != null)
    events.push({
      key: 'decision',
      at: row.decisionAt,
      title: 'Entrada selecionada para validação',
    });
  events.push({
    key: 'buy',
    at: positionEntryTime(row),
    title:
      row.executedAt !== undefined
        ? 'Compra confirmada'
        : 'Compra confirmada · horário de execução indisponível',
    detail:
      money.format(positionCost(row)) +
      ' · ' +
      qty.format(row.shares) +
      ' cotas · Odd ' +
      qty.format(row.odd) +
      ' · Taxa ' +
      (row.entryFees == null ? 'a conferir' : money.format(row.entryFees)),
  });
  if (row.lastEntryAt !== undefined && row.lastEntryAt > row.at)
    events.push({ key: 'reinforcement', at: row.lastEntryAt, title: 'Último reforço registrado' });
  const statuses = {
    pending: 'Aguardando confirmação da venda',
    missing: 'Ordem de venda não localizada na Polymarket',
    rejected: 'Venda sem execução',
    confirmed: 'Venda confirmada pela Polymarket',
  };
  for (const check of row.saleChecks ?? []) {
    if (check.sentAt !== undefined)
      events.push({
        key: 'sent:' + check.intentId,
        at: check.sentAt,
        title: 'Tentativa de venda',
        ...(check.orderId && { detail: check.orderId }),
      });
    events.push({
      key: 'checked:' + check.intentId,
      at: check.checkedAt,
      title: statuses[check.status],
      detail: 'Última conferência da ordem',
    });
  }
  const sales = [...(row.sales ?? [])];
  if (row.targetSale && !sales.some((s) => s.orderId === row.targetSale!.orderId))
    sales.push({ ...row.targetSale, target: true });
  for (const sale of sales)
    events.push({
      key: 'sell:' + sale.orderId,
      at: sale.at,
      title: sale.target ? 'Venda automática a 99,9¢' : 'Venda pelo bot',
      detail:
        qty.format(sale.shares) +
        ' cotas · Recebido ' +
        money.format(sale.received) +
        ' · Taxa ' +
        (sale.fee == null ? 'a conferir' : qty.format(sale.fee) + ' USDC'),
    });
  for (const sale of row.manualSales ?? [])
    events.push({
      key: 'manual:' + sale.transactionHash,
      at: sale.at,
      title: 'Venda manual conciliada',
      detail: [
        sale.shares === undefined ? '' : qty.format(sale.shares) + ' cotas',
        sale.received === undefined ? '' : 'Recebido ' + money.format(sale.received),
        sale.fee === undefined ? 'Taxa a conferir' : 'Taxa ' + qty.format(sale.fee) + ' USDC',
        sale.transactionHash,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  if (row.marketResolvedAt !== undefined)
    events.push({ key: 'resolution', at: row.marketResolvedAt, title: 'Mercado resolvido' });
  if (row.settledAt !== undefined)
    events.push({
      key: 'settled',
      at: row.settledAt,
      title: row.redemptionTx
        ? 'Prêmio resgatado'
        : row.resolvedLoss
          ? 'Perda liquidada'
          : 'Posição encerrada',
      detail: [
        row.pnl === undefined ? '' : 'Resultado líquido ' + money.format(row.pnl),
        row.redemptionTx,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  return events.sort((a, b) => a.at - b.at);
}
export function PositionTimeline({ row }: { row: RealPosition }) {
  const [page, setPage] = useState(1);
  const receipts = useBotReceipts(page, row.orderId);
  const events = positionEvents(row);
  for (const item of receipts.data?.items ?? [])
    events.push({
      key: 'telegram:' + item.key,
      at: Date.parse(item.updatedAt ?? item.createdAt),
      title: 'Telegram · ' + receiptTitle(item),
      detail: item.messageId ? 'Mensagem ' + item.messageId : 'Registro de envio',
    });
  const sold = row.exit?.filled ?? 0;
  return (
    <section className="bot-inspection" aria-label="Linha do tempo">
      <h3>Linha do tempo</h3>
      {row.exit && (
        <p>
          {qty.format(sold)} cotas vendidas · Recebido em vendas {money.format(row.exit.proceeds)}
          {row.pnl === undefined &&
            ' · Restam ' + qty.format(Math.max(0, row.shares - sold)) + ' cotas'}
        </p>
      )}
      <ol className="bot-event-list">
        {events
          .sort((a, b) => a.at - b.at)
          .map((event) => (
            <li key={event.key}>
              <time dateTime={new Date(event.at).toISOString()}>{stamp.format(event.at)}</time>
              <strong>{event.title}</strong>
              {event.detail && <small>{event.detail}</small>}
            </li>
          ))}
      </ol>
      {receipts.isError && <p role="status">Recibos do Telegram indisponíveis.</p>}
      {receipts.isSuccess && !receipts.data.items.length && (
        <small>Sem recibo vinculado a esta ordem.</small>
      )}
      {(page > 1 || receipts.data?.more) && (
        <div>
          <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Recibos mais recentes
          </button>{' '}
          <button type="button" disabled={!receipts.data?.more} onClick={() => setPage(page + 1)}>
            Recibos anteriores
          </button>
        </div>
      )}
    </section>
  );
}
