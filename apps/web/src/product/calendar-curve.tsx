import { useId } from 'react';
import './calendar-curve.css';

type CurveSeries = {
  label: string;
  points: { day: number; value: number }[];
  format: (v: number) => string;
};

function SeriesChart({ label, points, format }: CurveSeries) {
  const shade = useId();
  const last = points.length - 1;
  const total = points[last]!.value;
  const values = points.map((p) => p.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const x = (i: number) => (100 * i) / Math.max(1, last);
  const y = (v: number) => (max === min ? 50 : 8 + (84 * (max - v)) / (max - min));
  const zero = y(0);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' ');
  const intervals = Math.min(5, last);
  const ticks = Array.from({ length: intervals + 1 }, (_, i) =>
    Math.round((last * i) / Math.max(1, intervals)),
  );

  return (
    <figure className="sf-cumulative-series" data-sign={Math.sign(total)}>
      <figcaption className="sf-flex sf-between">
        <span className="sf-muted">{label}</span>
        <strong>{format(total)}</strong>
      </figcaption>
      <div className="sf-cumulative-plot">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${label} por dia. Mínimo de ${format(min)} e máximo de ${format(max)}.`}
        >
          <defs>
            <linearGradient id={shade} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="currentColor" stopOpacity={total < 0 ? 0.03 : 0.25} />
              <stop offset="1" stopColor="currentColor" stopOpacity={total < 0 ? 0.25 : 0.03} />
            </linearGradient>
          </defs>
          <path
            d={`M0 ${zero} H100`}
            stroke="var(--sf-muted)"
            opacity=".55"
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
          <path d={`${line} V${zero} H0 Z`} fill={`url(#${shade})`} />
          <path
            d={line}
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
        </svg>
        <span className="sf-cumulative-zero" aria-hidden="true" style={{ top: `${zero}%` }}>
          0
        </span>
        <span
          className="sf-cumulative-dot"
          aria-hidden="true"
          style={{ left: `${x(last)}%`, top: `${y(total)}%` }}
        />
        {ticks.map((i) => (
          <span key={i} className="sf-cumulative-tick" style={{ left: `${x(i)}%` }}>
            {points[i]!.day || 'Início'}
          </span>
        ))}
      </div>
    </figure>
  );
}

export function CalendarCurve({ series }: { series: CurveSeries[] }) {
  const charts = series.filter((item) => item.points.length);
  if (!charts.length) return null;
  return (
    <section className="sf-cumulative" aria-label="Resultado acumulado">
      <h2 className="sf-title">Resultado acumulado</h2>
      <div className="sf-cumulative-grid">
        {charts.map((item) => (
          <SeriesChart key={item.label} {...item} />
        ))}
      </div>
    </section>
  );
}
