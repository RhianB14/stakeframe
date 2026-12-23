import { useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  botPositionHref,
  positionState,
  positionEventDate,
  positionRealized,
  roundedDivide,
  saoPauloDate,
  type Workspace,
} from '@stakeframe/shared';
import { LoadingStatus } from '../components/ui/loading-status.js';
import { PolymarketRealSummary, usePolymarketRealEntries } from './polymarket-real-summary.js';
import { useSavedFilter } from './saved-filter.js';
import { formatDisplayMoney } from './preferences.js';
import { format, pct } from './central-model.js';
import { calendarRows, calendarTotals } from './calendar-data.js';
import { CalendarCurve } from './calendar-curve.js';
import { CalendarDayIndicators, CalendarHighlights } from './calendar-insights.js';
import { shortTipster } from './polymarket-paper-engine.js';
import type { OpenModal } from './ProductApp.js';
import {
  calendarDates,
  calendarPerformance,
  botMonthMetrics,
  manualMonthMetrics,
  calendarScope,
  calendarSport,
  calendarTrader,
  clearCalendarFilters,
  manualTipster,
  type CalendarFilters,
  calendarPolymarketResults,
  distinctBets,
  groupGames,
  positionUnits,
  type AgendaItem,
} from './calendar-model.js';
import './calendar.css';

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
const weekdayNames = [
  { short: 'Dom', long: 'Domingo' },
  { short: 'Seg', long: 'Segunda' },
  { short: 'Ter', long: 'Terça' },
  { short: 'Qua', long: 'Quarta' },
  { short: 'Qui', long: 'Quinta' },
  { short: 'Sex', long: 'Sexta' },
  { short: 'Sáb', long: 'Sábado' },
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

const units = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const calendarTime = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  month: 'short',
  weekday: 'long',
  timeZone: 'UTC',
});
const calendarMonth = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const filters = [
  ['', 'Todas'],
  ['open', 'Abertas'],
  ['settled', 'Liquidadas'],
  ['residual', 'Saldo residual'],
  ['cancelled', 'Canceladas'],
] as const;
const pageSize = 25;
const countLabel = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');
const tone = (n: number) => (n > 0 ? 'gain' : n < 0 ? 'loss' : '');
function unitLabel(n: number) {
  return units.format(n).replace('-', '−') + ' U';
}
function BotOrigin({ count, total }: { count: number; total: number }) {
  if (!count) return null;
  return (
    <span className="sf-origin">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <rect x="4" y="8" width="16" height="13" rx="3" />
        <path d="M12 8V3H8M2 13v3m20-3v3M9 13v2m6-2v2" />
      </svg>
      {count < total
        ? count + ' ' + (count === 1 ? 'feita' : 'feitas') + ' pelo bot'
        : count === 1
          ? 'Feita pelo bot'
          : 'Feitas pelo bot'}
    </span>
  );
}
function Game({
  game,
  expanded,
  toggle,
  open,
  withDate,
  showUnits,
}: {
  game: ReturnType<typeof groupGames>[number];
  expanded: boolean;
  toggle: () => void;
  open: OpenModal;
  withDate: boolean;
  showUnits: boolean;
}) {
  const detailsId = useId();
  const { items, title } = game;
  const first = items[0]!.selection;
  const total = distinctBets(items);
  const botCount = distinctBets(items.filter((item) => item.orderId));
  const opened = distinctBets(items.filter((item) => item.betState === 'open'));
  const cancelled = distinctBets(items.filter((item) => item.betState === 'cancelled'));
  const residualCount = distinctBets(items.filter((item) => item.residual));
  const tipsters = [...new Set(items.map((item) => item.tipsterName || 'Sem tipster'))];
  const status = opened
    ? opened === total
      ? 'Em aberto'
      : opened + ' em aberto'
    : residualCount
      ? residualCount + ' com saldo residual'
      : cancelled
        ? cancelled === total
          ? total === 1
            ? 'Cancelada'
            : 'Canceladas'
          : cancelled + ' cancelada' + (cancelled > 1 ? 's' : '')
        : total === 1
          ? 'Liquidada'
          : 'Liquidadas';
  return (
    <article className="sf-game">
      <button
        className="sf-match"
        type="button"
        aria-controls={detailsId}
        aria-expanded={expanded}
        onClick={toggle}
      >
        <span className="sf-time">
          {first.eventAt ? (
            <time dateTime={first.eventAt}>{timeValue(first.eventAt).slice(0, 5)}</time>
          ) : (
            <span className="sf-muted">
              {first.eventDate
                ? 'Hora a definir'
                : /\bMVP\b/i.test(first.event)
                  ? 'Prêmio sem horário de jogo'
                  : 'Sem data'}
            </span>
          )}
          {withDate && first.eventDate && (
            <small>{first.eventDate.slice(5).split('-').reverse().join('/')}</small>
          )}
        </span>
        <span className="sf-desc">
          <b>{title}</b>
          <span className="sf-meta sf-muted">
            {first.sport && <span>{first.sport}</span>}
            <span className="sf-tipster" title={tipsters.join(', ')}>
              {tipsters.length === 1 ? shortTipster(tipsters[0]!) : tipsters.length + ' tipsters'}
            </span>
            <BotOrigin count={botCount} total={total} />
            {first.dateStatus === 'estimated' && <span>Data estimada</span>}
            {items[0]!.scheduleStatus !== 'scheduled' && (
              <span>
                {items[0]!.scheduleStatus === 'postponed' ? 'Adiado' : 'Evento cancelado'}
              </span>
            )}
          </span>
        </span>
        <span className="sf-amount">{countLabel(total, 'aposta')}</span>
        <span className={'sf-pill ' + (opened ? '' : cancelled ? 'cancelled' : 'done')}>
          {status}
        </span>
        <svg
          className="sf-arrow"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div id={detailsId} className="sf-details" hidden={!expanded}>
        {expanded &&
          items.map(
            (
              {
                selection,
                orderId,
                betId,
                bookmaker,
                betReference,
                tipsterName,
                betState,
                residual,
                pnl,
                units: result,
              },
              index,
            ) => (
              <div className="sf-leg" key={selection.id}>
                <span className="sf-muted">{String(index + 1).padStart(2, '0')}</span>
                <div className="sf-desc">
                  <span>{[selection.market, selection.selection].filter(Boolean).join(' · ')}</span>
                  <span className="sf-meta sf-muted">
                    <span>
                      <span className="sf-tipster" title={tipsterName || undefined}>
                        {tipsterName ? 'Tipster · ' + shortTipster(tipsterName) : 'Sem tipster'}
                      </span>
                      {' · '}
                      {[bookmaker, !orderId && betReference, certaintyNames[selection.dateStatus]]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {orderId && botCount < total && <BotOrigin count={1} total={1} />}
                  </span>
                </div>
                {pnl !== undefined ? (
                  <span className={'sf-net ' + tone(pnl)}>
                    {betState === 'open' && (residual ? 'Saldo residual · ' : 'Parcial · ')}
                    {showUnits && result != null ? unitLabel(result) : calendarUsd.format(pnl)}
                  </span>
                ) : (
                  <span
                    className={
                      'sf-pill ' +
                      (betState === 'open' ? '' : betState === 'settled' ? 'done' : 'cancelled')
                    }
                  >
                    {betState === 'open'
                      ? residual
                        ? 'Saldo residual'
                        : 'Em aberto'
                      : betState === 'settled'
                        ? 'Liquidada'
                        : 'Cancelada'}
                  </span>
                )}
                {orderId ? (
                  <a
                    href={botPositionHref(orderId)}
                    aria-label={
                      'Ver aposta do bot · ' + selection.event + ' · ' + selection.selection
                    }
                  >
                    Ver aposta
                  </a>
                ) : (
                  <button type="button" onClick={() => open({ kind: 'detail', id: betId })}>
                    Ver aposta
                  </button>
                )}
              </div>
            ),
          )}
      </div>
    </article>
  );
}

export function CalendarPage({ workspace, open }: { workspace: Workspace; open: OpenModal }) {
  const today = saoPauloDate(new Date());
  const [month, setMonth] = useSavedFilter('calendar.month', today.slice(0, 7));
  const [selected, setDay] = useSavedFilter('calendar.day', '');
  const day = selected.startsWith(month + '-')
    ? selected
    : today.startsWith(month)
      ? today
      : month + '-01';
  const [monthly, setMonthly] = useSavedFilter('calendar.monthly', true);
  const [view, setView] = useSavedFilter<'scheduled' | 'pending'>('calendar.view', 'scheduled');
  const [state, setState] = useSavedFilter('calendar.state', '');
  const [criteria, setCriteria] = useSavedFilter<CalendarFilters>(
    'calendar.scope',
    clearCalendarFilters,
  );
  const scope = useMemo(() => calendarScope(criteria), [criteria]);
  const hasSelection = Boolean(criteria.sport || criteria.tipster);
  const hasFilters = hasSelection || Boolean(criteria.origin || state);
  const [resultMode, setResultMode] = useSavedFilter<'money' | 'units'>('calendar.units', 'units');
  const [wholeMonth, setWholeMonth] = useState(false);
  const [showFilters, toggleFilters] = useState(false);
  const filterId = useId();
  const datesRef = useRef<HTMLDivElement>(null);
  const agendaRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [year, number] = month.split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const dates = calendarDates(month, day, monthly);
  // Include spillover days in the weekly strip without adding them to the month totals.
  const from = dates[0] && dates[0] < month + '-01' ? dates[0] : month + '-01';
  const lastVisible = dates.at(-1);
  const to = lastVisible && lastVisible > lastDay ? lastVisible : lastDay;
  const pending = view === 'pending';
  const showUnits = resultMode === 'units';
  const monthQuery = useQuery({
    queryKey: ['product', 'calendar-month', from, to, workspace.version],
    queryFn: ({ signal }) => calendarRows(from, to, 'scheduled', signal),
  });
  const pendingQuery = useQuery({
    queryKey: ['product', 'calendar-pending', month, workspace.version],
    queryFn: ({ signal }) => calendarRows(month + '-01', lastDay, 'pending', signal),
    enabled: pending,
  });
  const query = pending ? pendingQuery : monthQuery;
  const totalsQuery = useQuery({
    queryKey: [
      'product',
      'calendar-totals',
      from,
      to,
      criteria.tipster,
      criteria.sport,
      workspace.version,
    ],
    queryFn: ({ signal }) => calendarTotals(from, to, criteria.tipster, criteria.sport, signal),
    enabled: scope.manual && hasSelection,
  });
  const manualSummary = hasSelection ? totalsQuery : monthQuery;
  const botQuery = usePolymarketRealEntries();
  const options = useMemo(() => {
    const tipsters = new Map<string, string>();
    const sports = new Map<string, string>();
    const addSport = (value: string | null) =>
      sports.set(calendarSport(value), value?.trim() || 'Sem esporte');
    if (criteria.origin !== 'bot') {
      for (const t of workspace.catalog)
        if (t.kind === 'tipster') tipsters.set(manualTipster(t.id), t.name);
      for (const item of [...(monthQuery.data?.items ?? []), ...(pendingQuery.data?.items ?? [])]) {
        tipsters.set(manualTipster(item.tipsterId), item.tipsterName || 'Sem tipster');
        addSport(item.selection.sport);
      }
    }
    if (criteria.origin !== 'manual') {
      for (const row of botQuery.data ?? []) {
        if (row.reason) continue;
        const key = calendarTrader(row);
        if (!tipsters.has(key)) tipsters.set(key, shortTipster(row.trader || row.wallet));
        addSport(row.displaySport);
      }
    }
    const sorted = (list: Map<string, string>) =>
      [...list].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
    const seen = new Set<string>(),
      duplicates = new Set<string>();
    for (const name of tipsters.values()) {
      if (seen.has(name)) duplicates.add(name);
      seen.add(name);
    }
    for (const [key, name] of tipsters)
      if (duplicates.has(name))
        tipsters.set(
          key,
          name + ' · ' + (key.startsWith('bot:') ? shortTipster(key.slice(4)) : 'Outras casas'),
        );
    return { tipsters: sorted(tipsters), sports: sorted(sports) };
  }, [workspace.catalog, criteria.origin, botQuery.data, monthQuery.data, pendingQuery.data]);
  const botRows = useMemo(
    () => (botQuery.data ?? []).filter((row) => !row.reason && scope.matchesBot(row)),
    [botQuery.data, scope],
  );
  const botResults = useMemo(() => calendarPolymarketResults(botRows, month), [botRows, month]);
  const botItems = useMemo<AgendaItem[]>(
    () =>
      botRows
        .filter((row) => !row.archived)
        .map((row) => {
          const pnl = positionRealized(row);
          return {
            betId: row.orderId,
            orderId: row.orderId,
            betState: positionState(row) === 'settled' ? 'settled' : 'open',
            residual: positionState(row) === 'residual',
            bookmaker: 'Polymarket',
            betReference: '',
            tipsterName: row.trader || row.wallet,
            scheduleStatus: 'scheduled',
            ...(pnl !== undefined ? { pnl, units: positionUnits({ ...row, pnl }) } : {}),
            selection: {
              id: 'polymarket:' + row.orderId,
              event: row.displayLabel,
              sport: row.displaySport || null,
              eventDate: positionEventDate(row),
              eventAt: row.timing?.startsAt ?? null,
              dateStatus: row.timing || row.eventDate ? 'confirmed' : 'pending',
              market: row.market,
              selection: row.side,
            },
          };
        }),
    [botRows],
  );
  const byDay = useMemo(() => {
    const grouped = new Map<string, AgendaItem[]>();
    for (const item of [
      ...(monthQuery.data?.items ?? []).filter(scope.matchesManual),
      ...botItems,
    ]) {
      const date = item.selection.eventDate;
      if (!date || date < from || date > to) continue;
      const rows = grouped.get(date) ?? [];
      rows.push(item);
      grouped.set(date, rows);
    }
    return grouped;
  }, [monthQuery.data, botItems, from, to, scope]);
  const unscheduled = botItems.filter((item) => !item.selection.eventDate);
  const pendingCount =
    (scope.manual ? (manualSummary.data?.pendingSelections ?? 0) : 0) + unscheduled.length;
  const monthItems = [...byDay.entries()]
    .filter(([date]) => date.startsWith(month + '-'))
    .flatMap(([, items]) => items);
  const all = pending
    ? [...(pendingQuery.data?.items ?? []).filter(scope.matchesManual), ...unscheduled]
    : wholeMonth
      ? monthItems
      : (byDay.get(day) ?? []);
  const filtered = (items: AgendaItem[], filter = state) =>
    items.filter((item) => !filter || (item.residual ? 'residual' : item.betState) === filter);
  const agenda = filtered(all).sort(agendaOrder);
  const groups = groupGames(agenda);
  const dailyResults = scope.manual ? manualSummary.data?.dailyResults : undefined;
  const resultsByDay = new Map(dailyResults?.map((result) => [result.date, result]));
  const loading =
    (scope.manual && (query.isPending || manualSummary.isPending)) ||
    (scope.bot && botQuery.isPending);
  const incomplete =
    (scope.manual && (manualSummary.isError || !dailyResults)) ||
    (scope.bot && (botQuery.isError || !botQuery.data));
  const performance = calendarPerformance(
    dates,
    new Map(
      dailyResults?.map((r) => [
        r.date,
        { money: Number(r.profit), units: r.profitUnits === null ? null : Number(r.profitUnits) },
      ]),
    ),
    botResults.daily,
    showUnits,
  );
  const tracks = performance.series
    .filter((series) => series.daily.some((n) => n !== undefined))
    .map((series) => ({
      ...series,
      label:
        series.track === 'units'
          ? 'Unidades'
          : series.track === 'general'
            ? 'Banca geral'
            : 'Polymarket',
      format:
        series.track === 'units'
          ? unitLabel
          : series.track === 'general'
            ? (value: number) => formatDisplayMoney(value.toFixed(2))
            : (value: number) => calendarUsd.format(value),
    }));
  const showResults = !incomplete && !loading;
  const monthlyBot = useMemo(
    () => (monthly && scope.bot && showResults ? botMonthMetrics(botRows, month) : null),
    [botRows, month, monthly, scope.bot, showResults],
  );
  const monthlyGeneral =
    monthly && scope.manual && showResults
      ? manualMonthMetrics(manualSummary.data?.dailyInvestment, month)
      : null;
  const unitTotal = showUnits && showResults ? tracks[0]?.points.at(-1)?.value : undefined;
  const monthlyTotal = dailyResults?.reduce<bigint | null>((total, result) => {
    if (!result.date.startsWith(month)) return total;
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
    monthlyResult =
      resultMode === 'money'
        ? formatDisplayMoney(decimal)
        : Number(decimal).toLocaleString('pt-BR', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }) + ' U';
    monthlyTone = hundredths < 0n ? ' is-negative' : hundredths > 0n ? ' is-positive' : '';
  }

  function clearList() {
    setExpanded('');
    setLimit(pageSize);
  }
  function jumpTo(target: HTMLElement | null) {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }
  function changeFilters(next: CalendarFilters) {
    setCriteria(next);
    clearList();
  }
  function chooseDay(date: string) {
    setMonth(date.slice(0, 7));
    setDay(date);
    setWholeMonth(false);
    setView('scheduled');
    clearList();
  }
  function changeMonth(value: string) {
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) ||
      value < firstCalendarMonth ||
      value > lastCalendarMonth
    )
      return;
    chooseDay(today.startsWith(value) ? today : value + '-01');
    setMonthly(true);
    setWholeMonth(true);
  }
  function step(offset: number) {
    if (monthly) {
      changeMonth(new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7));
    } else {
      const date = new Date(day + 'T12:00:00Z');
      date.setUTCDate(date.getUTCDate() + offset * 7);
      const value = date.toISOString().slice(0, 10);
      if (value.slice(0, 7) >= firstCalendarMonth && value.slice(0, 7) <= lastCalendarMonth)
        chooseDay(value);
    }
  }
  function dailyResult(date: string) {
    const general = resultsByDay.get(date);
    const bot = botResults.daily.get(date);
    if (incomplete)
      return { label: 'Resultado indisponível', content: <span className="sf-muted">—</span> };
    if (!general && !bot) return null;
    if (showUnits) {
      if (general?.profitUnits === null || bot?.units === null)
        return {
          label: 'Sem base em unidades',
          content: (
            <span className="sf-muted" title="Sem base em unidades">
              U indisponível
            </span>
          ),
        };
      const net = Number(general?.profitUnits ?? 0) + (bot?.units ?? 0);
      return {
        label: 'resultado ' + unitLabel(net),
        content: (
          <span className={'sf-net ' + tone(net)}>
            {unitLabel(net).replace(/ U$/, '')}
            <span className="sf-cell-unit"> U</span>
          </span>
        ),
      };
    }
    const manualValue = general ? formatDisplayMoney(general.profit) : '';
    const botValue = bot ? calendarUsd.format(bot.money) : '';
    return {
      label: [
        general ? 'resultado ' + manualValue : '',
        bot ? 'resultado Polymarket ' + botValue : '',
      ]
        .filter(Boolean)
        .join(', '),
      content: (
        <>
          {general && (
            <span title="Banca geral" className={'sf-net ' + tone(Number(general.profit))}>
              {manualValue.replaceAll('\u00a0', ' ')}
            </span>
          )}
          {bot && (
            <span title="Polymarket" className={'sf-net ' + tone(bot.money)}>
              {botValue.replaceAll('\u00a0', ' ')}
            </span>
          )}
        </>
      ),
    };
  }
  const net = dailyResult(day);
  const total = distinctBets(agenda);
  const botCount = distinctBets(agenda.filter((item) => item.orderId));
  return (
    <>
      <div className="sf-agenda">
        <section aria-label="Escolher período" className="sf-picker">
          <header className="sf-flex sf-between sf-header">
            <div className="sf-flex">
              <button
                type="button"
                className="sf-control sf-step"
                aria-label={monthly ? 'Mês anterior' : 'Semana anterior'}
                disabled={month === firstCalendarMonth && (monthly || Number(day.slice(-2)) <= 7)}
                onClick={() => step(-1)}
              >
                ‹
              </button>
              <label className="sf-month">
                {calendarMonth.format(new Date(month + '-01T12:00:00Z')).replace(' de ', ' ')}
                <input
                  type="month"
                  aria-label="Mês do calendário"
                  value={month}
                  min={firstCalendarMonth}
                  max={lastCalendarMonth}
                  onChange={(event) => changeMonth(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="sf-control sf-step"
                aria-label={monthly ? 'Próximo mês' : 'Próxima semana'}
                disabled={month === lastCalendarMonth && (monthly || Number(day.slice(-2)) > 24)}
                onClick={() => step(1)}
              >
                ›
              </button>
            </div>
            <div className="sf-flex sf-toolbar">
              <select
                className="sf-control"
                aria-label="Exibir resultado em"
                value={resultMode}
                onChange={(event) => setResultMode(event.target.value as typeof resultMode)}
              >
                <option value="units">Unidades (U)</option>
                <option value="money">Valor em moeda</option>
              </select>
              <button
                className="sf-control"
                type="button"
                onClick={() => {
                  chooseDay(today);
                  setMonthly(false);
                }}
              >
                Hoje
              </button>
              <button
                type="button"
                className="sf-control"
                aria-pressed={monthly}
                onClick={() => {
                  setMonthly(!monthly);
                  chooseDay(day);
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <rect x="3" y="5" width="18" height="16" rx="2" />
                  <path d="M7 2v6m10-6v6M3 11h18M7 15h2m3 0h2m3 0h1M7 18h2m3 0h2" />
                </svg>
                {monthly ? 'Semana' : 'Mês'}
              </button>
            </div>
          </header>
          <button
            type="button"
            className="sf-control sf-calendar-filter-toggle"
            aria-controls={filterId}
            aria-expanded={showFilters}
            onClick={() => toggleFilters(!showFilters)}
          >
            <span>
              {showFilters ? 'Ocultar filtros' : 'Filtros'} ·{' '}
              {hasFilters ? 'Recorte ativo' : 'Tipster, esporte e origem'}
            </span>
            <span aria-hidden="true">{showFilters ? '−' : '+'}</span>
          </button>
          <div
            id={filterId}
            data-expanded={showFilters}
            className="sf-calendar-controls"
            role="group"
            aria-label="Filtros do calendário"
          >
            <label>
              Tipster
              <select
                className="sf-control"
                aria-label="Tipster do calendário"
                value={criteria.tipster}
                onChange={(e) => changeFilters({ ...criteria, tipster: e.target.value })}
              >
                <option value="">Todos os tipsters</option>
                {criteria.tipster &&
                  !options.tipsters.some(([key]) => key === criteria.tipster) && (
                    <option value={criteria.tipster}>Tipster fora do período</option>
                  )}
                {options.tipsters.map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Esporte
              <select
                className="sf-control"
                aria-label="Esporte do calendário"
                value={criteria.sport}
                onChange={(e) => changeFilters({ ...criteria, sport: e.target.value })}
              >
                <option value="">Todos os esportes</option>
                {criteria.sport && !options.sports.some(([key]) => key === criteria.sport) && (
                  <option value={criteria.sport}>
                    {criteria.sport === '__none__' ? 'Sem esporte' : criteria.sport}
                  </option>
                )}
                {options.sports.map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Origem
              <select
                className="sf-control"
                aria-label="Origem do calendário"
                value={criteria.origin}
                onChange={(e) => {
                  const origin = e.target.value as CalendarFilters['origin'];
                  const compatible = !origin || criteria.tipster.startsWith(origin + ':');
                  changeFilters({
                    ...criteria,
                    origin,
                    tipster: compatible ? criteria.tipster : '',
                  });
                }}
              >
                <option value="">Todas as origens</option>
                <option value="bot">Polymarket</option>
                <option value="manual">Outras casas</option>
              </select>
            </label>
            <button
              className="sf-control"
              type="button"
              disabled={!hasFilters}
              onClick={() => {
                setState('');
                changeFilters(clearCalendarFilters);
              }}
            >
              Limpar filtros
            </button>
          </div>
          {monthly && (
            <div className="sf-month-stats" role="group" aria-label="Resumo do mês">
              <div className="sf-month-counts">
                {(
                  [
                    ['Apostas', monthItems],
                    ['Abertas', filtered(monthItems, 'open')],
                    ['Liquidadas', filtered(monthItems, 'settled')],
                  ] as const
                ).map(([label, items]) => (
                  <span key={label}>
                    {label}
                    <b>{showResults ? distinctBets(items) : '—'}</b>
                  </span>
                ))}
                {showUnits && (
                  <span className="sf-stats-net">
                    Resultado em U
                    <b className={'sf-net ' + tone(unitTotal ?? 0)}>
                      {unitTotal === undefined ? '—' : unitLabel(unitTotal)}
                    </b>
                  </span>
                )}
              </div>
              <div className="sf-month-investments">
                {(
                  [
                    ['Polymarket', 'USD', monthlyBot],
                    ['Outras casas', 'BRL', monthlyGeneral],
                  ] as const
                ).map(
                  ([label, coin, metrics]) =>
                    metrics && (
                      <div
                        className="sf-month-account"
                        key={coin}
                        role="group"
                        aria-label={label + ' · ' + coin}
                      >
                        <strong>
                          {label}
                          <small>{coin}</small>
                        </strong>
                        <span>
                          Volume<b>{format(metrics.volume, coin)}</b>
                        </span>
                        <span>
                          ROI
                          <b className={'sf-net ' + tone(metrics.roi ?? 0)}>{pct(metrics.roi)}</b>
                        </span>
                      </div>
                    ),
                )}
              </div>
            </div>
          )}
          <div
            className={'sf-dates' + (monthly ? ' all' : '')}
            ref={datesRef}
            tabIndex={-1}
            role="group"
            aria-label={monthly ? 'Dias do mês' : 'Dias da semana'}
          >
            {monthly &&
              weekdayNames.map((w) => (
                <span className="sf-weekname sf-muted" key={w.long}>
                  {w.short}
                </span>
              ))}
            {monthly && <span className="sf-weekname sf-week-label">Sem.</span>}
            {dates.map((date, index) => {
              if (!date) return <span key={'blank' + index} />;
              const rows = byDay.get(date) ?? [];
              const count = distinctBets(filtered(rows));
              const bots = distinctBets(filtered(rows).filter((item) => item.orderId));
              const result = dailyResult(date);
              const label = [
                dayLabel(date),
                countLabel(count, 'aposta'),
                bots ? bots + ' da Polymarket' : '',
                result?.label ?? 'sem resultado',
              ]
                .filter(Boolean)
                .join(', ');
              return (
                <button
                  className={
                    'sf-date ' +
                    (date.startsWith(month) ? '' : 'adjacent ') +
                    (showResults ? performance.heat[index] : '')
                  }
                  type="button"
                  aria-label={label}
                  title={label}
                  aria-pressed={!wholeMonth && !pending && date === day}
                  aria-current={date === today ? 'date' : undefined}
                  key={date}
                  onClick={() => chooseDay(date)}
                >
                  {!monthly && <span className="sf-muted">{weekdayNames[index]!.short}</span>}
                  <b>
                    {Number(date.slice(-2))}
                    {!date.startsWith(month) && '/' + date.slice(5, 7)}
                  </b>
                  <span className="sf-values">
                    {result?.content ?? <span className="sf-muted">—</span>}
                  </span>
                  <span className="sf-muted sf-qty">
                    {count ? (
                      <>
                        {count}
                        <span className="sf-suffix">{count === 1 ? ' aposta' : ' apostas'}</span>
                      </>
                    ) : (
                      ' '
                    )}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              className="sf-control sf-agenda-jump"
              onClick={() => jumpTo(agendaRef.current)}
            >
              {pending
                ? 'Ver pendências'
                : wholeMonth
                  ? 'Ver agenda do mês'
                  : 'Ver agenda de ' + day.slice(8) + '/' + day.slice(5, 7)}
              <span>{countLabel(total, 'aposta')} ↓</span>
            </button>
            {monthly && (
              <div className={'sf-week-band' + (showUnits ? ' sf-week-units' : '')}>
                {Array.from({ length: Math.ceil(dates.length / 7) }, (_, week) => {
                  const values = tracks.filter((t) => t.weeks[week] !== undefined);
                  return (
                    <div
                      key={'total' + week}
                      className="sf-week-total"
                      style={{ gridRow: week + 2 }}
                      role="group"
                      aria-label={'Resultado da semana ' + (week + 1)}
                    >
                      <small className="sf-week-index">Sem. {week + 1}</small>
                      {showResults && values.length
                        ? values.map((t) => {
                            const n = t.weeks[week];
                            return (
                              <span
                                key={t.track}
                                className={'sf-net ' + tone(n ?? 0)}
                                title={t.label}
                              >
                                {n == null ? (
                                  '—'
                                ) : t.track === 'units' ? (
                                  <>
                                    {t.format(n).replace(/ U$/, '')}
                                    <span className="sf-cell-unit"> U</span>
                                  </>
                                ) : (
                                  t.format(n)
                                )}
                              </span>
                            );
                          })
                        : '—'}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {monthly && showResults && (
            <CalendarCurve series={tracks.filter((t) => t.points.length > 0)} />
          )}
          {showResults && (
            <CalendarHighlights
              dates={dates}
              tracks={tracks}
              chooseDay={chooseDay}
              today={today}
              units={showUnits}
              criteria={criteria}
              workspace={workspace}
              bot={botResults.daily}
            />
          )}
          <div className="sf-flex sf-between sf-subbar sf-muted">
            <div
              className="sf-flex sf-totals"
              role="group"
              aria-label="Resultado líquido do mês por banca"
            >
              {scope.manual && (
                <span>
                  Banca geral · Mês{' '}
                  <output aria-label="Resultado líquido do mês" className={'sf-net' + monthlyTone}>
                    {monthlyResult}
                  </output>
                </span>
              )}
              {scope.bot && (
                <span>
                  {hasSelection ? 'Polymarket · Mês filtrado' : 'Polymarket · Mês inteiro'}{' '}
                  <output
                    aria-label="Resultado Polymarket no mês"
                    className={'sf-net ' + tone(botResults.total)}
                  >
                    {botQuery.data
                      ? calendarUsd.format(botResults.total)
                      : botQuery.isError
                        ? 'Indisponível'
                        : 'Carregando…'}
                  </output>
                </span>
              )}
            </div>
            <div className="sf-flex">
              {monthly && !wholeMonth && (
                <button
                  className="sf-text"
                  type="button"
                  onClick={() => {
                    setWholeMonth(true);
                    setView('scheduled');
                    clearList();
                  }}
                >
                  Ver o mês inteiro
                </button>
              )}
              <button
                className="sf-text"
                type="button"
                aria-pressed={pending}
                onClick={() => {
                  setView(pending ? 'scheduled' : 'pending');
                  clearList();
                }}
              >
                {pending ? 'Voltar à programação' : 'Pendências (' + pendingCount + ')'}
              </button>
            </div>
          </div>
        </section>
        <section
          className="sf-schedule"
          aria-label="Agenda de eventos"
          ref={agendaRef}
          tabIndex={-1}
        >
          <button
            type="button"
            className="sf-agenda-jump sf-text"
            onClick={() => jumpTo(datesRef.current)}
          >
            ↑ Voltar aos dias
          </button>
          <div className="sf-flex sf-between">
            <div aria-live="polite">
              <h2 className="sf-title">
                {pending
                  ? 'Datas a conferir'
                  : wholeMonth
                    ? 'Agenda do mês'
                    : calendarTime.format(new Date(day + 'T12:00:00Z')).replace(' de ', ' ')}
              </h2>
              <div className="sf-muted">
                {countLabel(groups.length, 'jogo')} · {countLabel(total, 'aposta')}
                {agenda.length !== total ? ' · ' + agenda.length + ' seleções' : ''}
                {botCount && botCount === total ? ' · Polymarket' : ''}
              </div>
              {!pending && !wholeMonth && !incomplete && (
                <div className="sf-day-total sf-muted">
                  {net ? <>Resultado líquido do dia {net.content}</> : 'Sem resultado no dia'}
                </div>
              )}
            </div>
            <div
              role="group"
              aria-label="Situação das apostas no calendário"
              className="sf-filters"
            >
              {filters.map(([key, label]) => {
                const count = distinctBets(filtered(all, key));
                return (key === 'cancelled' || key === 'residual') &&
                  !count &&
                  state !== key ? null : (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={state === key}
                    onClick={() => {
                      setState(key);
                      clearList();
                    }}
                  >
                    {label} {count}
                  </button>
                );
              })}
            </div>
          </div>
          {pending && <p className="sf-muted">Eventos sem data ou adiados, de todos os meses.</p>}
          {showResults && !pending && !wholeMonth && (
            <CalendarDayIndicators
              day={day}
              units={showUnits}
              unitLabel={unitLabel}
              bot={botRows}
              manual={
                scope.manual && (all.some((item) => !('orderId' in item)) || resultsByDay.has(day))
              }
              manualResult={
                resultsByDay.has(day) ? Number(resultsByDay.get(day)!.profit) : undefined
              }
              criteria={criteria}
              workspace={workspace}
              select={(tipster) => {
                changeFilters({ ...criteria, tipster });
                setState('');
              }}
            />
          )}
          {loading && <LoadingStatus>Carregando agenda…</LoadingStatus>}
          {scope.bot && botQuery.isError && (
            <p role="alert">
              Não foi possível atualizar as apostas da Polymarket.{' '}
              <button className="sf-text" type="button" onClick={() => void botQuery.refetch()}>
                Tentar novamente
              </button>
            </p>
          )}
          {scope.manual && (query.isError || monthQuery.isError || manualSummary.isError) && (
            <p role="alert">
              Não foi possível carregar o calendário.{' '}
              <button
                className="sf-text"
                type="button"
                onClick={() => {
                  if (monthQuery.isError) void monthQuery.refetch();
                  if (hasSelection && totalsQuery.isError) void totalsQuery.refetch();
                  if (pending) void pendingQuery.refetch();
                }}
              >
                Tentar novamente
              </button>
            </p>
          )}
          <div className="sf-list">
            {!groups.length &&
              (!scope.manual || query.isSuccess) &&
              (!scope.bot || botQuery.isSuccess) && (
                <div className="sf-none">
                  {hasFilters
                    ? 'Nenhuma aposta com este filtro.'
                    : pending
                      ? 'Nenhuma data pendente.'
                      : wholeMonth
                        ? 'Nenhum jogo neste mês.'
                        : 'Nenhum jogo neste dia.'}
                  {hasFilters ? (
                    <button
                      type="button"
                      className="sf-control"
                      onClick={() => changeFilters(clearCalendarFilters)}
                    >
                      Ver todas
                    </button>
                  ) : pending || wholeMonth || day !== today ? (
                    <button
                      type="button"
                      className="sf-control"
                      onClick={() => {
                        chooseDay(today);
                        setMonthly(false);
                      }}
                    >
                      Voltar para hoje
                    </button>
                  ) : null}
                </div>
              )}
            {groups.slice(0, limit).map((game) => (
              <Game
                key={game.key}
                game={game}
                expanded={expanded === game.key}
                toggle={() => setExpanded(expanded === game.key ? '' : game.key)}
                open={open}
                withDate={wholeMonth || pending}
                showUnits={showUnits}
              />
            ))}
          </div>
          {groups.length > limit && (
            <button className="sf-control" type="button" onClick={() => setLimit(limit + pageSize)}>
              Mostrar mais jogos ({groups.length - limit})
            </button>
          )}
          <footer className="sf-foot sf-flex sf-between sf-muted">
            <span>Horário de Brasília · Resultado pela data do jogo</span>
            <details>
              <summary>Como calculamos</summary>
              <p>
                O volume inclui todas as entradas do mês pela data do jogo, inclusive as abertas e
                as promocionais. O ROI divide o lucro em dinheiro pelo custo da parcela encerrada,
                com as taxas conhecidas. Sem capital realizado, mostramos um traço. Tipster, esporte
                e origem filtram o mês. A situação filtra a agenda.
              </p>
              <p>
                A agenda mostra cada jogo no seu dia. Vendas parciais e liquidações entram no
                resultado do dia do jogo, mesmo quando acontecem depois. Para bilhetes com várias
                seleções, o resultado entra na data do último jogo quando todas as datas estiverem
                preenchidas.
              </p>
              <p>
                Em unidades, somamos o resultado da banca geral em U e o lucro ou prejuízo de cada
                posição da Polymarket dividido pela stake configurada na entrada. Na falta desse
                registro, usamos o custo da posição. Em moeda, cada banca aparece separadamente.
              </p>
            </details>
          </footer>
        </section>
      </div>
      {!pending && scope.bot && (
        <PolymarketRealSummary
          view="calendar"
          calendarFilter={scope.matchesBot}
          from={wholeMonth ? month + '-01' : day}
          to={wholeMonth ? lastDay : day}
        />
      )}
    </>
  );
}
