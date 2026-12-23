import './polymarket-inspection.css';
import { useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  botPositionHref,
  telegramReceiptRetrySchema,
  telegramReceiptPageSchema,
  type TelegramReceipt,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { request } from './api.js';
import { ReviewPart, BatchTotals } from './trial-deliveries.js';

const names = {
  entry: 'Abertura',
  close: 'Encerramento',
  sale: 'Venda a 99,9¢',
  hourly: 'Relatório da hora',
  daily: 'Resumo diário',
  test: 'Teste de conexão',
  'trial-delay': 'Teste · Atraso na coleta',
};
const states = {
  pending: 'Na fila',
  sending: 'Enviando',
  sent: 'Aceito pelo Telegram',
  failed: 'Falhou',
  unconfirmed: 'Sem confirmação',
};
const issueNames: Record<string, string> = {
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

type ReceiptMode = 'real' | 'test';
export function isTrialReceipt(item: TelegramReceipt) {
  return Boolean(item.trial) || item.kind === 'trial-delay';
}
export function receiptHref(item: TelegramReceipt) {
  return '#pm-telegram?receipt=' + encodeURIComponent(item.key);
}
export function receiptTitle(item: TelegramReceipt) {
  const status =
    item.state === 'sent' && item.messageId === null ? 'Envio registrado' : states[item.state];
  return (
    (item.trial ? 'Teste · ' : '') +
    (item.kind ? names[item.kind] : 'Aviso legado') +
    ' · ' +
    status
  );
}

export function useBotReceipts(
  page: number,
  orderId?: string,
  issues = false,
  mode?: ReceiptMode,
  key?: string,
) {
  const params = new URLSearchParams({ page: String(page) });
  if (orderId) params.set('orderId', orderId);
  if (issues) params.set('issues', '1');
  if (mode) params.set('mode', mode);
  if (key) params.set('key', key);
  return useQuery({
    queryKey: ['product', 'bot-receipts', orderId ?? null, page, issues, mode ?? null, key ?? null],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/telegram-receipts?' + params, telegramReceiptPageSchema, {
        signal,
      }),
    refetchInterval: 10000,
  });
}

function onHashChange(notify: () => void) {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
}
export function useBotHash() {
  return useSyncExternalStore(
    onHashChange,
    () => location.hash,
    () => '',
  );
}
export function DeliveryReceipts({ mode = 'real' }: { mode?: ReceiptMode }) {
  const hash = useBotHash();
  const requested = new URLSearchParams(hash.split('?')[1]).get('receipt');
  if (requested !== null && !/^[a-f0-9]{64}$/.test(requested))
    return (
      <p role="alert">
        Recibo inválido. <a href="#pm-telegram">Ver recibos</a>
      </p>
    );
  return <ReceiptList key={requested ?? mode} defaultMode={mode} focused={requested} />;
}
function ReceiptList({
  defaultMode,
  focused,
}: {
  defaultMode: ReceiptMode;
  focused: string | null;
}) {
  const [mode, setMode] = useState(defaultMode);
  const [page, setPage] = useState(1);
  const [feedback, setFeedback] = useState('');
  const [issues, filter] = useState(false);
  const query = useBotReceipts(
    page,
    undefined,
    issues,
    focused ? undefined : mode,
    focused ?? undefined,
  );
  const receipts = query.data?.items.filter((item) =>
    focused ? item.key === focused : isTrialReceipt(item) === (mode === 'test'),
  );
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
      await client.invalidateQueries({ queryKey: ['product', 'central', 'receipts'] });
    },
    onError: () => setFeedback('Não foi possível solicitar o reenvio.'),
  });
  return (
    <section aria-labelledby="bot-receipts-title" className="bot-inspection">
      <h3 id="bot-receipts-title">{focused ? 'Recibo do Telegram' : 'Recibos do Telegram'}</h3>
      {focused ? (
        <a href="#pm-telegram">Ver todos os recibos →</a>
      ) : (
        <div className="paper-log-controls">
          <label className="paper-select">
            Modo dos recibos
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value === 'test' ? 'test' : 'real');
                setPage(1);
                setFeedback('');
              }}
            >
              <option value="real">Real</option>
              <option value="test">Teste</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={issues}
              onChange={(e) => {
                filter(e.target.checked);
                setPage(1);
              }}
            />{' '}
            Somente falhas e envios sem confirmação
          </label>
          {mode === 'test' && <a href="#pm-bot-results?lab=health">Conferir lotes do teste →</a>}
        </div>
      )}
      {query.isError && (
        <p role="alert">
          Não foi possível atualizar os recibos.{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        </p>
      )}
      {query.isPending && <p role="status">Consultando envios…</p>}
      {receipts &&
        (receipts.length ? (
          <ol className="bot-event-list">
            {receipts.map((item) => (
              <li key={item.key}>
                <strong>{receiptTitle(item)}</strong>
                {focused ? (
                  <small>
                    {isTrialReceipt(item) ? 'Modo teste' : 'Modo real'} · Recibo{' '}
                    {item.key.slice(0, 8)}
                  </small>
                ) : (
                  <a href={receiptHref(item)}>Ver recibo</a>
                )}
                <small>
                  {stamp.format(new Date(item.updatedAt ?? item.createdAt))} · {item.attempts}{' '}
                  tentativa(s){item.destination && ' · Destino ' + item.destination}
                  {item.messageId && ' · Mensagem ' + item.messageId}
                </small>
                {item.trial && (
                  <>
                    <small>
                      {stamp.format(item.trial.at)} ·{' '}
                      {item.trial.audit ? 'Lote ' + item.trial.audit.id + ' · ' : ''}Parte{' '}
                      {item.trial.part}
                      {item.trial.audit ? ' de ' + item.trial.audit.parts : ''}
                    </small>
                    {item.trial.audit && (
                      <details>
                        <summary>Valores do lote</summary>
                        <BatchTotals audit={item.trial.audit} entry={item.kind === 'entry'} />
                        {!!item.trial.audit.differences.length && (
                          <small>
                            Conferir divergência em {item.trial.audit.differences.join(', ')}
                          </small>
                        )}
                      </details>
                    )}
                    {item.state === 'unconfirmed' && (
                      <>
                        <small>Confira no Telegram. A conferência não reenvia a mensagem.</small>
                        <ReviewPart receipt={item.key} reviewed={item.trial.reviewed} />
                      </>
                    )}
                  </>
                )}
                {item.issue && <small>{issueNames[item.issue] ?? 'Falha de entrega'}</small>}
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
          <p>
            {focused
              ? 'Recibo não encontrado nesta conta.'
              : issues
                ? 'Nenhuma pendência nesta página.'
                : 'Nenhum recibo nesta página.'}
          </p>
        ))}
      {!focused && (page > 1 || query.data?.more) && (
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
