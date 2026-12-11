import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  commandResultSchema,
  dotAccessSavedSchema,
  dotAccessStatusSchema,
  dotBetsSchema,
  dotBotBetsSchema,
  dotManualEditSchema,
  dotBotEditSchema,
  formatPolymarketEventTime,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { ApiFailure, localDateTime, localInstant, request } from './api.js';
import { recommendationSportOf } from './polymarket-sports.js';
import './dot-bet-editor.css';

const base = '/api/v1/dot-bets';
const timezone = 'America/Sao_Paulo';

type ManualData = ReturnType<typeof dotBetsSchema.parse>;
type ManualBet = ManualData['manual'][number];
type BotBet = ReturnType<typeof dotBotBetsSchema.parse>['items'][number];

function send<T>(
  url: string,
  schema: { parse: (input: unknown) => T },
  body: unknown,
  key?: string,
) {
  return request(
    url,
    schema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify(body),
    },
    { decorative: true },
  );
}

export function DotBetEditor() {
  const cache = useQueryClient();
  const [tab, setTab] = useState<'manual' | 'polymarket'>('manual');
  const [page, setPage] = useState(1);
  const [manual, setManual] = useState<{ bet: ManualBet; data: ManualData }>();
  const [bot, setBot] = useState<BotBet>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const manualList = useQuery({
    queryKey: ['dot-bets', 'manual', page],
    queryFn: () => request(base + '/manual?page=' + page, dotBetsSchema, {}, { decorative: true }),
    enabled: tab === 'manual',
    retry: false,
  });
  const botList = useQuery({
    queryKey: ['dot-bets', 'polymarket', page],
    queryFn: () =>
      request(base + '/polymarket?page=' + page, dotBotBetsSchema, {}, { decorative: true }),
    enabled: tab === 'polymarket',
    retry: false,
  });
  const list = tab === 'manual' ? manualList : botList;
  const locked = list.error instanceof ApiFailure && list.error.status === 401;

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get('code') ?? '').trim();
    setBusy(true);
    setMessage('');
    try {
      await send(base + '/session', dotAccessStatusSchema, { code });
      form.reset();
      await cache.invalidateQueries({ queryKey: ['dot-bets'] });
    } catch {
      setMessage(
        'O código não foi aceito. Confira se ele está correto, ainda está válido e nunca foi usado.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function save(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await action();
      setManual(undefined);
      setBot(undefined);
      setMessage('Aposta atualizada.');
      await cache.invalidateQueries({ queryKey: ['dot-bets'] });
    } catch (error) {
      if (error instanceof ApiFailure && (error.status === 401 || error.status === 409)) {
        setManual(undefined);
        setBot(undefined);
        await cache.invalidateQueries({ queryKey: ['dot-bets'] });
      }
      setMessage(
        error instanceof Error && error.name === 'ZodError'
          ? 'Confira os valores e os campos obrigatórios.'
          : error instanceof Error
            ? error.message
            : 'Falha ao atualizar.',
      );
    } finally {
      setBusy(false);
    }
  }

  function choose(next: typeof tab) {
    setManual(undefined);
    setBot(undefined);
    setMessage('');
    setPage(1);
    setTab(next);
  }

  return (
    <main className="dot-bet-editor">
      <header>
        <span>StakeFrame</span>
        <h1>Editor de apostas do Dot</h1>
      </header>
      {locked ? (
        <form className="dot-editor-card" onSubmit={(event) => void signIn(event)}>
          <label>
            Código de acesso
            <input name="code" type="password" autoComplete="off" autoCapitalize="none" required />
          </label>
          <Button type="submit" disabled={busy}>
            Acessar editor
          </Button>
        </form>
      ) : manual ? (
        <ManualFields
          key={manual.bet.id}
          bet={manual.bet}
          data={manual.data}
          busy={busy}
          cancel={() => setManual(undefined)}
          save={save}
        />
      ) : bot ? (
        <BotFields
          key={bot.orderId}
          bet={bot}
          busy={busy}
          cancel={() => setBot(undefined)}
          save={save}
        />
      ) : (
        <>
          <nav aria-label="Origem da aposta">
            <Button aria-pressed={tab === 'manual'} onClick={() => choose('manual')}>
              Registros manuais
            </Button>{' '}
            <Button aria-pressed={tab === 'polymarket'} onClick={() => choose('polymarket')}>
              Polymarket
            </Button>
          </nav>
          {list.isPending && <p role="status">Carregando apostas…</p>}
          {list.isError && <p role="alert">Não foi possível consultar as apostas.</p>}
          {tab === 'manual' &&
            manualList.data?.manual.map((bet) => (
              <div className="dot-editor-row" key={bet.id}>
                <span>
                  <small>#{bet.ticketNumber}</small> {bet.selections[0]?.event} ·{' '}
                  {bet.selections[0]?.selection}
                </span>
                <Button
                  variant="secondary"
                  disabled={bet.state === 'cancelled' || bet.completionState === 'incomplete'}
                  onClick={() => {
                    setBot(undefined);
                    setManual({ bet, data: manualList.data! });
                  }}
                >
                  Editar aposta {bet.ticketNumber}
                </Button>
              </div>
            ))}
          {tab === 'polymarket' &&
            botList.data?.items.map((bet) => (
              <div className="dot-editor-row" key={bet.orderId}>
                <div>
                  <span>
                    {bet.label || bet.market} · {bet.side}
                  </span>
                  <div className="dot-editor-details">
                    <small>{botSport(bet) || 'Esporte não informado'}</small>
                    <BotEventTime bet={bet} />
                  </div>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setManual(undefined);
                    setBot(bet);
                  }}
                >
                  Editar {bet.side}
                </Button>
              </div>
            ))}
          {list.isSuccess && list.data.total === 0 && <p>Nenhuma aposta nesta lista.</p>}
          {list.isSuccess && list.data.total > 25 && (
            <nav aria-label="Páginas de apostas">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Anterior
              </Button>{' '}
              <span>Página {page}</span>{' '}
              <Button
                variant="secondary"
                disabled={page * 25 >= list.data.total}
                onClick={() => setPage(page + 1)}
              >
                Próxima
              </Button>
            </nav>
          )}
        </>
      )}
      <p role="status">{message}</p>
    </main>
  );
}

type Controls = {
  busy: boolean;
  cancel: () => void;
  save: (action: () => Promise<unknown>) => Promise<void>;
};

function FormActions({ busy, cancel }: Pick<Controls, 'busy' | 'cancel'>) {
  return (
    <div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Salvando…' : 'Salvar alterações'}
      </Button>{' '}
      <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>
        Voltar
      </Button>
    </div>
  );
}

function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  return (name: string) => String(data.get(name) ?? '').trim();
}

function ManualFields({ bet, data, ...controls }: Controls & { bet: ManualBet; data: ManualData }) {
  const financial = bet.state === 'open' && bet.remaining === bet.stake;
  const currentBook = bet.bookmakerId ?? '';
  const placed = localDateTime(bet.placedAt, timezone);
  return (
    <form
      className="dot-editor-card"
      aria-label={`Editar aposta ${bet.ticketNumber}`}
      onSubmit={(event) => {
        const field = formValues(event);
        const key = crypto.randomUUID();
        void controls.save(async () => {
          const selections = bet.selections.map((row, i) => {
            const date = field(`event-at-${i}`);
            const original = row.eventAt ? localDateTime(row.eventAt, timezone) : '';
            const changed = date !== original;
            const eventAt = changed ? (date ? localInstant(date, timezone) : null) : row.eventAt;
            return {
              ...row,
              event: field(`event-${i}`),
              selection: field(`selection-${i}`),
              market: field(`market-${i}`),
              sport: field(`sport-${i}`) || null,
              eventAt,
              eventDate: changed ? date.slice(0, 10) || null : row.eventDate,
              dateStatus: changed ? (eventAt ? 'confirmed' : 'pending') : row.dateStatus,
            };
          });
          const stake = field('stake').replace(',', '.');
          const odds = field('odds').replace(',', '.');
          const edit = dotManualEditSchema.parse({
            expectedVersion: data.version,
            id: bet.id,
            tipsterId: field('tipster') || null,
            reference: field('reference'),
            selections,
            ...(field('bookmaker') && field('bookmaker') !== currentBook
              ? { bookmakerId: field('bookmaker') }
              : {}),
            ...(financial && stake && Number(stake) !== Number(bet.stake) ? { stake } : {}),
            ...(financial && odds && Number(odds) !== Number(bet.odds) ? { odds } : {}),
            ...(financial && field('placed-at') && field('placed-at') !== placed
              ? { placedAt: localInstant(field('placed-at'), timezone) }
              : {}),
          });
          return send(base + '/manual', commandResultSchema, edit, key);
        });
      }}
    >
      <h2>Aposta #{bet.ticketNumber}</h2>
      <div className="dot-editor-fields">
        <label>
          Tipster
          <select name="tipster" defaultValue={bet.tipsterId ?? ''}>
            <option value="">Sem tipster</option>
            {data.catalog
              .filter(
                (item) => item.kind === 'tipster' && (item.active || item.id === bet.tipsterId),
              )
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        </label>
        {financial && !bet.freebetId && (
          <label>
            Casa de apostas
            <select name="bookmaker" defaultValue={currentBook}>
              <option value="">Selecionar</option>
              {data.catalog
                .filter(
                  (item) => item.kind === 'bookmaker' && (item.active || item.id === currentBook),
                )
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label>
          Referência
          <input name="reference" maxLength={150} defaultValue={bet.reference ?? ''} />
        </label>
        {financial && (
          <>
            <label>
              Valor apostado
              <input name="stake" inputMode="decimal" defaultValue={bet.stake ?? ''} />
            </label>
            <label>
              Odd total
              <input name="odds" inputMode="decimal" defaultValue={bet.odds ?? ''} />
            </label>
            <label>
              Data da entrada (Brasília)
              <input type="datetime-local" name="placed-at" defaultValue={placed} />
            </label>
          </>
        )}
      </div>
      {bet.selections.map((selection, i) => (
        <fieldset className="dot-editor-fields" key={selection.id ?? i}>
          <legend>Seleção {i + 1}</legend>
          <label>
            Evento
            <input name={`event-${i}`} defaultValue={selection.event} required maxLength={300} />
          </label>
          <label>
            Seleção
            <input
              name={`selection-${i}`}
              defaultValue={selection.selection}
              required
              maxLength={300}
            />
          </label>
          <label>
            Mercado
            <input name={`market-${i}`} defaultValue={selection.market} required maxLength={300} />
          </label>
          <label>
            Esporte
            <input name={`sport-${i}`} defaultValue={selection.sport ?? ''} maxLength={100} />
          </label>
          <label>
            Horário do evento (Brasília)
            <input
              type="datetime-local"
              name={`event-at-${i}`}
              defaultValue={selection.eventAt ? localDateTime(selection.eventAt, timezone) : ''}
            />
          </label>
        </fieldset>
      ))}
      <FormActions busy={controls.busy} cancel={controls.cancel} />
    </form>
  );
}

function botSport(bet: BotBet) {
  return (
    bet.sport ||
    bet.recordedSport ||
    recommendationSportOf({ eventSlug: '', title: bet.market })?.label ||
    ''
  );
}

function BotEventTime({ bet }: { bet: BotBet }) {
  const startsAt = bet.eventStartsAt;
  const label = formatPolymarketEventTime(startsAt ?? undefined, bet.eventDate ?? undefined);
  return (
    <small>
      {startsAt ? (
        <time dateTime={startsAt} title="Horário de Brasília">
          {label}
        </time>
      ) : (
        label
      )}
    </small>
  );
}

function BotFields({ bet, ...controls }: Controls & { bet: BotBet }) {
  const manualStart = bet.startsAt ? localDateTime(bet.startsAt, timezone) : '';
  const sport = botSport(bet);
  return (
    <form
      className="dot-editor-card"
      aria-label="Editar registro Polymarket"
      onSubmit={(event) => {
        const field = formValues(event);
        void controls.save(async () => {
          const starts = field('starts-at');
          const editedSport = field('sport');
          const edit = dotBotEditSchema.parse({
            orderId: bet.orderId,
            label: field('label'),
            ...(editedSport !== sport && { sport: editedSport }),
            note: field('note'),
            ...(starts !== manualStart && {
              startsAt: starts ? localInstant(starts, timezone) : null,
            }),
          });
          const reply = await send(base + '/polymarket', dotAccessSavedSchema, edit);
          if (!reply.saved)
            throw new Error('A aposta foi atualizada em paralelo. Tente novamente.');
        });
      }}
    >
      <h2>
        {bet.market} · {bet.side}
      </h2>
      <BotEventTime bet={bet} />
      <div className="dot-editor-fields">
        <label>
          Nome do evento
          <input name="label" maxLength={240} defaultValue={bet.label} />
        </label>
        <label>
          Esporte
          <input name="sport" maxLength={80} defaultValue={sport} />
        </label>
        <label>
          Ajuste manual do horário (Brasília)
          <input type="datetime-local" name="starts-at" defaultValue={manualStart} />
        </label>
        <label>
          Observação
          <textarea name="note" maxLength={1000} defaultValue={bet.note} />
        </label>
      </div>
      <FormActions busy={controls.busy} cancel={controls.cancel} />
    </form>
  );
}
