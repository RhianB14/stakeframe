import './polymarket-inspection.css';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  botPositionHref,
  telegramReceiptRetrySchema,
  telegramReceiptPageSchema,
  type TelegramReceipt,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { request } from './api.js';

const names = {
  entry: 'Abertura',
  close: 'Encerramento',
  sale: 'Venda a 99,9¢',
  hourly: 'Relatório da hora',
  daily: 'Resumo diário',
  test: 'Teste de conexão',
};
const states = {
  pending: 'Na fila',
  sending: 'Enviando',
  sent: 'Aceito pelo Telegram',
  failed: 'Falhou',
  unconfirmed: 'Sem confirmação',
};
const issues: Record<string, string> = {
  'confirmation-timeout': 'Prazo de confirmação encerrado',
  'rate-limit': 'Limite temporário do Telegram',
  'destination-rejected': 'Envio recusado pelo Telegram',
  'response-unknown': 'Resposta inconclusiva',
};
const stamp = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'America/Sao_Paulo',
});

export function receiptTitle(item: TelegramReceipt) {
  const status =
    item.state === 'sent' && item.messageId === null ? 'Envio registrado' : states[item.state];
  return (item.kind ? names[item.kind] : 'Aviso legado') + ' · ' + status;
}

export function useBotReceipts(page: number, orderId?: string) {
  const params = new URLSearchParams({ page: String(page) });
  if (orderId) params.set('orderId', orderId);
  return useQuery({
    queryKey: ['product', 'bot-receipts', orderId ?? null, page],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/telegram-receipts?' + params, telegramReceiptPageSchema, {
        signal,
      }),
    refetchInterval: 10000,
  });
}

export function DeliveryReceipts() {
  const [page, setPage] = useState(1);
  const [feedback, setFeedback] = useState('');
  const query = useBotReceipts(page);
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: (key: string) =>
      request(
        '/api/v1/polymarket/telegram-receipts/' + key + '/retry',
        telegramReceiptRetrySchema,
        { method: 'POST' },
      ),
    onSuccess: async (result) => {
      setFeedback(result.queued ? 'Aviso recolocado na fila.' : 'O estado do aviso já mudou.');
      await client.invalidateQueries({ queryKey: ['product', 'bot-receipts'] });
    },
    onError: () => setFeedback('Não foi possível solicitar o reenvio.'),
  });
  return (
    <section aria-labelledby="bot-receipts-title" className="bot-inspection">
      <h3 id="bot-receipts-title">Recibos do Telegram</h3>
      {query.isError && (
        <p role="alert">
          Não foi possível atualizar os recibos.{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        </p>
      )}
      {query.isPending && <p role="status">Consultando envios…</p>}
      {query.data &&
        (query.data.items.length ? (
          <ol className="bot-event-list">
            {query.data.items.map((item) => (
              <li key={item.key}>
                <strong>{receiptTitle(item)}</strong>
                <small>
                  {stamp.format(new Date(item.updatedAt ?? item.createdAt))} · {item.attempts}{' '}
                  tentativa(s){item.destination && ' · Destino ' + item.destination}
                  {item.messageId && ' · Mensagem ' + item.messageId}
                </small>
                {item.issue && <small>{issues[item.issue] ?? 'Falha de entrega'}</small>}
                {item.state === 'pending' && item.attempts > 0 && item.nextAttemptAt && (
                  <small>
                    Próxima tentativa a partir de {stamp.format(new Date(item.nextAttemptAt))}
                  </small>
                )}
                {item.orderId && <a href={botPositionHref(item.orderId)}>Ver aposta</a>}
                {item.canRetry && (
                  <Button
                    variant="secondary"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate(item.key)}
                  >
                    Tentar reenviar
                  </Button>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p>Nenhum recibo nesta página.</p>
        ))}
      {(page > 1 || query.data?.more) && (
        <nav aria-label="Páginas de recibos">
          <Button variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Anterior
          </Button>{' '}
          Página {page}{' '}
          <Button
            variant="secondary"
            disabled={!query.data?.more}
            onClick={() => setPage(page + 1)}
          >
            Próxima
          </Button>
        </nav>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
