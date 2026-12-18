import type { Inspect } from './trial-insights.js';
import { useId } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TrialReport } from '@stakeframe/shared';
import {
  cash,
  count,
  curveOf,
  numberBR,
  percent,
  signed,
  stamp,
  tone,
  type Stat,
  type Trader,
} from './trial-model.js';
import { odds } from './polymarket-paper-engine.js';

export function ExitEstimate({
  report,
  stats,
  inspect,
}: {
  report: TrialReport;
  stats: Stat;
  inspect: Inspect;
}) {
  const valuation = report.valuation;
  if (!valuation || !stats.open || valuation.priced > stats.open) return null;
  const { priced, openNet, asOf } = valuation;
  const missing = stats.open - priced;
  const subtotal = stats.net + openNet;
  return (
    <section className="tr-valuation" aria-label="Impacto das posições abertas">
      <div className="tr-line">
        <h3>Se as abertas fossem vendidas</h3>
        <button className="e9-link" type="button" onClick={() => inspect('open')}>
          Ver abertas →
        </button>
        <small>Simulação de saída · {stamp(Date.parse(asOf), true)} BRT</small>
      </div>
      <div className="tr-value-grid">
        <div>
          <span>Encerradas após taxas</span>
          <strong className={tone(stats.net)}>{stats.closed ? signed(stats.net) : '—'}</strong>
          <small>{cash(valuation.closedFees)} em taxas nas encerradas</small>
        </div>
        <div>
          <span>Abertas com cotação · {percent(priced, stats.open)}</span>
          <strong className={priced ? tone(openNet) : ''}>{priced ? signed(openNet) : '—'}</strong>
          <small>
            {numberBR(priced)} de {numberBR(stats.open)} com oferta para venda integral
          </small>
        </div>
        <div>
          <span>{missing ? 'Subtotal estimado' : 'Total estimado'}</span>
          <strong className={priced ? tone(subtotal) : ''}>
            {priced ? signed(subtotal) : '—'}
          </strong>
          <small>{priced ? 'Encerradas + abertas cotadas' : 'Aguardando cotações'}</small>
        </div>
      </div>
      <div className="tr-cover-line" aria-hidden="true">
        <i style={{ width: (100 * priced) / stats.open + '%' }} />
      </div>
      <small>
        {missing > 0 && (
          <b>
            {numberBR(missing)}{' '}
            {missing === 1
              ? 'aberta sem cotação ficou de fora. '
              : 'abertas sem cotação ficaram de fora. '}
          </b>
        )}
        Ofertas de até 5 minutos no momento da consulta. A estimativa inclui as taxas e não altera o
        saldo.
      </small>
    </section>
  );
}

function Reentries({
  stats,
  returns,
}: {
  stats: Stat;
  returns: NonNullable<TrialReport['reentries']>;
}) {
  const first = {
    open: stats.open - returns.open,
    closed: stats.closed - returns.closed,
    net: stats.net - returns.net,
    cost: stats.cost - returns.cost,
  };
  return (
    <section className="tr-reconcile tr-reentries" aria-label="Desempenho das reentradas">
      <div className="tr-line">
        <h3>Primeiras entradas e reentradas</h3>
        <small>Já incluídas no total</small>
      </div>
      {[first, returns].map((row, i) => (
        <div className="tr-cycle" key={i}>
          <span>
            <b>{i ? 'Reentradas' : 'Primeiras entradas'}</b>
            <small>
              {numberBR(row.open)} abertas · {numberBR(row.closed)} encerradas
            </small>
          </span>
          <span>
            <small>Líquido</small>
            <b className={tone(row.net)}>{row.closed ? signed(row.net) : '—'}</b>
          </span>
          <span>
            <small>ROI</small>
            <b className={tone(row.net)}>{percent(row.net, row.cost)}</b>
          </span>
        </div>
      ))}
      <small>
        Uma reentrada exige um novo sinal do mesmo tipster na mesma seleção depois da saída
        anterior. O líquido e o ROI consideram só as encerradas, com taxas.
      </small>
    </section>
  );
}

export function TrialSummary({
  report,
  stats,
  profile,
  capital,
  category,
  choose,
  inspect,
  breakdown,
}: {
  breakdown: boolean;
  report: TrialReport;
  inspect: Inspect;
  stats: Stat;
  profile: Trader | undefined;
  capital: number;
  category: string;
  choose: (value: string) => void;
}) {
  const gradient = useId().replaceAll(':', '');
  const { curve, drawdown } = curveOf(report.curve ?? []);
  const categories = report.categories ?? [];
  const n = count(stats);
  const losses = stats.losses ?? stats.closed - stats.wins;
  const neutral = stats.closed - stats.wins - losses;
  const only = !!profile;
  const peak = Math.max(...categories.map((c) => count(c)), 1);
  const start = report.started ? Date.parse(report.started) : 0;
  const domain = curve.length
    ? [
        { at: Math.min(start || curve[0]!.at - 1, curve[0]!.at - 1), value: 0, closed: 0, net: 0 },
        ...curve,
      ]
    : [];
  const span = (report.valuation ? Date.parse(report.valuation.asOf) : Date.now()) - start;
  const period = span <= 21600000 ? '5 min' : span <= 259200000 ? 'hora' : 'dia';
  return (
    <>
      <div className="e9-summary">
        <div className="tr-overview">
          <article className="tr-curve">
            <div className="tr-line">
              <span>Resultado líquido · encerradas</span>
              <span className="tr-pill">{category || 'Todas as categorias'}</span>
            </div>
            <div className="tr-gain">
              <b className={tone(stats.net)}>{stats.closed ? signed(stats.net) : '—'}</b>
              <span className={tone(stats.net)}>ROI {percent(stats.net, stats.cost)}</span>
            </div>
            {curve.length ? (
              <div className="tr-chart">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <AreaChart data={domain} margin={{ left: 2, right: 9, top: 8, bottom: 0 }}>
                    <defs>
                      <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0%" stopColor="#5282ff" stopOpacity={0.38} />
                        <stop offset="100%" stopColor="#5282ff" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} strokeDasharray="3 4" stroke="var(--sf-line)" />
                    <XAxis
                      dataKey="at"
                      type="number"
                      domain={['dataMin', 'dataMax']}
                      scale="time"
                      tickFormatter={(v) =>
                        period === 'dia'
                          ? stamp(v).slice(0, 5)
                          : span > 86400000
                            ? stamp(v)
                            : stamp(v).slice(-5)
                      }
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 12, fill: 'var(--sf-dim)' }}
                      minTickGap={26}
                      height={22}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      width={48}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(n) =>
                        Number(n).toLocaleString('pt-BR', {
                          notation: 'compact',
                          maximumFractionDigits: 1,
                        })
                      }
                      tick={{ fontSize: 12, fill: 'var(--sf-dim)' }}
                    />
                    <ReferenceLine y={0} stroke="var(--sf-dim)" strokeDasharray="3 4" />
                    <Tooltip
                      content={({ active, payload }) => {
                        const p = payload?.[0]?.payload;
                        return active && p ? (
                          <div className="tr-tip">
                            <small>
                              {p.closed ? stamp(p.at) + ' · ' + p.closed + ' encerradas' : 'Início'}
                            </small>
                            <b>{signed(p.value)}</b>
                            <small>Variação {signed(p.net)}</small>
                          </div>
                        ) : null;
                      }}
                    />
                    <Area
                      type="stepAfter"
                      dataKey="value"
                      stroke="#709aff"
                      strokeWidth={2.5}
                      fill={'url(#' + gradient + ')'}
                      isAnimationActive={false}
                      dot={curve.length < 3 ? { r: 3 } : false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="tr-blank">A curva aparece após a primeira liquidação.</div>
            )}
            <div className="tr-line tr-foot">
              <small title="Sem horário confirmado, usamos a data da entrada.">
                Por {period} do evento · BRT
              </small>
              <small title="Maior recuo do resultado acumulado entre os pontos da curva">
                Maior recuo {stats.closed ? cash(drawdown) : '—'}
              </small>
            </div>
          </article>
          {breakdown && (
            <article className="tr-breakdown">
              <div className="tr-line">
                <h3>Categorias</h3>
                <small>Entradas / líquido</small>
              </div>
              <div className="tr-buckets">
                {categories.map((r) => (
                  <button
                    type="button"
                    key={r.category}
                    aria-pressed={r.category === category}
                    onClick={() => choose(r.category === category ? '' : r.category)}
                  >
                    <span>{r.category}</span>
                    <em>{numberBR(count(r))}</em>
                    <b className={tone(r.net)}>{r.closed ? signed(r.net) : '—'}</b>
                    <i>
                      <i style={{ width: (100 * count(r)) / peak + '%' }} />
                    </i>
                  </button>
                ))}
                {!categories.length && (
                  <div className="tr-blank">Nenhuma categoria com atividade.</div>
                )}
              </div>
              <small>Selecione uma linha para filtrar o relatório.</small>
            </article>
          )}
        </div>
        <div className="tr-metrics">
          <article>
            <span>{only ? 'Saldo livre' : 'Tipsters com entradas'}</span>
            <strong>{profile ? cash(profile.cash) : numberBR(report.results.length)}</strong>
            <small>
              {only
                ? 'Carteira inteira · ' + cash(capital) + ' iniciais'
                : 'de ' + numberBR(report.total) + ' monitorados'}
            </small>
          </article>
          <article>
            <button type="button" className="e9-link" onClick={() => inspect('all')}>
              Entradas simuladas ↘
            </button>
            <strong>{numberBR(n)}</strong>
            <small>
              {numberBR(stats.open)} abertas · {numberBR(stats.closed)} encerradas
            </small>
          </article>
          <article>
            <button type="button" className="e9-link" onClick={() => inspect('closed')}>
              Acerto ↘
            </button>
            <strong>{percent(stats.wins, stats.closed)}</strong>
            <small>
              {stats.wins} positivas · {losses} negativas
              {neutral > 0 ? ' · ' + neutral + ' neutras' : ''}
            </small>
          </article>
          <article>
            <button type="button" className="e9-link" onClick={() => inspect('all')}>
              Taxas simuladas ↘
            </button>
            <strong>{cash(stats.fees)}</strong>
            <small>Compras e vendas · já incluídas</small>
          </article>
        </div>
        <ExitEstimate report={report} stats={stats} inspect={inspect} />
        <div className="tr-rail">
          <span>
            Volume em entradas<b>{cash(stats.invested ?? 0)}</b>
          </span>
          <span title="Soma da stake e da taxa de entrada das posições ainda abertas, antes de saídas parciais.">
            <button type="button" className="e9-link" onClick={() => inspect('open')}>
              Custo inicial das abertas ↘
            </button>
            <b>{cash(stats.exposure ?? 0)}</b>
          </span>
          <span>
            Odd média<b>{n && stats.oddsSum ? odds.format(stats.oddsSum / n) : '—'}</b>
          </span>
          <span>
            Bitcoin · 5 min<b>{numberBR(stats.btc)}</b>
          </span>
          <span>
            <button type="button" className="e9-link" onClick={() => inspect('queue')}>
              Em avaliação ↘
            </button>
            <b>{numberBR(report.queued)}</b>
          </span>
        </div>
      </div>
      {report.reentries && count(report.reentries) > 0 && (
        <Reentries stats={stats} returns={report.reentries} />
      )}
      {only && (
        <section className="tr-reconcile">
          <div className="tr-line">
            <h3>Conferência do resultado</h3>
            <small>{stats.closed} encerradas</small>
          </div>
          <div className="tr-formula">
            <span>
              Retorno após taxas de saída<b>{cash(stats.net + stats.cost)}</b>
            </span>
            <i>−</i>
            <span>
              Entradas com taxas<b>{cash(stats.cost)}</b>
            </span>
            <i>=</i>
            <span>
              Resultado líquido<b className={tone(stats.net)}>{signed(stats.net)}</b>
            </span>
          </div>
          <small>
            O ROI usa o custo das encerradas. O saldo livre inclui todas as categorias e as saídas
            parciais. Os totais usam a precisão original antes do arredondamento.
          </small>
        </section>
      )}
    </>
  );
}
