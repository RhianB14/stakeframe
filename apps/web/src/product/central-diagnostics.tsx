import { useState } from 'react';
import { format, stamp, type Snapshot } from './central-model.js';
import { Chart } from './central-ui.js';
import { diagnostics, equitySeries } from './central-telemetry.js';
import './central-diagnostics.css';

const seconds = (n: number | null) =>
  n == null ? '—' : (n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' s';
export function Latency({ state, now }: { state: Snapshot | null | undefined; now: number }) {
  const { latency, count, reasons } = diagnostics(state, now);
  const [all, show] = useState(false);
  return (
    <section className="sf-diagnostics">
      <div className="sf-line">
        <h2>Tempo até a entrada</h2>
        <small>Últimas 24 h · Brasília</small>
      </div>
      {latency.some((step) => step.current.count || step.previous.count) ? (
        <>
          <div className="sf-latency">
            {latency.map((step) => (
              <div key={step.label}>
                <small>{step.label}</small>
                <strong>{seconds(step.current.median)}</strong>
                <small>
                  90% em até {seconds(step.current.p90)} · {step.current.count} medições
                </small>
                <small>Mediana anterior · {seconds(step.previous.median)}</small>
              </div>
            ))}
          </div>
          <small>
            Medianas das compras confirmadas em cada janela de 24 h. A fila de liquidez entra no
            tempo de decisão. Cada etapa usa apenas horários registrados em ordem.
          </small>
        </>
      ) : (
        <p>Sem compras com horários suficientes nas últimas 48 h.</p>
      )}
      <h3>Descartes nas últimas 24 h · {count}</h3>
      {reasons.length ? (
        <>
          {reasons.slice(0, all ? undefined : 4).map(([reason, n]) => (
            <div className="sf-reason" key={reason}>
              <span>{reason}</span>
              <meter aria-label={reason} min={0} max={count} value={n} />
              <strong>{n}</strong>
            </div>
          ))}
          {reasons.length > 4 && (
            <button aria-expanded={all} onClick={() => show(!all)}>
              {all ? 'Mostrar menos' : 'Ver todos os motivos'}
            </button>
          )}
          <small>
            Amostra dos últimos 500 descartes registrados. As entradas na fila e as bloqueadas ficam
            de fora.
          </small>
        </>
      ) : (
        <small>Nenhum descarte com horário registrado nesse período.</small>
      )}
    </section>
  );
}

export function DailyEquity({ state }: { state: Snapshot | null | undefined }) {
  const series = equitySeries(state);
  const [limit, more] = useState(7);
  const last = series.at(-1);
  if (!last) return null;
  return (
    <section>
      <div className="sf-line">
        <h2>Histórico do patrimônio</h2>
        <small>Última leitura de cada dia · Brasília</small>
      </div>
      {series.length > 1 ? (
        <>
          <Chart
            series={series.map((s) => s.portfolio)}
            label="Patrimônio em dólares por dia com leitura"
          />
          <div className="sf-line">
            <small>{stamp(series[0]!.checkedAt)}</small>
            <small>{stamp(last.checkedAt)}</small>
          </div>
        </>
      ) : (
        <p>O gráfico aparece a partir do segundo dia com leitura.</p>
      )}
      <small>
        O patrimônio inclui caixa e posições a mercado. Depósitos e saques também alteram a curva.
      </small>
      <details>
        <summary>Consultar saldos diários · {series.length}</summary>
        {series
          .slice(-limit)
          .reverse()
          .map((s) => (
            <div key={s.day} className="sf-line sf-record">
              <span>
                {stamp(s.checkedAt)}
                <small>
                  Disponível {format(s.available)} · Posições {format(s.portfolio - s.available)}
                </small>
              </span>
              <strong>{format(s.portfolio)}</strong>
            </div>
          ))}
        {limit < series.length && (
          <button onClick={() => more(limit + 14)}>Ver dias anteriores</button>
        )}
      </details>
    </section>
  );
}
