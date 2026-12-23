import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { betPageSchema, type Bet, type RealPosition, type Workspace } from '@stakeframe/shared';
import { request } from './api.js';
import { calendarTotals } from './calendar-data.js';
import {
  botDayEntries,
  calendarComparison,
  calendarExtremes,
  calendarPerformance,
  calendarScope,
  dayMetrics,
  dayRanking,
  manualDayEntries,
  type CalendarFilters,
} from './calendar-model.js';
import { format, pct, tickets } from './central-model.js';
import { dayName, short } from './central-ui.js';
import { formatDisplayMoney } from './preferences.js';

type Track = ReturnType<typeof calendarPerformance>['series'][number] & {
  label: string;
  format: (n: number) => string;
};
type Common = { criteria: CalendarFilters; workspace: Workspace; units: boolean };
const tone = (n: number) => (n > 0 ? 'gain' : n < 0 ? 'loss' : '');

export function CalendarHighlights({
  dates,
  tracks,
  today,
  chooseDay,
  bot,
  criteria,
  workspace,
  units,
}: Common & {
  dates: (string | null)[];
  tracks: Track[];
  today: string;
  chooseDay: (date: string) => void;
  bot: Parameters<typeof calendarPerformance>[2];
}) {
  const [compare, setCompare] = useState(false);
  const { current, previous } = calendarComparison(dates, today);
  const manual = calendarScope(criteria).manual;
  const before = useQuery({
    queryKey: [
      'product',
      'calendar-totals',
      previous[0],
      previous.at(-1),
      criteria.tipster,
      criteria.sport,
      workspace.version,
    ],
    queryFn: ({ signal }) =>
      calendarTotals(previous[0]!, previous.at(-1)!, criteria.tipster, criteria.sport, signal),
    enabled: compare && !!previous.length && manual && !!tracks.length,
  });
  const daily = before.data?.dailyResults;
  const old =
    compare && previous.length && (!manual || (daily && !before.isError))
      ? calendarPerformance(
          previous,
          new Map(
            manual
              ? daily?.map((r) => [
                  r.date,
                  {
                    money: Number(r.profit),
                    units: r.profitUnits === null ? null : Number(r.profitUnits),
                  },
                ])
              : [],
          ),
          bot,
          units,
        ).series
      : undefined;
  const visible = tracks.filter(
    (t) =>
      t.points.some((p) => p.day > 0) && t.daily.some((n, i) => n != null && dates[i]! <= today),
  );
  if (!visible.length || !current.length) return null;
  return (
    <div className="sf-month-insights">
      {visible.map((track) => {
        const daily = track.daily.map((value, i) =>
          dates[i] && dates[i]! <= today ? value : undefined,
        );
        const { best, worst } = calendarExtremes(dates, daily);
        if (!best) return null;
        const prior = old?.find((t) => t.track === track.track)?.points.at(-1)?.value;
        const now = daily.reduce<number>((s, n) => s + (n ?? 0), 0);
        return (
          <div key={track.track}>
            <div className="sf-flex sf-extremes">
              <span className="sf-muted">{track.label}</span>
              {(
                [
                  ['Melhor dia', best],
                  ['Pior dia', worst],
                ] as const
              ).map(
                ([label, point]) =>
                  point && (
                    <button
                      key={label}
                      className="sf-control"
                      type="button"
                      onClick={() => chooseDay(point.date)}
                    >
                      {label} · {dayName(point.date).slice(0, 5)}{' '}
                      <b className={'sf-net ' + tone(point.value)}>{track.format(point.value)}</b>
                    </button>
                  ),
              )}
            </div>
            {compare && old && (
              <p className="sf-muted">
                {dayName(current[0]!)} – {dayName(current.at(-1)!)} · {track.format(now)}
                {' / '}
                {dayName(previous[0]!)} – {dayName(previous.at(-1)!)} ·{' '}
                {prior == null ? 'Sem resultado comparável' : track.format(prior)}
                {prior != null && (
                  <>
                    {' '}
                    · Diferença{' '}
                    <b className={'sf-net ' + tone(now - prior)}>{track.format(now - prior)}</b>
                  </>
                )}
              </p>
            )}
          </div>
        );
      })}
      {!!previous.length && (
        <button
          type="button"
          className="sf-text"
          aria-expanded={compare}
          onClick={() => setCompare(!compare)}
        >
          {compare
            ? 'Fechar comparação'
            : 'Comparar com ' +
              (previous.length === 1
                ? 'o dia anterior'
                : 'os ' + previous.length + ' dias anteriores')}
        </button>
      )}
      {compare && manual && previous.length > 0 && before.isPending && (
        <small>Consultando período anterior…</small>
      )}
      {compare && manual && previous.length > 0 && before.isError && (
        <button type="button" className="sf-text" onClick={() => void before.refetch()}>
          Comparação indisponível · Tentar novamente
        </button>
      )}
    </div>
  );
}

// The agenda lists legs, while /bets with dateBasis=event attributes each ticket
// to the date of its last game. Never assign the whole stake to every leg.
async function dayBets(day: string, signal: AbortSignal) {
  const bets = new Map<string, Bet>();
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({
      from: day,
      to: day,
      dateBasis: 'event',
      page: String(page),
      pageSize: '100',
    });
    const data = await request('/api/v1/bets?' + params, betPageSchema, { signal });
    for (const item of data.items) bets.set(item.id, item);
    if (bets.size === data.total) return [...bets.values()];
    if (!data.items.length || page * 100 >= data.total) throw Error('Leitura parcial dos bilhetes');
  }
}

export function CalendarDayIndicators({
  criteria,
  workspace,
  units,
  day,
  bot,
  manual,
  manualResult,
  unitLabel,
  select,
}: Common & {
  day: string;
  bot: RealPosition[];
  manual: boolean;
  manualResult: number | undefined;
  unitLabel: (v: number) => string;
  select: (key: string) => void;
}) {
  const query = useQuery({
    queryKey: ['product', 'calendar-day-bets', day, workspace.version],
    queryFn: ({ signal }) => dayBets(day, signal),
    enabled: manual,
    retry: 1,
  });
  const automated = botDayEntries(bot, day);
  const general =
    manual && query.data
      ? manualDayEntries(
          tickets(query.data, workspace).filter((row) => row.day === day),
          criteria,
        )
      : [];
  const mismatch =
    manual &&
    query.data &&
    Math.abs((dayMetrics(general, false).result ?? 0) - (manualResult ?? 0)) >= 0.005;
  if (!automated.length && !manual) return null;
  return (
    <div className="sf-daily-insights">
      {(
        [
          ['USD', 'Polymarket', automated],
          ['BRL', 'Outras casas', mismatch || query.isError ? [] : general],
        ] as const
      ).map(([coin, label, entries]) => {
        if (!entries.length) return null;
        const money = (amount: number | null) =>
          coin === 'BRL' && amount != null
            ? formatDisplayMoney(amount.toFixed(2))
            : format(amount, coin);
        const summary = dayMetrics(entries, units);
        const ranking = dayRanking(entries, units);
        return (
          <details key={coin}>
            <summary>
              <strong>Tipsters do dia · {label}</strong>
              <span>
                Volume {money(summary.volume)} · ROI {pct(summary.roi)}
              </span>
            </summary>
            {ranking.map((r, i) => (
              <button
                type="button"
                key={r.key}
                className="sf-day-tipster"
                onClick={() => select(r.key)}
              >
                <span>
                  {i + 1}. {short(r.label)}
                  <small>
                    {r.count} {r.count === 1 ? 'entrada' : 'entradas'} · {money(r.volume)}
                  </small>
                </span>
                <span>
                  <b className={'sf-net ' + tone(r.result ?? 0)}>
                    {r.result == null ? '—' : units ? unitLabel(r.result) : money(r.result)}
                  </b>
                  <small>ROI {pct(r.roi)}</small>
                </span>
              </button>
            ))}
            <p className="sf-muted">
              Todos os estados · Volume de entradas pela data do jogo. ROI sobre o custo realizado
              em dinheiro. Selecione um tipster para filtrar a agenda.
            </p>
          </details>
        );
      })}
      {manual && (query.isError || mismatch) && (
        <button type="button" className="sf-text" onClick={() => void query.refetch()}>
          Indicadores das outras casas indisponíveis · Tentar novamente
        </button>
      )}
    </div>
  );
}
