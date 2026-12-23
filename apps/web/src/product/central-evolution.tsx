import { useState } from 'react';
import { pct, rangeRows } from './central-model.js';
import {
  horizons,
  tipsterKey,
  tipsterRanking,
  type Horizon,
  type reportWindow,
} from './central-performance.js';
import { Chart, Delta, Sheet, dayName, short, type Context } from './central-ui.js';
import './central-evolution.css';

type Props = {
  ctx: Context;
  period: Horizon;
  setPeriod: (period: Horizon) => void;
  report: ReturnType<typeof reportWindow>;
};
function Periods({ period, setPeriod }: Pick<Props, 'period' | 'setPeriod'>) {
  return (
    <div className="sf-tabs" role="group" aria-label="Período dos resultados">
      {horizons.map(([value, title]) => (
        <button
          type="button"
          key={value}
          aria-pressed={period === value}
          onClick={() => setPeriod(value)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}

export function Evolution({ ctx, period, setPeriod, report }: Props) {
  const [expanded, expand] = useState(false);
  const { coin, today, open } = ctx;
  const { summary, points, first, previous, startBefore, endBefore } = report;
  const change = previous?.used.length && summary.used.length ? summary.net - previous.net : null;
  const body = (
    <>
      <div className="sf-line">
        <Periods period={period} setPeriod={setPeriod} />
        {!expanded && (
          <button type="button" onClick={() => expand(true)}>
            Ampliar ↗
          </button>
        )}
      </div>
      <h2>Resultado realizado</h2>
      <strong className="sf-money">
        <Delta coin={coin} v={summary.used.length ? summary.net : null} />
      </strong>
      <small>Acumulado pela data do jogo até hoje · Brasília</small>
      <Chart
        series={points}
        label={'Resultado realizado de ' + dayName(first) + ' a ' + dayName(today)}
      />
      <div className="sf-line">
        <small>{dayName(first)}</small>
        <small>{dayName(today)}</small>
      </div>
      {previous && startBefore && (
        <div className="sf-line sf-prior">
          <span>
            Período anterior{' '}
            <small>
              {dayName(startBefore)} – {dayName(endBefore)}
            </small>
          </span>
          <span>
            <Delta v={previous.used.length ? previous.net : null} coin={coin} />
            {change !== null && (
              <small>
                Diferença <Delta v={change} coin={coin} />
              </small>
            )}
          </span>
        </div>
      )}
      <div className="sf-tools">
        <button
          type="button"
          onClick={() => {
            expand(false);
            open(
              'Resultados do período',
              (all) => rangeRows(all, first, today).filter((r) => r.net !== null),
              'Resultados parciais e finais pela data do evento.',
            );
          }}
        >
          {summary.used.length} com resultado ›
        </button>
        <small>
          ROI {pct(summary.roi)} · Acerto {pct(summary.hit)}
        </small>
      </div>
    </>
  );
  return (
    <section className="sf-curve">
      {body}
      {expanded && (
        <Sheet title="Resultado realizado" big close={() => expand(false)}>
          {body}
        </Sheet>
      )}
    </section>
  );
}

export function PeriodRanking({ ctx, period, setPeriod, report }: Props) {
  const { today, coin, open } = ctx;
  const { current, first, summary, best, worst } = report;
  const top = tipsterRanking(current).slice(0, 5);
  return (
    <>
      <div className="sf-line sf-ranking-title">
        <div>
          <h3>Top 5 por resultado realizado</h3>
          <small>
            {dayName(first)} – {dayName(today)} · Com tipster identificado
          </small>
        </div>
        <Periods period={period} setPeriod={setPeriod} />
      </div>
      <div className="sf-tiles">
        {(
          [
            ['Melhor dia', best],
            ['Pior dia', worst],
          ] as const
        ).map(([title, d]) => (
          <button
            key={title}
            disabled={!d}
            onClick={() => d && open(dayName(d[0]), (all) => rangeRows(all, d[0], d[0]))}
          >
            <small>
              {title}
              {d ? ' · ' + dayName(d[0]).slice(0, 5) : ''}
            </small>
            <strong>
              <Delta coin={coin} v={d?.[1] ?? null} />
            </strong>
          </button>
        ))}
        <div>
          <small>Retorno sobre o custo</small>
          <strong>{pct(summary.roi)}</strong>
        </div>
        <div>
          <small>Taxa de acerto</small>
          <strong>{pct(summary.hit)}</strong>
        </div>
      </div>
      {top.length ? (
        top.map(({ key, name, count, summary: s }, i) => (
          <button
            type="button"
            className="sf-record sf-line sf-leader"
            key={key}
            onClick={() =>
              open(
                short(name),
                (all) => rangeRows(all, first, today).filter((r) => tipsterKey(r) === key),
                'Entradas do período. A ordenação usa o resultado realizado, inclusive saídas parciais.',
              )
            }
          >
            <span>
              {i + 1}. {short(name)}
              <small>
                {s.used.length} de {count} com resultado
              </small>
            </span>
            <span>
              <Delta coin={coin} v={s.net} />
              <small>ROI {pct(s.roi)}</small>
            </span>
          </button>
        ))
      ) : (
        <p>Nenhum tipster com resultado neste período.</p>
      )}
    </>
  );
}
