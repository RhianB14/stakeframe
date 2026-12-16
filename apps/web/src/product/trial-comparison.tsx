import type { TrialValidation } from '@stakeframe/shared';
import {
  cash,
  percent,
  numberBR,
  signed,
  stamp,
  tone,
  downloadTable,
  linkTo,
} from './trial-model.js';
import { shortTipster } from './polymarket-paper-engine.js';

type Row = TrialValidation['scenarios'][number];
const day = 86_400_000;

const fields = {
  cash: 'Caixa',
  committed: 'Comprometido',
  net: 'Líquido',
  cost: 'Custo encerrado',
  fees: 'Taxas',
  counts: 'Contagem',
};
function divergence(s: Row) {
  return !!(s.reconciliation?.divergent || s.reconciliation?.differences.length);
}
function auditStatus(s: Row) {
  if (divergence(s)) return 'Divergência';
  if (!s.reconciliation) return 'Sem auditoria';
  if (s.reconciliation.incomplete || s.missing) return 'Dados parciais';
  return s.entries ? 'Conferido' : 'Sem compras';
}

function GroupAudit({ row, d }: { row: Row; d: TrialValidation }) {
  const check = row.reconciliation;
  if (!check) return null;
  const members = d.forward.filter((r) =>
    row.name === 'previous' ? r.old > 0 : r.rank > 0 && r.rank <= 20,
  );
  const inactive = members.filter((r) => !check.active.includes(r.wallet));
  const flagged = members.filter((r) => check.flagged.includes(r.wallet));
  const links = (list: typeof members) =>
    list.map((r) => (
      <a key={r.wallet} href={linkTo(r.wallet, d.scope)} title={r.name}>
        {shortTipster(r.name)}
      </a>
    ));
  return (
    <div className="tv-reconcile">
      <div className="lab-line">
        <b>Conferência financeira</b>
        <span
          className="tv-verdict"
          data-state={
            divergence(row)
              ? 'error'
              : check.incomplete || row.missing || !row.entries
                ? 'wait'
                : 'ok'
          }
        >
          {auditStatus(row)}
        </span>
      </div>
      {divergence(row) && (
        <p role="alert">
          {check.divergent > 0 && <>{check.divergent} com valores divergentes. </>}
          {check.differences.map((key) => fields[key]).join(' · ')}
        </p>
      )}
      <details>
        <summary>
          Compras conferidas · {numberBR(check.checked)} de {numberBR(row.entries)}
        </summary>
        <dl>
          <dt>Caixa recalculado</dt>
          <dd>{check.expected ? cash(check.expected.cash) : '—'}</dd>
          <dt>Líquido recalculado</dt>
          <dd>{check.expected && row.closed ? signed(check.expected.net) : '—'}</dd>
          <dt>Taxas recalculadas</dt>
          <dd>{check.expected ? cash(check.expected.fees) : '—'}</dd>
          <dt>Custo das encerradas</dt>
          <dd>{check.expected ? cash(check.expected.cost) : '—'}</dd>
          <dt>Reserva recalculada</dt>
          <dd>{check.expected ? cash(check.expected.committed) : '—'}</dd>
          <dt>Extratos incompletos</dt>
          <dd>{check.incomplete}</dd>
          <dt>Recusadas por saldo</dt>
          <dd>{row.rejectedCash}</dd>
          <dt>Recusadas por volume</dt>
          <dd>{row.rejectedBook}</dd>
          <dt>Excluídas por falta de dados</dt>
          <dd>{row.missing}</dd>
        </dl>
        {flagged.length > 0 && <div className="tv-people">Revisar {links(flagged)}</div>}
      </details>
      {!!inactive.length && (
        <details>
          <summary>
            {inactive.length}{' '}
            {inactive.length === 1 ? 'tipster sem compra' : 'tipsters sem compras'}
          </summary>
          <div className="tv-people">{links(inactive.filter((r) => !r.entries))}</div>
          {inactive.some((r) => r.entries) && (
            <>
              <small>Com entradas individuais recusadas nesta estratégia</small>
              <div className="tv-people">{links(inactive.filter((r) => r.entries))}</div>
            </>
          )}
        </details>
      )}
    </div>
  );
}

function GroupCard({ title, row, d }: { title: string; row: Row; d: TrialValidation }) {
  const audit = row.audit;
  const open = row.entries - row.closed;
  return (
    <section className="tv-cohort">
      <div className="lab-line">
        <h4>{title}</h4>
        <small>
          Ativos · {row.membersActive} de {row.members}
        </small>
      </div>
      <strong className={tone(row.net)}>{row.closed ? signed(row.net) : '—'}</strong>
      <small>
        ROI {percent(row.net, row.cost)} · {row.closed}{' '}
        {row.closed === 1 ? 'encerrada' : 'encerradas'} · {open} {open === 1 ? 'aberta' : 'abertas'}
      </small>
      <dl>
        <dt>Caixa</dt>
        <dd>{cash(row.cash)}</dd>
        <dt>Comprometido</dt>
        <dd>{audit ? cash(audit.committed) : '—'}</dd>
        <dt>Taxas pagas</dt>
        <dd>{cash(row.fees)}</dd>
        <dt>Maior queda</dt>
        <dd>{cash(row.drawdown)}</dd>
        <dt>Sem o melhor evento</dt>
        <dd>{audit?.withoutBestEvent == null ? '—' : signed(audit.withoutBestEvent)}</dd>
        <dt>Compras sem livro</dt>
        <dd>{audit ? numberBR(audit.unverifiedEntries) : '—'}</dd>
      </dl>
      <GroupAudit d={d} row={row} />
    </section>
  );
}

export function TrialComparison({
  d,
  extend,
  revised,
  latest,
  verified,
  setVerified,
}: {
  d: TrialValidation;
  extend: boolean;
  revised: boolean;
  latest: () => void;
  verified: boolean;
  setVerified: (v: boolean) => void;
}) {
  const group = d.group;
  const current = d.scenarios.find((s) => s.name === 'top20');
  const previous = d.scenarios.find((s) => s.name === 'previous');
  const pool = d.scenarios.find((s) => s.name === 'pool')?.audit;
  const duration = (extend ? 11 : 7) * day;
  const elapsed = Math.min(duration, Math.max(0, d.now - d.start));
  const enough = !!(current?.closed && previous?.closed);
  const rows = [current, previous].filter((s): s is Row => !!s);
  const mismatch = rows.some(divergence);
  const partial = rows.some(
    (s) =>
      !s.reconciliation ||
      s.reconciliation.incomplete ||
      s.missing ||
      s.audit?.unverifiedEntries ||
      s.members !== 20,
  );
  const late = !!group && group.captured > group.cut + 600000;
  const limited =
    !enough ||
    partial ||
    d.windowGaps !== 0 ||
    d.drift ||
    late ||
    (!!group && group.cut - group.start < 7 * day);
  const overlap = d.forward.filter((r) => r.rank > 0 && r.rank <= 20 && r.old).length;
  return (
    <section className="lab-card tv-duel">
      <div className="lab-line">
        <h3>Top 20 · comparação direta</h3>
        {d.dates[0] && !group && (
          <button type="button" className="ui-button ui-button-secondary" onClick={latest}>
            Usar lista mais recente
          </button>
        )}
      </div>
      {group && current && previous ? (
        <>
          <small>
            Lista fixada em {stamp(group.captured, true)} · {overlap} em comum ·{' '}
            {cash(group.rules.paperCapital)} por estratégia
          </small>
          <div className="tv-progress">
            <span>{extend ? 'Confirmação · 11 dias' : 'Avaliação · 7 dias'}</span>
            <span>
              {elapsed === duration ? (revised ? 'Revisada' : 'Encerrada') : 'Parcial'} · até{' '}
              {stamp(d.start + duration)} BRT
            </span>
            <progress aria-label="Período observado" max={duration} value={elapsed} />
          </div>
          <div className="tv-coverage" role={mismatch ? 'alert' : 'status'}>
            <strong>
              {mismatch
                ? 'Comparação suspensa por divergência'
                : limited
                  ? 'Evidência parcial'
                  : 'Sem pendências detectadas'}
            </strong>
            <span>
              {d.windowGaps == null
                ? 'Lacunas do período indisponíveis'
                : 'Lacunas no período · ' + numberBR(d.windowGaps)}
            </span>
            <span>{late ? 'Lista gravada com atraso' : 'Lista gravada no prazo'}</span>
          </div>
          <div className="lab-split">
            <GroupCard title="Nota atual" row={current} d={d} />
            <GroupCard title="Critério anterior" row={previous} d={d} />
          </div>
          <div className="lab-base">
            <span>Diferença líquida · atual menos anterior</span>
            <b className={enough && !mismatch ? tone(current.net - previous.net) : undefined}>
              {mismatch
                ? 'Revise os valores divergentes'
                : enough
                  ? signed(current.net - previous.net)
                  : 'Aguardando liquidações dos dois grupos'}
            </b>
          </div>
          <small>
            {group.cut - group.start < 7 * day &&
              'A seleção usou menos de sete dias de histórico. '}
            {(current.members !== 20 || previous.members !== 20) &&
              'Há menos de 20 elegíveis em pelo menos um grupo. '}
            {elapsed < duration && 'A janela ainda está aberta. '}
            {d.drift && 'A configuração ou a lista de participantes mudou. '}
            {rows.some((s) => s.audit?.unverifiedEntries) &&
              'Há compras sem confirmação do volume disponível. '}
            {rows.some((s) => !s.reconciliation || s.reconciliation.incomplete) &&
              'Faltam extratos para concluir a conferência. '}
            A diferença considera só as encerradas. O cálculo sem o melhor evento desconta o maior
            lucro por jogo e exige que todos os eventos encerrados estejam identificados.
          </small>
          <small>
            Cada estratégia tem caixa próprio. A conferência usa os créditos e as taxas das compras
            aceitas. Créditos parciais ficam reservados até o encerramento. Os perfis em comum
            participam dos dois cenários.
          </small>
        </>
      ) : (
        <small>
          Escolha uma lista fixa para comparar os dois critérios usando somente sinais posteriores à
          captura. As listas mantêm os perfis sem entradas.
        </small>
      )}
      <label className="tv-depth">
        <input
          type="checkbox"
          checked={verified}
          onChange={(e) => setVerified(e.currentTarget.checked)}
        />
        <span>
          Exigir livro de ofertas registrado
          <small>
            {pool && (
              <>
                {numberBR(pool.withoutBook)} de {numberBR(pool.considered)} compras sem comprovação
                de volume.{' '}
              </>
            )}
            Aplica-se às estratégias de banca compartilhada. As bancas individuais preservam todas
            as entradas.
          </small>
        </span>
      </label>
    </section>
  );
}

export function exportStrategies(
  d: TrialValidation,
  names: Record<string, string>,
  verified: boolean,
  revised: boolean,
  limits: string,
) {
  downloadTable('estrategias-stakeframe', [
    [
      'Início UTC',
      'Fim das entradas UTC',
      'Consulta UTC',
      'Categoria',
      'Liquidações',
      'Exigir livro',
      'Limites',
      'Estratégia',
      'Perfis',
      'Ativos',
      'Compras observadas',
      'Entradas',
      'Encerradas',
      'Em aberto',
      'Custo encerrado USD',
      'Líquido USD',
      'ROI %',
      'Taxas USD',
      'Caixa USD',
      'Comprometido USD',
      'Queda USD',
      'Pico USD',
      'Sem melhor evento USD',
      'Sem livro',
      'Compras sem livro',
      'Por regra',
      'Sem saldo',
      'Sem volume',
      'Sem dados',
      'Custo omitido USD',
      'Omitidas encerradas',
      'Líquido histórico omitido USD',
      'Lacunas da janela',
      'Conferência financeira',
      'Compras conferidas',
      'Compras divergentes',
      'Extratos incompletos',
      'Caixa recalculado USD',
      'Líquido recalculado USD',
      'Taxas recalculadas USD',
      'Divergências nos totais',
      'Tipsters sem compra',
    ],
    ...d.scenarios.map((s) => [
      new Date(d.start).toISOString(),
      new Date(d.cut).toISOString(),
      new Date(d.now).toISOString(),
      d.scope || 'Todas',
      d.group && !revised ? 'Até o corte' : 'Até a consulta',
      verified ? 'Sim' : 'Não',
      limits || 'Sem limites adicionais',
      names[s.name],
      s.members ?? 'Todos',
      s.membersActive,
      s.audit?.considered,
      s.entries,
      s.closed,
      s.entries - s.closed,
      s.cost,
      s.net,
      s.cost ? (100 * s.net) / s.cost : null,
      s.fees,
      s.cash,
      s.audit?.committed,
      s.drawdown,
      s.peak,
      s.audit?.withoutBestEvent,
      s.audit?.withoutBook,
      s.audit?.unverifiedEntries,
      s.blocked,
      s.rejectedCash,
      s.rejectedBook,
      s.missing,
      s.audit?.skippedCost,
      s.audit?.skippedClosed,
      s.audit?.skippedNet,
      d.windowGaps,
      s.reconciliation && auditStatus(s),
      s.reconciliation?.checked,
      s.reconciliation?.divergent,
      s.reconciliation?.incomplete,
      s.reconciliation?.expected?.cash,
      s.reconciliation?.expected?.net,
      s.reconciliation?.expected?.fees,
      s.reconciliation?.differences.map((key) => fields[key]).join(' · '),
      s.reconciliation && s.members != null ? s.members - s.membersActive : null,
    ]),
  ]);
}
