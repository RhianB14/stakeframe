import { ResponsiveTable } from './responsive-table.js';
import { financialTimelineSchema, formatBRL, type FinancialTimelineKind } from '@stakeframe/shared';
import { useQuery } from '@tanstack/react-query';
import { AnalyticsErrorCard } from './analytics-error.js';
import { request } from './api.js';

const groupLabels: Record<FinancialTimelineKind, string> = {
  opening: 'Saldo inicial',
  deposit: 'Depósito',
  withdrawal: 'Retirada',
  transfer: 'Transferência interna',
  reconciliation: 'Conciliação',
  bet_stake: 'Aposta',
  settlement: 'Liquidação',
  bet_adjustment: 'Ajuste de aposta',
  reversal: 'Estorno',
  other: 'Outro movimento',
};

const dayLabel = (date: string) => date.split('-').reverse().join('/');

export function FinancialTimelinePanel({ from, to }: { from: string; to: string }) {
  const timeline = useQuery({
    queryKey: ['product', 'financial-timeline', '/api/v1/analytics/financial-timeline', from, to],
    queryFn: () =>
      request(
        '/api/v1/analytics/financial-timeline?from=' +
          encodeURIComponent(from) +
          '&to=' +
          encodeURIComponent(to),
        financialTimelineSchema,
      ),
  });

  return (
    <section className="panel financial-timeline" aria-labelledby="financial-timeline-title">
      <div className="section-heading">
        <div>
          <h2 id="financial-timeline-title">Movimentação financeira</h2>
          <p>Movimentação, não lucro. Datas efetivas dos lançamentos em São Paulo.</p>
        </div>
      </div>
      {timeline.isError ? (
        <AnalyticsErrorCard
          message="Não foi possível carregar as movimentações financeiras."
          onRetry={() => void timeline.refetch()}
          isRetrying={timeline.isFetching}
        />
      ) : !timeline.data ? (
        <p role="status">Carregando movimentações financeiras…</p>
      ) : timeline.data.days.length === 0 ? (
        <p className="muted">Nenhum dia no período selecionado.</p>
      ) : (
        <>
          <p className="muted">
            Período de {dayLabel(timeline.data.from)} a {dayLabel(timeline.data.to)} · Fuso:{' '}
            {timeline.data.timeZone}
          </p>
          <div
            className="table-scroll"
            role="region"
            aria-label="Movimentações financeiras por dia"
            tabIndex={0}
          >
            <ResponsiveTable className="product-table report-table">
              <thead>
                <tr>
                  <th>Data efetiva</th>
                  <th>Variação líquida em dinheiro</th>
                  <th>Saldo inicial</th>
                  <th>Movimentos do dia</th>
                </tr>
              </thead>
              <tbody>
                {timeline.data.days.map((day) => (
                  <tr key={day.date}>
                    <th scope="row">{dayLabel(day.date)}</th>
                    <td className={day.netLiquidCashChange.startsWith('-') ? 'negative' : ''}>
                      {formatBRL(day.netLiquidCashChange)}
                    </td>
                    <td>{formatBRL(day.openingBalanceChange)}</td>
                    <td>
                      {day.groups.length === 0 ? (
                        <span className="muted">Sem lançamentos</span>
                      ) : (
                        <ul className="financial-timeline-groups">
                          {day.groups.map((group) => (
                            <li key={group.kind}>
                              <strong>{groupLabels[group.kind]}</strong> · {group.movementCount}{' '}
                              {group.movementCount === 1 ? 'movimento' : 'movimentos'} · Entradas{' '}
                              {formatBRL(group.cashIn)} · Saídas {formatBRL(group.cashOut)} ·
                              Variação {formatBRL(group.netCashChange)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          </div>
        </>
      )}
    </section>
  );
}
