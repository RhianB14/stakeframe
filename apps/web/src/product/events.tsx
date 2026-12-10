import { PolymarketRealSummary, usePolymarketRealEntries } from './polymarket-real-summary.js';
import { LoadingStatus } from '../components/ui/loading-status.js';
import { useSavedFilter } from './saved-filter.js';
import { formatDisplayMoney } from './preferences.js';
import { useId, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  calendarPageSchema,
  botPositionHref,
  calendarItemSchema,
  eventSearchSchema,
  eventSearchStatusSchema,
  eventSearchInputSchema,
  roundedDivide,
  saoPauloDate,
  type RealPosition,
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
import type { OpenModal } from './ProductApp.js';

const providerNames = { thesportsdb: 'TheSportsDB', tavily: 'Tavily' };
const certaintyNames = {
  pending: 'Data pendente',
  estimated: 'Data estimada',
  confirmed: 'Data confirmada',
};
function dayLabel(value: string) {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeZone: 'UTC' }).format(
    new Date(`${value}T12:00:00Z`),
  );
}
function formatUnits(value: string) {
  const number = Number(value);
  return Number.isFinite(number)
    ? `${number.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} U`
    : `${value} U`;
}
const weekdayNames = [
  { short: 'Dom', long: 'Domingo' },
  { short: 'Seg', long: 'Segunda' },
  { short: 'Ter', long: 'Terça' },
  { short: 'Qua', long: 'Quarta' },
  { short: 'Qui', long: 'Quinta' },
  { short: 'Sex', long: 'Sexta' },
  { short: 'Sáb', long: 'Sábado' },
] as const;
const calendarStates = [
  { key: 'open', label: 'Em aberto' },
  { key: 'settled', label: 'Liquidadas' },
  { key: 'cancelled', label: 'Canceladas' },
] as const;
const firstCalendarMonth = '2000-01';
const lastCalendarMonth = '2100-12';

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
type AgendaItem = Pick<
  CalendarItem,
  'betId' | 'betState' | 'bookmaker' | 'betReference' | 'scheduleStatus'
> & {
  orderId?: string;
  selection: Pick<
    CalendarItem['selection'],
    'id' | 'eventDate' | 'eventAt' | 'dateStatus' | 'event' | 'market' | 'selection'
  >;
};

async function calendarRows(
  from: string,
  to: string,
  view: string,
  state: string,
  needed: number,
  signal: AbortSignal,
) {
  const size = Math.min(100, needed);
  const load = (page: number) =>
    request(
      `/api/v1/calendar?from=${from}&to=${to}&view=${view}&page=${page}&pageSize=${size}${state ? `&betState=${state}` : ''}`,
      calendarPageSchema,
      { signal },
    );
  const first = await load(1);
  const items = [...first.items];
  // Manual rows already come ordered by event date and time. Only the prefix needed for the
  // merged page is required. The month grid requests every day represented in the month.
  for (let page = 2; items.length < Math.min(first.total, needed); page++) {
    const next = await load(page);
    if (!next.items.length) break;
    items.push(...next.items);
  }
  return { ...first, items };
}

function agendaOrder(a: AgendaItem, b: AgendaItem) {
  const date = (a.selection.eventDate ?? '9999-12-31').localeCompare(
    b.selection.eventDate ?? '9999-12-31',
  );
  if (date) return date;
  const timeA = a.selection.eventAt ? Date.parse(a.selection.eventAt) : Infinity;
  const timeB = b.selection.eventAt ? Date.parse(b.selection.eventAt) : Infinity;
  // Keep the existing order of manual selections sharing the same start time.
  return (
    (timeA < timeB ? -1 : timeA > timeB ? 1 : 0) ||
    Number(Boolean(a.orderId)) - Number(Boolean(b.orderId))
  );
}

const calendarUsd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });

export function calendarPolymarketResults(rows: RealPosition[], month: string) {
  const daily = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    if (row.reason || row.pnl === undefined || row.settledAt === undefined) continue;
    const date = saoPauloDate(new Date(row.settledAt));
    if (date.slice(0, 7) !== month) continue;
    daily.set(date, (daily.get(date) ?? 0) + row.pnl);
    total += row.pnl;
  }
  return { daily, total };
}

export function CalendarPage({ workspace, open }: { workspace: Workspace; open: OpenModal }) {
  const monthInputId = useId();
  const today = saoPauloDate(new Date());
  const [month, setMonth] = useSavedFilter('calendar.month', today.slice(0, 7));
  const [day, setDay] = useSavedFilter('calendar.day', '');
  const [view, setView] = useSavedFilter<'scheduled' | 'pending'>('calendar.view', 'scheduled');
  const [state, setState] = useSavedFilter('calendar.state', 'open');
  const [resultMode, setResultMode] = useSavedFilter<'money' | 'units'>('calendar.units', 'units');
  const [page, setPage] = useState(1);
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const startWeekday = new Date(`${month}-01T12:00:00Z`).getUTCDay();
  const from = day || `${month}-01`;
  const to = day || `${month}-${days}`;
  const query = useQuery({
    queryKey: ['product', 'calendar', from, to, view, state, page, workspace.version],
    queryFn: ({ signal }) => calendarRows(from, to, view, state, page * 25, signal),
  });
  function changeView(value: 'scheduled' | 'pending') {
    setView(value);
    setPage(1);
  }
  function changeMonth(value: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return;
    if (value < firstCalendarMonth || value > lastCalendarMonth) return;
    setMonth(value);
    setDay('');
    setPage(1);
  }
  function stepMonth(offset: number) {
    changeMonth(new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7));
  }
  // STK-F2-18 (Fase 4): a grade do mês deixa de ser só um seletor de dia e
  // passa a mostrar o que existe em cada dia. Antes ela respondia "que dia
  // eu escolho" e a resposta de "o que tem neste dia" exigia clicar duas
  // vezes. O recorte de dados é o mesmo da agenda: quando há dia escolhido a
  // grade continua inteira e só o destaque muda, porque o mês é a unidade de
  // leitura do calendário.
  const monthQuery = useQuery({
    queryKey: ['product', 'calendar-month', month, workspace.version],
    queryFn: ({ signal }) =>
      calendarRows(`${month}-01`, `${month}-${days}`, 'scheduled', '', Infinity, signal),
    enabled: month !== '',
  });
  const botQuery = usePolymarketRealEntries();
  const botResults = useMemo(
    () => calendarPolymarketResults(botQuery.data ?? [], month),
    [botQuery.data, month],
  );
  const botItems = useMemo<AgendaItem[]>(
    () =>
      (botQuery.data ?? [])
        .filter((row) => !row.archived && !row.reason)
        .map((row) => ({
          orderId: row.orderId,
          betId: row.orderId,
          betState: row.pnl === undefined ? 'open' : 'settled',
          bookmaker: 'Polymarket · Feita pelo bot',
          betReference: row.trader,
          scheduleStatus: 'scheduled',
          selection: {
            id: 'polymarket:' + row.orderId,
            event: row.displayLabel,
            eventDate: row.timing
              ? saoPauloDate(new Date(row.timing.startsAt))
              : (row.eventDate ?? null),
            eventAt: row.timing?.startsAt ?? null,
            dateStatus: row.timing || row.eventDate ? 'confirmed' : 'pending',
            market: '',
            selection: row.side,
          },
        })),
    [botQuery.data],
  );
  const matchingBot = botItems.filter((item) => !state || state === item.betState);
  const pendingBotCount = matchingBot.filter((item) => !item.selection.eventDate).length;
  const botInView = matchingBot.filter(({ selection: { eventDate } }) =>
    view === 'pending' ? !eventDate : eventDate && eventDate >= from && eventDate <= to,
  );
  const agenda: AgendaItem[] = [...(query.data?.items ?? []), ...botInView]
    .sort(agendaOrder)
    .slice((page - 1) * 25, page * 25);
  const total = (query.data?.total ?? 0) + botInView.length;
  const distinctBets = (query.data?.distinctBets ?? 0) + botInView.length;
  const byDay = useMemo(() => {
    const grouped = new Map<string, AgendaItem[]>();
    for (const item of [...(monthQuery.data?.items ?? []), ...botItems]) {
      const date = item.selection.eventDate;
      if (!date || date.slice(0, 7) !== month) continue;
      const list = grouped.get(date) ?? [];
      list.push(item);
      grouped.set(date, list);
    }
    for (const items of grouped.values()) items.sort(agendaOrder);
    return grouped;
  }, [monthQuery.data, botItems, month]);
  const resultsByDay = useMemo(
    () => new Map((monthQuery.data?.dailyResults ?? []).map((result) => [result.date, result])),
    [monthQuery.data],
  );
  const monthlyTotal = monthQuery.data?.dailyResults.reduce<bigint | null>((total, result) => {
    const value = resultMode === 'money' ? result.profit : result.profitUnits;
    return value === null || total === null ? null : total + BigInt(value.replace('.', ''));
  }, 0n);
  let monthlyResult = '—';
  let monthlyTone = '';
  if (monthlyTotal === null) {
    monthlyResult = 'Sem base em unidades';
  } else if (monthlyTotal !== undefined) {
    const hundredths = resultMode === 'money' ? monthlyTotal : roundedDivide(monthlyTotal, 10_000n);
    const absolute = hundredths < 0n ? -hundredths : hundredths;
    const decimal = `${hundredths < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
    monthlyResult = resultMode === 'money' ? formatDisplayMoney(decimal) : formatUnits(decimal);
    monthlyTone = hundredths < 0n ? ' is-negative' : hundredths > 0n ? ' is-positive' : '';
  }
  return (
    <>
      <div className="calendar-layout">
        <section className="panel calendar-picker" aria-label="Escolher período">
          <div className="calendar-picker-toolbar">
            <div className="form-field">
              <label htmlFor={monthInputId}>Mês do calendário</label>
              <div className="calendar-month-control">
                <Button
                  type="button"
                  variant="secondary"
                  aria-label="Mês anterior"
                  disabled={month === firstCalendarMonth}
                  onClick={() => stepMonth(-1)}
                >
                  <span aria-hidden="true">‹</span>
                </Button>
                <input
                  id={monthInputId}
                  type="month"
                  value={month}
                  min={firstCalendarMonth}
                  max={lastCalendarMonth}
                  onChange={(event) => changeMonth(event.target.value)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  aria-label="Próximo mês"
                  disabled={month === lastCalendarMonth}
                  onClick={() => stepMonth(1)}
                >
                  <span aria-hidden="true">›</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setMonth(today.slice(0, 7));
                    setDay(today);
                    changeView('scheduled');
                  }}
                >
                  Hoje
                </Button>
              </div>
            </div>
            <Field label="Exibir resultado em">
              <select
                value={resultMode}
                onChange={(event) => setResultMode(event.target.value as typeof resultMode)}
              >
                <option value="units">Unidades (U)</option>
                <option value="money">Valor em moeda</option>
              </select>
            </Field>
          </div>
          <div
            className="calendar-month-summary"
            role="group"
            aria-label="Resultado líquido do mês por banca"
          >
            <div>
              <span>Banca geral · Resultado do mês</span>
              <output
                aria-label="Resultado líquido do mês"
                className={`calendar-month-total${monthlyTone}`}
              >
                {monthlyResult}
              </output>
            </div>
            <div>
              <span>Polymarket · Resultado do mês</span>
              <output
                aria-label="Resultado Polymarket no mês"
                className={`calendar-month-total${botResults.total < 0 ? ' is-negative' : botResults.total > 0 ? ' is-positive' : ''}`}
              >
                {botQuery.data
                  ? calendarUsd.format(botResults.total)
                  : botQuery.isError
                    ? 'Indisponível'
                    : 'Carregando…'}
              </output>
            </div>
          </div>
          <div className="calendar-grid" aria-label="Dias do mês">
            {weekdayNames.map((label) => (
              <span className="calendar-weekday" aria-hidden="true" key={label.long}>
                <abbr title={label.long}>{label.short}</abbr>
              </span>
            ))}
            {Array.from({ length: startWeekday }, (_, index) => (
              <span key={`blank-${index}`} />
            ))}
            {Array.from({ length: days }, (_, index) => {
              const value = `${month}-${String(index + 1).padStart(2, '0')}`;
              const items = byDay.get(value) ?? [];
              const first = items[0]?.selection;
              const firstTime = first?.eventAt ? timeValue(first.eventAt).slice(0, 5) : '';
              const botCount = items.filter((item) => item.orderId).length;
              const counts = calendarStates
                .map(({ key, label }) => ({
                  key,
                  label,
                  count: items.filter((item) => item.betState === key).length,
                }))
                .filter(({ count }) => count > 0);
              const dailyResult = resultsByDay.get(value);
              const botResult = botResults.daily.get(value);
              const displayedResult = dailyResult
                ? resultMode === 'money'
                  ? formatDisplayMoney(dailyResult.profit)
                  : dailyResult.profitUnits === null
                    ? 'Unid. —'
                    : formatUnits(dailyResult.profitUnits)
                : null;
              const resultValue =
                resultMode === 'money' ? dailyResult?.profit : dailyResult?.profitUnits;
              const net = Number(resultValue);
              const tone = net < 0 ? 'is-negative' : net > 0 ? 'is-positive' : '';
              // A agenda não soma valor por SELEÇÃO: um mesmo bilhete pode ter
              // duas seleções no mesmo dia e continuaria sendo uma aposta. A
              // contagem de chips é de seleções e a legenda diz isso.
              const selected = day === value;
              return (
                <button
                  type="button"
                  key={value}
                  aria-label={[
                    dayLabel(value),
                    items.length > 0
                      ? `${items.length} ${items.length === 1 ? 'seleção' : 'seleções'}`
                      : '',
                    botCount ? `${botCount} da Polymarket` : '',
                    first ? [firstTime, first.event].filter(Boolean).join(' · ') : '',
                    ...counts.map(({ count, label }) => `${label}: ${count}`),
                    displayedResult ? `resultado ${displayedResult}` : '',
                    botResult !== undefined
                      ? `resultado Polymarket ${calendarUsd.format(botResult)}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  aria-pressed={selected}
                  aria-current={value === today ? 'date' : undefined}
                  className={[
                    'calendar-day',
                    tone,
                    value === today ? 'calendar-today' : '',
                    selected ? 'calendar-selected' : '',
                    items.length > 0 ? 'has-events' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => {
                    setDay(selected ? '' : value);
                    setView('scheduled');
                    setPage(1);
                  }}
                >
                  <span className="calendar-daynum">{index + 1}</span>
                  {first && (
                    <span
                      className="calendar-day-preview"
                      title={[firstTime, first.event].filter(Boolean).join(' · ')}
                    >
                      {firstTime && <time dateTime={first.eventAt!}>{firstTime}</time>}
                      <span>{first.event}</span>
                    </span>
                  )}
                  {displayedResult ? (
                    <span
                      className={`calendar-day-result ${tone}`}
                      title={`Banca geral · ${displayedResult}`}
                    >
                      {displayedResult}
                    </span>
                  ) : null}
                  {botResult !== undefined && (
                    <span
                      className={`calendar-day-result ${botResult < 0 ? 'is-negative' : botResult > 0 ? 'is-positive' : ''}`}
                      title={`Polymarket · ${calendarUsd.format(botResult)}`}
                    >
                      {calendarUsd.format(botResult)}
                    </span>
                  )}
                  {items.length > 0 ? (
                    <span className="calendar-chips" aria-hidden="true">
                      {counts.map(({ key, label, count }) => (
                        <span
                          key={key}
                          className={`calendar-count chip-${key}`}
                          title={`${label}: ${count}`}
                        >
                          {count}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="calendar-legend" aria-hidden="true">
            {calendarStates.map(({ key, label }) => (
              <span key={key}>
                <i className={`chip-${key}`} /> {label}
              </span>
            ))}
          </div>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setDay('');
              setView('scheduled');
              setPage(1);
            }}
          >
            Ver o mês inteiro
          </Button>
          <p className="muted">
            Jogos pelo horário de Brasília. Os resultados da banca geral e da Polymarket usam a data
            da liquidação. A Polymarket é exibida em dólares.
          </p>
        </section>
        <section className="panel calendar-agenda" aria-label="Agenda de eventos">
          <div className="section-heading">
            <div>
              <h2>
                {view === 'pending' ? 'Datas a conferir' : day ? dayLabel(day) : 'Agenda do mês'}
              </h2>
              <p>Horário de Brasília</p>
            </div>
          </div>
          {/* STK-F2-18 (Fase 4): as duas abas eram ambas `default`, ou seja dois
            botões sólidos no mesmo viewport. A visão ativa vira segmentado —
            estado de onde se está, não ação — e o e2e continua encontra o
            botão pelo nome acessível. */}
          <div className="button-row calendar-tabs" role="group" aria-label="Fonte da agenda">
            <Button
              type="button"
              variant="ghost"
              aria-pressed={view === 'scheduled'}
              className={view === 'scheduled' ? 'segment-selected' : undefined}
              onClick={() => changeView('scheduled')}
            >
              Programação
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={view === 'pending'}
              className={view === 'pending' ? 'segment-selected' : undefined}
              onClick={() => changeView('pending')}
            >
              Pendências{query.data ? ` (${query.data.pendingSelections + pendingBotCount})` : ''}
            </Button>
          </div>
          <Field label="Situação das apostas no calendário">
            <select
              value={state}
              onChange={(event) => {
                setState(event.target.value);
                setPage(1);
              }}
            >
              <option value="open">Em aberto</option>
              <option value="settled">Liquidadas</option>
              <option value="cancelled">Canceladas</option>
              <option value="">Todas</option>
            </select>
          </Field>
          {view === 'pending' ? (
            <p className="notice warning">
              Eventos sem data informada ou adiados, de todos os meses.
            </p>
          ) : null}
          {((query.isPending && !botQuery.isPending) ||
            (botQuery.isPending && !query.isPending)) && (
            <LoadingStatus>
              {botQuery.isPending ? 'Carregando apostas da Polymarket…' : 'Carregando bilhetes…'}
            </LoadingStatus>
          )}
          {botQuery.isError && (
            <p role="status">
              Não foi possível atualizar as apostas da Polymarket.{' '}
              <button type="button" onClick={() => void botQuery.refetch()}>
                Tentar novamente
              </button>
            </p>
          )}
          {query.isError && (
            <div className="notice warning product-error-alert" role="alert">
              <ProductErrorIcon />
              <div>
                <p>Não foi possível carregar o calendário.</p>
                <Button variant="ghost" onClick={() => void query.refetch()}>
                  Tentar novamente
                </Button>
              </div>
            </div>
          )}
          {query.isPending && botQuery.isPending ? (
            <LoadingStatus>Carregando agenda…</LoadingStatus>
          ) : (
            <>
              <p className="calendar-summary">
                {total} {total === 1 ? 'seleção' : 'seleções'} · {distinctBets}{' '}
                {distinctBets === 1 ? 'aposta distinta' : 'apostas distintas'}
              </p>
              {!total && query.isSuccess && botQuery.isSuccess ? (
                <div className="empty-state">
                  <h3>Nenhum evento nesta lista</h3>
                  <p>Confira as pendências ou selecione outro período.</p>
                </div>
              ) : (
                <div className="event-list">
                  {agenda.map((item) => (
                    <article className="event-card" key={item.selection.id}>
                      <div className="event-timing">
                        <strong>
                          {item.selection.eventAt
                            ? timeValue(item.selection.eventAt).slice(0, 5)
                            : 'Hora a definir'}
                        </strong>
                        <span>
                          {item.selection.eventDate
                            ? item.selection.eventDate.split('-').reverse().join('/')
                            : 'Sem data'}
                        </span>
                      </div>
                      <div className="event-description">
                        <h3>{item.selection.event}</h3>
                        <p>
                          {[item.selection.market, item.selection.selection]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        <small>
                          {item.bookmaker}
                          {item.betReference ? ` · ${item.betReference}` : ''}
                        </small>
                        <div className="button-row">
                          <span
                            className={`status-badge ${item.selection.dateStatus === 'confirmed' ? '' : 'warning'}`}
                          >
                            {certaintyNames[item.selection.dateStatus]}
                          </span>
                          {item.scheduleStatus !== 'scheduled' ? (
                            <span className="status-badge warning">
                              {item.scheduleStatus === 'postponed' ? 'Adiado' : 'Evento cancelado'}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="event-actions">
                        {item.orderId ? (
                          <a
                            href={botPositionHref(item.orderId)}
                            aria-label={`Ver aposta do bot · ${item.selection.event}`}
                          >
                            Ver aposta
                          </a>
                        ) : (
                          <Button
                            size="small"
                            variant="ghost"
                            onClick={() => open({ kind: 'detail', id: item.betId })}
                          >
                            Ver aposta
                          </Button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
              <div className="pagination">
                <span>Página {page}</span>
                <div className="button-row">
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Anterior
                  </Button>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={page * 25 >= total}
                    onClick={() => setPage(page + 1)}
                  >
                    Próxima
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
      <PolymarketRealSummary view="calendar" from={from} to={to} />
    </>
  );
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
