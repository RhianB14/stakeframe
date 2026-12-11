import {
  overviewOpenBets,
  openPolymarketExposure,
  settledPolymarket,
} from './overview-bankroll.js';
import { usePolymarketBuyingPower, usePolymarketRealEntries } from './polymarket-real-summary.js';
import { PolymarketProfit } from './polymarket-profit.js';
import { calendarPolymarketResults } from './calendar-model.js';
import { combinedBankrollBRL, displayLocale, formatDisplayMoney } from './preferences.js';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { reportSchema, saoPauloDate, type Workspace } from '@stakeframe/shared';
import { request } from './api.js';
import { Button } from '../components/ui/button.js';
import { ProductErrorIcon } from './product-error-icon.js';
import { readChartTokens } from './chart-tokens.js';
import { axisTick, chartHasSample, lowChartSampleMessage, resultDomain } from './chart-domain.js';

const usdMoney = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });

export function OverviewReport({
  version,
  workspace,
  amountMode,
  hideAmounts,
  openBetCount,
  selectedDate,
  onSelectDate,
}: {
  version: number;
  workspace: Workspace;
  amountMode: 'money' | 'units';
  hideAmounts: boolean;
  openBetCount: number | undefined;
  selectedDate: string;
  onSelectDate: (date: string) => void;
}) {
  const today = saoPauloDate(new Date());
  const month = today.slice(0, 7);
  const query = useQuery({
    queryKey: ['product', 'overview-report', month, version],
    queryFn: () => request(`/api/v1/reports?from=${month}-01&to=${today}`, reportSchema),
  });
  const betsQuery = useQuery({
    queryKey: ['product', 'overview-open-bets', version],
    queryFn: ({ signal }) => overviewOpenBets(signal),
  });
  const chart = readChartTokens();
  const unit = workspace.units.find((value) => value.month === month) ?? null;
  const unitCents = unit ? moneyCents(unit.amount) : 0n;
  const buckets = query.data?.timeline ?? [];
  const bucketsByDate = new Map(buckets.map((bucket) => [bucket.date, bucket]));
  const selectedBucket = bucketsByDate.get(selectedDate);
  const openBets = betsQuery.data ?? [];
  const { data: polymarket, isSuccess: realLoaded } = usePolymarketBuyingPower();
  const positions = openPolymarketExposure(polymarket?.entries ?? []);
  const { data: realEntries } = usePolymarketRealEntries();
  const settled = settledPolymarket(realEntries ?? [], selectedDate);
  const settledDays = useMemo(
    () => calendarPolymarketResults(realEntries ?? [], month).daily,
    [realEntries, month],
  );
  const dailyManual = selectedBucket?.metrics.profit ?? '0.00';
  const dailyResult = realLoaded ? combinedBankrollBRL(dailyManual, settled.profit) : null;
  const dailyCount = (selectedBucket?.metrics.settledBets ?? 0) + settled.count;
  const balances = polymarket?.balances;
  const portfolio = !realLoaded ? null : !polymarket ? 0 : (balances?.portfolio ?? null);
  const available = balances ? balances.available : (polymarket?.buyingPower ?? null);
  const combined = portfolio === null ? null : combinedBankrollBRL(workspace.bankroll, portfolio);
  const exposure = realLoaded ? combinedBankrollBRL(workspace.exposure, positions.cost) : null;
  const bankroll = Number(combined);
  const unitPercent = bankroll > 0 && unit ? (Number(unit.amount) / bankroll) * 100 : null;
  const exposurePercent =
    bankroll > 0 && exposure !== null ? (Number(exposure) / bankroll) * 100 : null;
  function combinedAmount(amount: string | null, manual: string, usd: number | null) {
    if (hideAmounts) return '••••';
    if (amount !== null && (amountMode === 'money' || unitCents > 0n))
      return dashboardAmount(amount, unit?.amount ?? null, amountMode, false);
    if (amount !== null) return formatDisplayMoney(amount);
    return (
      formatDisplayMoney(manual, 'BRL') +
      ' + ' +
      (usd === null ? 'Polymarket pendente' : usdMoney.format(usd))
    );
  }
  const potentialProfitCents = openBets.reduce((total, bet) => {
    if (bet.stake === null || bet.odds === null) return total;
    const stake = Number(bet.stake);
    const odds = Number(bet.odds);
    if (!Number.isFinite(stake) || !Number.isFinite(odds) || odds <= 1) return total;
    return total + Math.round(stake * (odds - 1) * 100);
  }, 0);
  const potentialProfit = centsMoney(BigInt(potentialProfitCents));

  const series = useMemo(() => {
    let running = 0n;
    return buckets.map((bucket) => {
      const change = moneyCents(bucket.metrics.profit);
      running += change;
      return {
        date: bucket.date,
        accumulated: unitCents > 0n ? Number(running) / Number(unitCents) : Number(running) / 100,
        period: unitCents > 0n ? Number(change) / Number(unitCents) : Number(change) / 100,
        bets: bucket.metrics.bets,
      };
    });
  }, [buckets, unitCents]);
  const observed = series.filter((row) => row.bets > 0);
  const drawable = chartHasSample(observed.length);
  const latest = series.at(-1)?.accumulated ?? 0;
  const ceiling = series.reduce((best, row) => Math.max(best, row.accumulated), 0);
  const drawdown = series.reduce(
    (result, row) => {
      const nextPeak = Math.max(result.peak, row.accumulated);
      return { peak: nextPeak, worst: Math.max(result.worst, nextPeak - row.accumulated) };
    },
    { peak: 0, worst: 0 },
  ).worst;
  const underwaterDays = series.filter((row) => row.accumulated < ceiling).length;
  const observedBets = observed.reduce((total, row) => total + row.bets, 0);
  const losingBets = observed
    .filter((row) => row.period < 0)
    .reduce((total, row) => total + row.bets, 0);
  const losingPercent = observedBets ? Math.round((losingBets / observedBets) * 100) : 0;
  const last14 = buckets.slice(-14);
  const redDays = last14.filter((bucket) => moneyCents(bucket.metrics.profit) < 0n).length;
  const last14ProfitCents = last14.reduce(
    (total, bucket) => total + moneyCents(bucket.metrics.profit),
    0n,
  );
  const last14ProfitUnits =
    unitCents > 0n
      ? Number(last14ProfitCents) / Number(unitCents)
      : Number(last14ProfitCents) / 100;
  const dateStart = shiftDate(selectedDate, -13);
  const days = Array.from({ length: 21 }, (_, index) => shiftDate(dateStart, index));
  const todayIndex = days.indexOf(today);
  const monthLabel = new Intl.DateTimeFormat(displayLocale(), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${selectedDate}T12:00:00Z`));
  const rangeProfit = (date: string) => {
    const bucket = bucketsByDate.get(date);
    const botDay = settledDays.get(date);
    if (!realLoaded || !query.isSuccess) return 'Resultado pendente';
    if (!bucket?.metrics.bets && !botDay) return 'Sem apostas';
    const manual = bucket?.metrics.profit ?? '0.00';
    const usd = botDay?.money ?? 0;
    return combinedAmount(combinedBankrollBRL(manual, usd), manual, usd);
  };
  const moveSelectedDate = (offset: number) => onSelectDate(shiftDate(selectedDate, offset));

  return (
    <div className="overview-report">
      <section className="panel overview-timeline-panel" aria-label="Activity timeline">
        <div className="bettrack-timeline-month">
          <span>{monthLabel}</span>
          <button type="button" aria-label="Previous day" onClick={() => moveSelectedDate(-1)}>
            ‹
          </button>
          <button type="button" aria-label="Next day" onClick={() => moveSelectedDate(1)}>
            ›
          </button>
        </div>
        <div className="overview-timeline" role="group" aria-label="Days around the selected date">
          <div className="overview-timeline-track" />
          {days.map((date, index) => {
            const bucket = bucketsByDate.get(date);
            const botDay = settledDays.get(date);
            const dayProfit = combinedBankrollBRL(
              bucket?.metrics.profit ?? '0.00',
              botDay?.money ?? 0,
            );
            const isToday = date === today;
            const isSelected = date === selectedDate;
            return (
              <button
                key={date}
                type="button"
                className={`overview-timeline-day${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`}
                style={{ left: `${(index / Math.max(1, days.length - 1)) * 100}%` }}
                aria-label={`${formatDay(date)} · ${rangeProfit(date)}`}
                aria-pressed={isSelected}
                title={`${formatDay(date)} · ${rangeProfit(date)}`}
                onClick={() => onSelectDate(date)}
              >
                {botDay || (bucket && bucket.metrics.bets > 0) ? (
                  <span
                    className={`overview-day-marker${dayProfit !== null && moneyCents(dayProfit) < 0n ? ' is-negative' : ''}`}
                  />
                ) : null}
                {isToday ? <span className="overview-today-marker" /> : null}
              </button>
            );
          })}
        </div>
        <div className="bettrack-timeline-labels" aria-hidden="true">
          <span style={{ left: '0%' }}>{formatDayShort(days[0]!)}</span>
          <span style={{ left: `${(7 / 20) * 100}%` }}>{formatDayShort(days[7]!)}</span>
          {todayIndex >= 0 ? (
            <span style={{ left: `${(todayIndex / 20) * 100}%` }}>TODAY</span>
          ) : null}
        </div>
      </section>

      <div className="overview-dashboard-metrics">
        <section className="bettrack-dashboard-metric">
          <div className="bettrack-metric-heading">
            <span>Banca total</span>
            <MetricHelp label="What Bankroll means">
              Banca geral mais o portfólio Polymarket, que inclui o saldo livre e o valor atual das
              posições.
            </MetricHelp>
          </div>
          <strong>{combinedAmount(combined, workspace.bankroll, portfolio)}</strong>
          <div className="bettrack-metric-divider" />
          <div className="bettrack-metric-split">
            <span>1 UNIT</span>
            <span>OF BANKROLL</span>
          </div>
          <div className="bettrack-metric-unit-value">
            <b>{unit ? dashboardAmount(unit.amount, unit.amount, amountMode, hideAmounts) : '—'}</b>
            <b
              className={
                unitPercent === null || unitPercent < 1 || unitPercent > 3
                  ? 'is-warning'
                  : 'is-good'
              }
            >
              {hideAmounts ? '••••' : unitPercent === null ? '—' : `${unitPercent.toFixed(1)}%`}
            </b>
          </div>
          <div className="bettrack-unit-track" aria-hidden="true">
            <i style={{ left: `${Math.min(100, Math.max(2, (unitPercent ?? 0) * 12.5))}%` }} />
            <span />
          </div>
          <small>
            {unitPercent === null
              ? 'NO UNIT SET'
              : unitPercent < 1 || unitPercent > 3
                ? 'OUTSIDE 1–3%'
                : 'WITHIN 1–3%'}
          </small>
          {polymarket && (
            <>
              <div className="bettrack-metric-divider" />
              <div className="bettrack-metric-unit-value">
                <span>
                  Portfólio Polymarket
                  {balances && Date.now() - balances.checkedAt > 120_000 ? ' · última leitura' : ''}
                </span>
                <b>
                  {hideAmounts
                    ? '••••'
                    : portfolio === null
                      ? 'Pendente'
                      : usdMoney.format(portfolio)}
                </b>
              </div>
              <div className="bettrack-metric-unit-value">
                <span>Disponível para negociar</span>
                <b>
                  {hideAmounts
                    ? '••••'
                    : available === null
                      ? 'Pendente'
                      : usdMoney.format(available)}
                </b>
              </div>
            </>
          )}
        </section>

        <section className="bettrack-dashboard-metric">
          <div className="bettrack-metric-heading">
            <span>AT STAKE NOW</span>
            <MetricHelp label="What At stake now means">
              The real amount committed to open bets, before any result is known.
            </MetricHelp>
          </div>
          <strong>
            {combinedAmount(exposure, workspace.exposure, realLoaded ? positions.cost : null)}
          </strong>
          <div className="bettrack-metric-divider" />
          <div className="bettrack-metric-split">
            <span>
              {hideAmounts
                ? '••••'
                : openBetCount === undefined
                  ? 'Carregando apostas'
                  : `${openBetCount} ${openBetCount === 1 ? 'aposta aberta' : 'apostas abertas'}` +
                    (positions.residual ? ` · ${positions.residual} com saldo residual` : '')}
            </span>
            <span>
              {hideAmounts
                ? '••••'
                : exposurePercent === null
                  ? '—'
                  : `${exposurePercent.toFixed(1)}% OF BANKROLL`}
            </span>
          </div>
          <div className="bettrack-metric-bottom">
            <span>IF EVERYTHING LANDS</span>
            <b>
              {betsQuery.isSuccess
                ? combinedAmount(
                    realLoaded
                      ? combinedBankrollBRL(potentialProfit, positions.potentialProfit)
                      : null,
                    potentialProfit,
                    realLoaded ? positions.potentialProfit : null,
                  )
                : '—'}
            </b>
          </div>
        </section>

        <section className="bettrack-dashboard-metric">
          <div className="bettrack-metric-heading">
            <span>THE DAY</span>
            <MetricHelp label="What The day means">
              Settled result for the date selected on the activity timeline.
            </MetricHelp>
          </div>
          <strong className={`is-${dailyResult !== null ? signTone(dailyResult) : 'neutral'}`}>
            {combinedAmount(dailyResult, dailyManual, realLoaded ? settled.profit : null)}
          </strong>
          <div className="bettrack-metric-divider" />
          <div className="bettrack-metric-split">
            <span>Realizado no dia</span>
            <span>{realLoaded && query.isSuccess ? `${dailyCount} liquidadas` : '—'}</span>
          </div>
          <div className="bettrack-metric-bottom">
            <span>NO CAP SET</span>
            <a href="#finance">SET ONE</a>
          </div>
        </section>
      </div>

      <PolymarketProfit sync={polymarket?.bankrollSync} hidden={hideAmounts} />
      <div className="overview-running-layout">
        <section className="panel overview-running-panel">
          <div className="bettrack-running-head">
            <div className="bettrack-running-title">
              <h2>Resultado acumulado · Banca geral</h2>
              <MetricHelp label="What Running result means">
                The cumulative result of settled bets by event date.
              </MetricHelp>
            </div>
            <div className="bettrack-running-ceiling">
              <span>AT YOUR BEST POINT</span>
              <b>CEILING {hideAmounts ? '••••' : signedUnits(ceiling)}</b>
            </div>
          </div>
          <strong
            className={`bettrack-running-value is-${latest < 0 ? 'negative' : latest > 0 ? 'positive' : 'neutral'}`}
          >
            {hideAmounts ? '••••' : signedUnits(latest)}
          </strong>
          {query.isError ? (
            <div className="notice warning product-error-alert" role="alert">
              <ProductErrorIcon />
              <div>
                <p>Could not load the result.</p>
                <Button variant="ghost" onClick={() => void query.refetch()}>
                  Try again
                </Button>
              </div>
            </div>
          ) : !query.data ? (
            <p role="status">Calculating result…</p>
          ) : drawable ? (
            <div
              className="report-chart bettrack-running-chart"
              role="img"
              aria-label={`Running result this month. Ends at ${signedUnits(latest)} across ${query.data.metrics.settledBets} settled bets.`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ left: 0, right: 2, top: 8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="bettrack-running-gradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={chart['--pos']} stopOpacity={0.34} />
                      <stop offset="100%" stopColor={chart['--pos']} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    vertical={false}
                    stroke={chart['--border']}
                    strokeDasharray="3 3"
                  />
                  <XAxis dataKey="date" hide />
                  <YAxis
                    width={64}
                    domain={resultDomain(series.map((row) => row.accumulated))}
                    tickFormatter={axisTick}
                    stroke={chart['--text-tertiary']}
                  />
                  <ReferenceLine y={0} stroke={chart['--border-strong']} />
                  <Tooltip
                    content={({ active, payload }) =>
                      active && payload?.[0] ? (
                        <div className="report-tooltip">
                          {formatDay(String(payload[0].payload.date))}
                          <br />
                          Day: {signedUnits(Number(payload[0].payload.period))}
                          <br />
                          Running: {signedUnits(Number(payload[0].payload.accumulated))}
                        </div>
                      ) : null
                    }
                  />
                  <Legend verticalAlign="bottom" height={24} />
                  <Area
                    type="monotone"
                    dataKey="accumulated"
                    name="Resultado acumulado"
                    stroke={chart['--pos']}
                    strokeWidth={1.6}
                    fill="url(#bettrack-running-gradient)"
                    dot={false}
                    activeDot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="panel-footnote">
              {observed.length === 0
                ? 'No bets with an eligible event date this month.'
                : lowChartSampleMessage(observed.length)}
            </p>
          )}
          <div className="bettrack-running-foot">
            <span>WORST DRAWDOWN {hideAmounts ? '••••' : `${drawdown.toFixed(1)} U`}</span>
            <span>
              {underwaterDays} {underwaterDays === 1 ? 'DAY' : 'DAYS'} UNDERWATER
            </span>
            <span>{losingPercent}% OF YOUR BETS, BELOW</span>
          </div>
        </section>

        <aside className="panel overview-insights">
          <div className="section-heading">
            <div className="bettrack-insights-title">
              <h2>Insights · Banca geral</h2>
            </div>
          </div>
          <div className="bettrack-insight-card">
            <strong>UNIT / BANKROLL</strong>
            <span>
              {hideAmounts
                ? '••••'
                : unitPercent === null
                  ? 'No unit configured'
                  : `${unitPercent.toFixed(1)}% of current bankroll`}
            </span>
          </div>
          <div className="bettrack-insight-card">
            <strong>{hideAmounts ? '••••' : `${redDays} OF 14 DAYS IN THE RED`}</strong>
            <span>last 14 days · {hideAmounts ? '••••' : signedUnits(last14ProfitUnits)}</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function MetricHelp({ label, children }: { label: string; children: string }) {
  return (
    <details className="bettrack-metric-help">
      <summary aria-label={label}>i</summary>
      <p>{children}</p>
    </details>
  );
}

function dashboardAmount(
  amount: string,
  unitAmount: string | null,
  mode: 'money' | 'units',
  hidden: boolean,
) {
  if (hidden) return '••••';
  if (mode === 'money') return formatDisplayMoney(amount);
  if (!unitAmount) return '—';
  const unit = moneyCents(unitAmount);
  if (unit <= 0n) return '—';
  const raw = moneyCents(amount);
  const negative = raw < 0n;
  const hundredths = ((negative ? -raw : raw) * 100n + unit / 2n) / unit;
  const value = `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}U`;
  return `${negative && hundredths > 0n ? '−' : ''}${value}`;
}

function moneyCents(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const result = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -result : result;
}

function centsMoney(value: bigint): string {
  const negative = value < 0n;
  const cents = negative ? -value : value;
  return `${negative ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function signedUnits(value: number): string {
  const formatted = `${Math.abs(value).toFixed(1)} U`;
  return value > 0 ? `+${formatted}` : value < 0 ? `−${formatted}` : `0.0 U`;
}

function shiftDate(date: string, offset: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function formatDay(date: string): string {
  return new Intl.DateTimeFormat(displayLocale(), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));
}

function formatDayShort(date: string): string {
  return new Intl.DateTimeFormat(displayLocale(), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
    .format(new Date(`${date}T12:00:00Z`))
    .toUpperCase();
}

export function signTone(value: string): 'neutral' | 'positive' | 'negative' {
  if (value.startsWith('-')) return 'negative';
  return Number(value) === 0 ? 'neutral' : 'positive';
}

export function unitsLabel(value: string): string {
  return `${value.replace(/0+$/, '').replace(/\.$/, '').replace('.', ',')} un`;
}
