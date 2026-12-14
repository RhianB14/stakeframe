import { useTrialField } from './trial-navigation.js';
import type { TrialReport } from '@stakeframe/shared';
import { cash, signed, stamp, tone, percent, count, numberBR, type Stat } from './trial-model.js';
import { trialChecks, differs } from './trial-checks.js';

type Scope = { report: TrialReport; stats: Stat; category: string };
export function TrialAuditBar({
  report,
  stats,
  category,
  error,
  time,
  active,
}: Scope & { error: boolean; time: number; active: boolean }) {
  const checks = trialChecks(report, stats, category);
  const different = checks.filter(differs).length;
  const available = checks.filter((c) => c.value !== undefined).length;
  const at = report.valuation?.asOf ?? report.seen;
  const age = at ? time - Date.parse(at) : Infinity;
  const old = error || !Number.isFinite(age) || age >= 120000;
  const state = different
    ? 'A conferir'
    : !available || !count(stats)
      ? 'Sem comparação'
      : available < checks.length
        ? 'Conferência parcial'
        : 'Totais conferidos';
  return (
    <details className="e9-audit" data-alert={!!different || old || !available || !count(stats)}>
      <summary>
        <span>
          <i aria-hidden="true" />
          {state}
          {!!different && ' · ' + different}
        </span>
        <small>
          {!at
            ? 'Sem leitura'
            : (old ? 'Leitura antiga ' : 'Atualizado ') + stamp(Date.parse(at), true) + ' BRT'}
          {active && old ? ' · verifique a coleta' : ''}
        </small>
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
          <path d="m4 7 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.7" />
        </svg>
      </summary>
      <div className="e9-checks">
        <small>
          Comparação dos totais por tipster com as demais visões da mesma consulta. O período vai do
          início do teste até a leitura. Filtros da lista e páginas não alteram essa conta.
        </small>
        {available > 0 && (
          <div className="e9-check-table">
            <div>
              <b>Origem</b>
              <b>Visão</b>
              <b>Tipsters</b>
            </div>
            {checks.map((c) => {
              const fmt = (n: number) =>
                c.money
                  ? differs(c)
                    ? n.toLocaleString('pt-BR', {
                        style: 'currency',
                        currency: 'USD',
                        maximumFractionDigits: 6,
                      })
                    : cash(n)
                  : numberBR(n);
              return (
                <div key={c.label} className={differs(c) ? 'down' : ''}>
                  <span>
                    {c.label}
                    {differs(c) ? ' · difere' : ''}
                  </span>
                  <span>{c.value === undefined ? '—' : fmt(c.value)}</span>
                  <span>{fmt(c.expected)}</span>
                </div>
              );
            })}
          </div>
        )}
        <small>
          {category ? 'A banca global é excluída da conferência por categoria. ' : ''}A curva usa a
          liquidação. O calendário usa o dia do evento. A conferência compara os acumulados da
          sessão, sem garantir que todos os sinais foram captados.
        </small>
      </div>
    </details>
  );
}
export type Inspect = (tab: 'all' | 'closed' | 'open' | 'queue') => void;
export function TrialOperations({
  data,
  stats,
  inspect,
}: {
  data: TrialReport;
  stats: Stat;
  inspect: Inspect;
}) {
  return (
    <section className="tr-reconcile e9-ops">
      <div className="tr-line">
        <h3>Fluxo das entradas</h3>
        <a href="#pm-bot-results?lab=health">Ciclos e Telegram →</a>
      </div>
      <div className="e9-stages">
        {(
          [
            ['queue', 'Em avaliação', data.queued],
            ['open', 'Em aberto', stats.open],
            ['closed', 'Encerradas', stats.closed],
          ] as const
        ).map(([tab, label, n]) => (
          <button type="button" key={tab} onClick={() => inspect(tab)}>
            <span>{label}</span>
            <strong>{numberBR(n)}</strong>
            <i aria-hidden="true">→</i>
          </button>
        ))}
      </div>
      <div className="tr-line">
        <a href="#pm-bot-activate">Ativação e decisões →</a>
        <a href="#pm-telegram">Configurar Telegram →</a>
      </div>
    </section>
  );
}

export function Categories({
  data,
  category,
  choose,
}: {
  data: TrialReport;
  category: string;
  choose: (c: string) => void;
}) {
  const [metric, setMetric] = useTrialField<'net' | 'fees' | 'exposure'>('analysis.metric', 'net');
  const rows = (data.categories ?? [])
    .filter((r) => count(r) > 0 && (!category || r.category === category))
    .sort((a, b) => (b[metric] ?? 0) - (a[metric] ?? 0));
  const max = Math.max(0, ...rows.map((r) => Math.abs(r[metric] ?? 0)));
  return (
    <section className="tr-reconcile e9-analysis">
      <div className="tr-line">
        <h3>Desempenho por categoria</h3>
        <select
          aria-label="Comparar categorias por"
          value={metric}
          onChange={(e) => setMetric(e.target.value as typeof metric)}
        >
          <option value="net">Líquido realizado</option>
          <option value="fees">Taxas totais</option>
          <option value="exposure">Custo das abertas</option>
        </select>
      </div>
      <div className="e9-cats">
        {rows.map((r) => {
          const v = r[metric];
          return (
            <button
              type="button"
              key={r.category}
              aria-pressed={!!category}
              onClick={() => choose(category ? '' : r.category)}
            >
              <span>
                <b>{r.category}</b>
                <small>
                  {numberBR(r.closed)} de {numberBR(count(r))} encerradas · Acerto{' '}
                  {percent(r.wins, r.closed)}
                </small>
              </span>
              <span className="e9-bar" aria-hidden="true">
                <i
                  style={{ width: (max ? (100 * Math.abs(v ?? 0)) / max : 0) + '%' }}
                  className={metric === 'net' ? tone(r.net) : ''}
                />
              </span>
              <span>
                <b className={metric === 'net' ? tone(r.net) : ''}>
                  {v == null ? '—' : metric === 'net' ? (r.closed ? signed(v) : '—') : cash(v)}
                </b>
                <small>ROI {percent(r.net, r.cost)}</small>
              </span>
            </button>
          );
        })}
      </div>
      {!rows.length && <div className="tr-blank">Nenhuma entrada nesta categoria.</div>}
      <small>
        {category
          ? 'Clique para voltar a todas as categorias.'
          : 'Selecione uma categoria para ver as entradas.'}{' '}
        O ROI usa o custo das encerradas com taxas. O custo das abertas é o inicial, antes de vendas
        parciais.
      </small>
    </section>
  );
}
