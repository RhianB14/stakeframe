import type { TrialValidation } from '@stakeframe/shared';
import { cash, percent, numberBR, signed, stamp, tone, downloadTable } from './trial-model.js';

type Row = TrialValidation['scenarios'][number];
const day = 86_400_000;

function GroupCard({ title, row }: { title: string; row: Row }) {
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
          <div className="lab-split">
            <GroupCard title="Nota atual" row={current} />
            <GroupCard title="Critério anterior" row={previous} />
          </div>
          <div className="lab-base">
            <span>Diferença líquida · atual menos anterior</span>
            <b className={enough ? tone(current.net - previous.net) : undefined}>
              {enough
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
            {d.drift && 'A configuração ou a lista de participantes mudou. '}A diferença considera
            só as encerradas. O cálculo sem o melhor evento desconta o maior lucro por jogo e exige
            que todos os eventos encerrados estejam identificados.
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
    ]),
  ]);
}
