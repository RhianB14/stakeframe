import { LoadingStatus } from '../components/ui/loading-status.js';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  calendarItemSchema,
  saoPauloDate,
  eventSearchSchema,
  eventSearchStatusSchema,
  eventSearchInputSchema,
  type Workspace,
  type CalendarItem,
  type EventCandidate,
  type EventSearchInput,
  type EventProvider,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { ProductErrorIcon } from './product-error-icon.js';
import { CommandForm } from './actions.js';
import { Field } from './forms.js';
import { request, localInstant, ApiFailure, dateLabel } from './api.js';

const providerNames = { thesportsdb: 'TheSportsDB', tavily: 'Tavily' };
const certaintyNames = {
  pending: 'Data pendente',
  estimated: 'Data estimada',
  confirmed: 'Data confirmada',
};
function timeValue(instant: string | null) {
  return instant
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(instant))
    : '';
}
export function EventReview({
  id,
  owner,
  workspace,
  onDone,
}: {
  id: string;
  owner: string;
  workspace: Workspace;
  onDone: () => void;
}) {
  const query = useQuery({
    queryKey: ['product', 'event', id, workspace.version],
    queryFn: () => request(`/api/v1/events/${id}`, calendarItemSchema),
  });
  if (query.isError)
    return (
      <div className="notice warning product-error-alert" role="alert">
        <ProductErrorIcon />
        <div>
          <p>Não foi possível carregar o evento.</p>
          <Button onClick={() => void query.refetch()}>Tentar novamente</Button>
        </div>
      </div>
    );
  if (!query.data) return <LoadingStatus>Carregando evento…</LoadingStatus>;
  return <EventEditor item={query.data} owner={owner} onDone={onDone} />;
}
function EventEditor({
  item,
  owner,
  onDone,
}: {
  item: CalendarItem;
  owner: string;
  onDone: () => void;
}) {
  const [date, setDate] = useState(item.selection.eventDate ?? '');
  const [time, setTime] = useState(timeValue(item.selection.eventAt));
  const [certainty, setCertainty] = useState(
    item.selection.dateStatus === 'confirmed' ? 'confirmed' : 'estimated',
  );
  const [schedule, setSchedule] = useState(item.scheduleStatus);
  const [candidate, setCandidate] = useState<EventCandidate | null>(item.dateEvidence);
  const [reason, setReason] = useState('');
  function selectCandidate(value: EventCandidate) {
    setCandidate(value);
    if (value.postponed) {
      setDate('');
      setTime('');
      setSchedule('postponed');
    } else if (value.suggestedAt) {
      setDate(saoPauloDate(new Date(value.suggestedAt)));
      setTime(timeValue(value.suggestedAt));
      setCertainty('estimated');
      setSchedule('scheduled');
    }
  }
  return (
    <div className="event-review">
      <h3>{item.selection.event}</h3>
      <p className="muted">
        {item.selection.market} · {item.selection.selection} · {item.bookmaker}
      </p>
      <div className="notice">
        Registro atual:{' '}
        {item.selection.eventAt
          ? dateLabel(item.selection.eventAt)
          : item.selection.eventDate
            ? `${item.selection.eventDate.split('-').reverse().join('/')} · sem horário`
            : 'Data pendente'}{' '}
        · {certaintyNames[item.selection.dateStatus]}. Origem:{' '}
        {item.dateSource === 'manual' ? 'informação manual' : providerNames[item.dateSource]}.
      </div>
      <EventSearchPanel item={item} owner={owner} select={selectCandidate} />
      <CommandForm
        onDone={onDone}
        submitLabel="Salvar data conferida"
        onSubmit={() => {
          if (time && !date) throw new Error('Informe a data antes do horário.');
          return {
            type: 'event.update',
            selectionId: item.selection.id,
            eventDate: date || null,
            eventAt: time ? localInstant(`${date}T${time}`) : null,
            dateStatus: date ? (certainty as 'confirmed' | 'estimated') : 'pending',
            scheduleStatus: schedule,
            candidateId: candidate?.id ?? null,
            reason,
          };
        }}
      >
        <h3>Data para este registro</h3>
        <p className="form-intro">
          Preencha em horário de São Paulo. A alteração será registrada no histórico da aposta.
        </p>
        {candidate ? (
          <div className="notice">
            Fonte selecionada: {providerNames[candidate.provider]} — {candidate.title}.
            {!candidate.suggestedAt && !candidate.postponed
              ? ' A fonte não informa um instante com fuso explícito; confira e preencha os campos abaixo.'
              : ''}
            <Button type="button" variant="ghost" size="small" onClick={() => setCandidate(null)}>
              Usar informação manual
            </Button>
          </div>
        ) : null}
        <Field label="Programação do evento">
          <select
            value={schedule}
            onChange={(event) => {
              const value = event.target.value as CalendarItem['scheduleStatus'];
              setSchedule(value);
              setCandidate(null);
              if (value === 'postponed') {
                setDate('');
                setTime('');
              }
            }}
          >
            <option value="scheduled">Programado</option>
            <option value="postponed">Adiado, nova data pendente</option>
            <option value="cancelled">Evento cancelado</option>
          </select>
        </Field>
        <div className="form-grid">
          <Field label="Data do evento">
            <input
              type="date"
              disabled={schedule === 'postponed'}
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                if (!event.target.value) setTime('');
              }}
            />
          </Field>
          <Field label="Horário em São Paulo (opcional)">
            <input
              type="time"
              step="1"
              disabled={schedule === 'postponed' || !date}
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Confiança na data">
          <select
            disabled={!date}
            value={certainty}
            onChange={(event) => setCertainty(event.target.value)}
          >
            <option value="confirmed">Conferida e confirmada</option>
            <option value="estimated">Estimada, ainda a conferir</option>
          </select>
        </Field>
        <Field label="Motivo da atualização">
          <textarea
            required
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <label className="checkbox-field">
          <input type="checkbox" required />
          Conferi o evento, a data e o fuso. Entendo que a liquidação da aposta continua manual.
        </label>
      </CommandForm>
    </div>
  );
}
type PendingSearch = { owner: string; key: string; input: EventSearchInput };
function readPendingSearch(slot: string, owner: string): PendingSearch | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(slot) ?? 'null') as PendingSearch | null;
    if (
      !value ||
      value.owner !== owner ||
      typeof value.key !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(value.key)
    )
      return null;
    return { ...value, input: eventSearchInputSchema.parse(value.input) };
  } catch {
    return null;
  }
}
function EventSearchPanel({
  item,
  owner,
  select,
}: {
  item: CalendarItem;
  owner: string;
  select: (value: EventCandidate) => void;
}) {
  const client = useQueryClient();
  const slot = `stakeframe.pending-event-search:${item.selection.id}`;
  const [pending, setPending] = useState(() => readPendingSearch(slot, owner));
  const [provider, setProvider] = useState<EventProvider>('thesportsdb');
  const [dateHint, setHint] = useState(item.selection.eventDate ?? '');
  const [refresh, setRefresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ['product', 'event-search-status'],
    queryFn: () => request('/api/v1/event-search/status', eventSearchStatusSchema),
    refetchInterval: 30_000,
  });
  const searches = useQuery({
    queryKey: ['product', 'event-search', item.selection.id],
    queryFn: () =>
      request(`/api/v1/event-search?selectionId=${item.selection.id}`, eventSearchSchema.array()),
    refetchInterval: (query) =>
      query.state.data?.some((row) => ['pending', 'processing'].includes(row.state)) ? 3000 : false,
  });
  const available = status.data?.providers.find((value) => value.provider === provider);
  async function submit() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const operation = pending ?? {
        owner,
        key: crypto.randomUUID(),
        input: { selectionId: item.selection.id, provider, dateHint: dateHint || null, refresh },
      };
      sessionStorage.setItem(slot, JSON.stringify(operation));
      setPending(operation);
      await request('/api/v1/event-search', eventSearchSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': operation.key },
        body: JSON.stringify(operation.input),
      });
      sessionStorage.removeItem(slot);
      setPending(null);
      await client.invalidateQueries({ queryKey: ['product', 'event-search', item.selection.id] });
      await client.invalidateQueries({ queryKey: ['product', 'event-search-status'] });
    } catch (reason) {
      if (
        reason instanceof ApiFailure &&
        reason.status >= 400 &&
        reason.status < 500 &&
        ![401, 403, 408, 429].includes(reason.status)
      ) {
        sessionStorage.removeItem(slot);
        setPending(null);
      }
      setError(reason instanceof Error ? reason.message : 'Não foi possível solicitar a busca.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="event-search-panel" aria-label="Buscar fontes de programação">
      <h3>Conferir em fontes externas</h3>
      <p>Uma busca limitada pode não encontrar o evento. Nenhuma consulta altera a data salva.</p>
      <div className="form-grid">
        <Field label="Fonte da busca">
          <select
            disabled={!!pending || busy}
            value={provider}
            onChange={(event) => setProvider(event.target.value as EventProvider)}
          >
            <option value="thesportsdb">TheSportsDB</option>
            <option value="tavily">Tavily</option>
          </select>
        </Field>
        <Field label="Data aproximada para buscar (opcional)">
          <input
            type="date"
            disabled={!!pending || busy}
            value={dateHint}
            onChange={(event) => setHint(event.target.value)}
          />
        </Field>
      </div>
      {status.isError ? (
        <div className="notice warning product-error-alert" role="alert">
          <ProductErrorIcon />
          <div>
            <p>Não foi possível verificar as fontes.</p>
            <Button type="button" variant="ghost" onClick={() => void status.refetch()}>
              Tentar novamente
            </Button>
          </div>
        </div>
      ) : available ? (
        <p className="muted">
          {available.enabled
            ? `${available.dailyUsed}/${available.dailyLimit} consultas hoje · ${available.monthlyUsed}/${available.monthlyLimit} neste mês (UTC).`
            : 'Fonte desativada neste ambiente. O preenchimento manual está disponível.'}
        </p>
      ) : (
        <p role="status">Conferindo disponibilidade…</p>
      )}
      <label className="checkbox-field">
        <input
          type="checkbox"
          disabled={!!pending || busy}
          checked={refresh}
          onChange={(event) => setRefresh(event.target.checked)}
        />
        Consultar novamente a fonte, sem usar o cache de 24 horas. Consome uma consulta.
      </label>
      {pending ? (
        <p className="notice warning">
          A solicitação anterior precisa ser verificada. A verificação reutiliza a mesma consulta.
        </p>
      ) : null}
      {error ? (
        <div className="notice warning product-error-alert" role="alert">
          <ProductErrorIcon />
          <p>{error}</p>
        </div>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        disabled={busy || (!pending && !available?.enabled)}
        onClick={() => {
          void submit();
        }}
      >
        {busy ? 'Solicitando…' : pending ? 'Verificar consulta' : 'Buscar programação'}
      </Button>
      {searches.isError ? (
        <div className="notice warning product-error-alert" role="alert">
          <ProductErrorIcon />
          <div>
            <p>Não foi possível carregar as buscas.</p>
            <Button type="button" variant="ghost" onClick={() => void searches.refetch()}>
              Tentar novamente
            </Button>
          </div>
        </div>
      ) : searches.data?.length ? (
        <div className="search-history">
          <p className="muted">
            Até 20 consultas recentes. Confira nomes, competição, data, fuso e possíveis adiamentos.
          </p>
          {searches.data.map((search) => (
            <details key={search.id} open={search === searches.data[0]}>
              <summary>
                {providerNames[search.provider]} · {dateLabel(search.createdAt)} ·{' '}
                {search.cached
                  ? 'Resultado em cache'
                  : search.state === 'complete'
                    ? 'Consulta concluída'
                    : search.state === 'failed'
                      ? 'Requer atenção'
                      : 'Consultando…'}
              </summary>
              <p>
                {search.query}
                {search.dateHint ? ` · data aproximada ${search.dateHint}` : ''}
              </p>
              {search.errorCode ? (
                <p className="notice warning">
                  {search.errorCode === 'EVENT_QUOTA_REACHED'
                    ? 'O limite de consultas foi atingido.'
                    : search.errorCode === 'EVENT_OUTCOME_UNCERTAIN'
                      ? 'A consulta foi interrompida e não será repetida automaticamente.'
                      : 'Não foi possível concluir a consulta. Você pode solicitar outra busca ou conferir a data manualmente.'}
                </p>
              ) : null}
              {search.state === 'complete' && search.candidates.length === 0 ? (
                <p>Nenhum candidato retornado nesta consulta limitada.</p>
              ) : null}
              {search.candidates.map((candidate) => (
                <article key={candidate.id} className="event-candidate">
                  <a href={candidate.url} target="_blank" rel="noreferrer">
                    {candidate.title}
                  </a>
                  <p>{candidate.excerpt}</p>
                  {candidate.rawDate || candidate.rawTime ? (
                    <p>
                      Informação original: {candidate.rawDate} {candidate.rawTime}
                    </p>
                  ) : null}
                  {candidate.postponed ? (
                    <p className="notice warning">A fonte informa adiamento.</p>
                  ) : !candidate.suggestedAt ? (
                    <p className="muted">
                      Sem horário com fuso explícito. Confira antes de preencher.
                    </p>
                  ) : (
                    <p>Horário convertido: {dateLabel(candidate.suggestedAt)}</p>
                  )}
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    onClick={() => select(candidate)}
                  >
                    Usar esta fonte na conferência
                  </Button>
                </article>
              ))}
            </details>
          ))}
        </div>
      ) : null}
    </section>
  );
}
