import { ResponsiveTable } from './responsive-table.js';
import { useState, type FormEvent } from 'react';
import { Button } from '../components/ui/button.js';
import { useQuery } from '@tanstack/react-query';
import {
  botPositionHref,
  positionBalance,
  positionCost,
  positionEntryTime,
  positionRealized,
  tradingFees,
  displayedGameTime,
  polymarketPaperStateSchema,
  saoPauloDate,
} from '@stakeframe/shared';
import { request } from './api.js';
import { recommendationSportOf } from './polymarket-sports.js';

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const when = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

const seconds = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const oddDelta = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});

export function executionDelay(row: {
  signalAt?: number | undefined;
  executedAt?: number | undefined;
}) {
  if (row.signalAt === undefined || row.executedAt === undefined || row.executedAt < row.signalAt)
    return undefined;
  return (row.executedAt - row.signalAt) / 1000;
}

export function formatExecutionDelay(value: number | undefined) {
  return value === undefined ? '—' : seconds.format(value) + ' s';
}

const polymarketRealQuery = {
  queryKey: ['product', 'polymarket-real-entries'],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    request('/api/v1/polymarket/paper-state', polymarketPaperStateSchema, { signal }),
  refetchInterval: 8000,
};

export function PolymarketBankrollMovements() {
  const query = useQuery(polymarketRealQuery);
  const bankroll = query.data?.state?.bankroll;
  const automatic = Boolean(
    bankroll?.sync ||
    (bankroll?.initial !== undefined &&
      query.data?.executor &&
      query.data.state?.settings.bankrollImportFrom),
  );
  const [kind, setKind] = useState<'deposit' | 'withdrawal'>('deposit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const usdc = (value: number) =>
    value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) + ' USDC';

  async function save(event: FormEvent<HTMLFormElement>, initial = false) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const raw = String(new FormData(form).get('amount') ?? '').trim();
    const amount = Number(raw);
    if (!raw || !Number.isFinite(amount) || amount < 0 || (!initial && amount === 0)) return;
    const movement = { id: crypto.randomUUID(), kind, amount, at: Date.now() };
    const url = '/api/v1/polymarket/paper-state';
    setError('');
    setSaving(true);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { state, revision, executor } = await request(url, polymarketPaperStateSchema);
        if (!state) throw new Error('Ative ou configure o bot para iniciar o histórico da banca.');
        const current = state.bankroll ?? { movements: [] };
        if (
          current.sync ||
          (current.initial !== undefined &&
            (initial || (executor && state.settings.bankrollImportFrom)))
        ) {
          await query.refetch();
          return;
        }
        const saved = await request(url, polymarketPaperStateSchema, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            revision,
            state: {
              ...state,
              ...(initial && {
                settings: { ...state.settings, bankrollImportFrom: movement.at + 1 },
              }),
              bankroll: initial
                ? { ...current, initial: amount }
                : { ...current, movements: [...current.movements, movement] },
            },
          }),
        });
        if (saved.saved) {
          form.reset();
          await query.refetch();
          return;
        }
      }
      throw new Error('A banca foi atualizada em paralelo. Tente novamente.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Falha ao salvar a movimentação.');
    } finally {
      setSaving(false);
    }
  }

  if (query.isPending) return <p role="status">Carregando movimentações…</p>;
  if (query.isError) return <p role="status">Movimentações indisponíveis. Tentando novamente.</p>;

  return (
    <section className="bankroll-reference-card" aria-labelledby="polymarket-movements">
      <h2 id="polymarket-movements">Movimentações Polymarket</h2>
      {automatic ? (
        <p role="status">
          {bankroll?.sync?.issue === 'wallet-changed'
            ? 'A carteira do executor mudou. A importação de movimentações está pausada.'
            : bankroll?.sync?.issue === 'unavailable'
              ? 'A Polymarket não respondeu. A importação será retomada na próxima consulta.'
              : bankroll?.sync?.checkedAt
                ? `Depósitos e saques sincronizados em ${when.format(bankroll.sync.checkedAt)}.`
                : 'Preparando a sincronização de depósitos e saques.'}
        </p>
      ) : (
        <p>Registre depósitos e saques já feitos na Polymarket.</p>
      )}
      <p>
        <strong>Saldo inicial</strong> ·{' '}
        {bankroll?.initial === undefined ? 'Pendente' : usdc(bankroll.initial)}
      </p>
      {bankroll?.initial === undefined && (
        <form className="paper-config" onSubmit={(event) => void save(event, true)}>
          <label>
            Saldo na primeira conexão, antes da primeira aposta (USDC)
            <input name="amount" type="number" min="0" step="0.000001" required />
          </label>
          <Button type="submit" disabled={saving}>
            Salvar saldo inicial
          </Button>
        </form>
      )}
      {!automatic && (
        <form className="paper-config" onSubmit={(event) => void save(event)}>
          <label>
            Movimentação
            <select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value === 'withdrawal' ? 'withdrawal' : 'deposit')
              }
            >
              <option value="deposit">Depósito</option>
              <option value="withdrawal">Saque</option>
            </select>
          </label>
          <label>
            Valor (USDC)
            <input name="amount" type="number" min="0.000001" step="0.000001" required />
          </label>
          <Button type="submit" disabled={saving}>
            {kind === 'deposit' ? 'Registrar depósito' : 'Registrar saque'}
          </Button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {bankroll?.movements.length ? (
        <div
          className="bets-reference-table-wrap"
          role="region"
          aria-label="Histórico de depósitos e saques"
          tabIndex={0}
        >
          <ResponsiveTable className="product-table">
            <thead>
              <tr>
                <th scope="col">Registro</th>
                <th scope="col">Movimentação</th>
                <th scope="col">Valor</th>
              </tr>
            </thead>
            <tbody>
              {[...bankroll.movements]
                .sort((left, right) => right.at - left.at)
                .map((row) => (
                  <tr key={row.id}>
                    <td>{when.format(row.at)}</td>
                    <td>
                      {row.kind === 'deposit' ? 'Depósito' : 'Saque'}
                      {row.transactionHash ? ' · Polymarket' : ''}
                    </td>
                    <td className={row.kind === 'deposit' ? 'positive' : 'negative'}>
                      {row.kind === 'deposit' ? '+' : '−'}
                      {usdc(row.amount)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </ResponsiveTable>
        </div>
      ) : (
        <p>Nenhuma movimentação registrada.</p>
      )}
    </section>
  );
}

export function usePolymarketBuyingPower() {
  return useQuery({
    ...polymarketRealQuery,
    select: ({ state }) =>
      state?.real ? { ...state.real, bankrollSync: state.bankroll?.sync } : undefined,
  });
}

export function usePolymarketRealEntries(enabled = true) {
  return useQuery({
    ...polymarketRealQuery,
    enabled,
    select: (snapshot) => {
      const real = snapshot.state?.real;
      return (
        real?.entries.map((row) => {
          const annotation = real.annotations?.[row.orderId];
          return {
            ...row,
            timing: displayedGameTime(row.timing, annotation?.startsAt),
            manualTime: Boolean(annotation?.startsAt),
            displayLabel: annotation?.label || row.market,
            displaySport:
              annotation?.sport ||
              row.sport ||
              recommendationSportOf({ eventSlug: '', title: row.market })?.label ||
              '',
            note: annotation?.note || '',
            archived: annotation?.archived ?? false,
          };
        }) ?? []
      );
    },
  });
}

export async function updatePolymarketBetAnnotation(
  orderId: string,
  annotation: Partial<{
    label: string;
    sport: string;
    note: string;
    archived: boolean;
    startsAt: string | null;
  }>,
) {
  const url = '/api/v1/polymarket/paper-state';
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, revision } = await request(url, polymarketPaperStateSchema);
    if (!state?.real?.entries.some((row) => row.orderId === orderId)) {
      throw new Error('Aposta indisponível.');
    }
    const saved = await request(url, polymarketPaperStateSchema, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        revision,
        state: {
          ...state,
          real: {
            ...state.real,
            annotations: {
              ...state.real.annotations,
              [orderId]: {
                label: '',
                sport: '',
                note: '',
                ...state.real.annotations?.[orderId],
                ...annotation,
              },
            },
          },
        },
      }),
    });
    if (saved.saved) return;
  }
  throw new Error('A aposta foi atualizada em paralelo. Tente salvar novamente.');
}

export function PolymarketRealSummary({
  view,
  hideAmounts = false,
  from,
  to,
}: {
  view: 'overview' | 'finance' | 'analytics' | 'calendar';
  hideAmounts?: boolean;
  from?: string;
  to?: string;
}) {
  const { data } = usePolymarketRealEntries();
  if (!data?.length) return null;
  const display = (value: number) => (hideAmounts ? '••••' : money.format(value));
  if (view === 'calendar') {
    const events = data
      .flatMap((row) => [
        {
          key: row.orderId + ':entry',
          orderId: row.orderId,
          at: positionEntryTime(row),
          label: 'Entrada',
          market: row.displayLabel,
          result: undefined,
        },
        ...[
          ...(row.sales ?? []),
          ...(row.targetSale && !row.sales?.some((s) => s.orderId === row.targetSale?.orderId)
            ? [{ ...row.targetSale, target: true }]
            : []),
        ]
          .filter((sale) => sale.orderId !== row.closeOrderId)
          .map((sale) => ({
            key: row.orderId + ':sale:' + sale.orderId,
            orderId: row.orderId,
            at: sale.at,
            label: sale.target ? 'Venda parcial a 99,9¢' : 'Venda parcial',
            market: row.displayLabel,
            result: sale.received,
          })),
        ...(row.manualSales ?? [])
          .filter((sale) => sale.at !== row.settledAt)
          .map((sale) => ({
            key: row.orderId + ':manual:' + sale.transactionHash,
            orderId: row.orderId,
            at: sale.at,
            label: 'Venda manual',
            market: row.displayLabel,
            result: sale.received,
          })),
        ...(row.settledAt !== undefined
          ? [
              {
                key: row.orderId + ':close',
                orderId: row.orderId,
                at: row.settledAt,
                label: row.resolvedLoss
                  ? 'Aposta perdida'
                  : row.redemptionTx
                    ? 'Prêmio resgatado'
                    : row.closeReason === 'auto-sell-999'
                      ? 'Venda automática a 99,9¢'
                      : 'Cashout',
                market: row.displayLabel,
                result: row.pnl,
              },
            ]
          : []),
      ])
      .filter((event) => {
        const date = saoPauloDate(new Date(event.at));
        return (!from || date >= from) && (!to || date <= to);
      })
      .sort((a, b) => b.at - a.at);
    return (
      <section className="panel">
        <h2>Movimentações do bot Polymarket</h2>
        {events.length ? (
          <ul>
            {events.map((event) => (
              <li key={event.key}>
                {when.format(event.at)} · {event.label} ·{' '}
                <a href={botPositionHref(event.orderId)}>{event.market}</a>
                {event.result === undefined ? '' : ' · ' + display(event.result)}
              </li>
            ))}
          </ul>
        ) : (
          <p>Nenhuma movimentação real nesse período.</p>
        )}
      </section>
    );
  }

  const open = data.filter((row) => row.pnl === undefined);
  const closed = data.filter((row) => row.pnl !== undefined);
  const result = data.reduce((sum, row) => sum + (positionRealized(row) ?? 0), 0);
  const fees = tradingFees(data);
  const openStake = open.reduce((sum, row) => sum + positionBalance(row).cost, 0);
  const residual = open.filter((row) => positionBalance(row).residual).length;
  const byTrader = new Map<
    string,
    {
      name: string;
      count: number;
      pnl: number;
      stake: number;
      oddSamples: number;
      delta: number;
      delaySamples: number;
      delay: number;
    }
  >();
  for (const row of data) {
    const key = row.wallet.toLowerCase();
    const summary = byTrader.get(key) ?? {
      name: row.trader,
      count: 0,
      pnl: 0,
      stake: 0,
      oddSamples: 0,
      delta: 0,
      delaySamples: 0,
      delay: 0,
    };
    if (row.pnl !== undefined) summary.count++;
    summary.pnl += positionRealized(row) ?? 0;
    summary.stake += positionCost(row) - positionBalance(row).cost;
    if (row.signalOdd !== undefined) {
      summary.oddSamples++;
      summary.delta += row.odd - row.signalOdd;
    }
    const delay = executionDelay(row);
    if (delay !== undefined) {
      summary.delaySamples++;
      summary.delay += delay;
    }
    byTrader.set(key, summary);
  }

  return (
    <section className="panel">
      <h2>
        {view === 'analytics' ? 'Desempenho real por tipster' : 'Bot Polymarket · Dinheiro real'}
      </h2>
      <dl className="paper-metrics">
        <div>
          <dt>Apostas abertas</dt>
          <dd>{open.length - residual}</dd>
          {residual > 0 && (
            <small>
              {open.length - residual} ativas · {residual} com saldo residual
            </small>
          )}
        </div>
        <div>
          <dt>Apostas encerradas</dt>
          <dd>{closed.length}</dd>
        </div>
        <div>
          <dt>Valor em aberto</dt>
          <dd>{display(openStake)}</dd>
        </div>
        <div>
          <dt>Resultado realizado</dt>
          <dd>{display(result)}</dd>
          <small>Inclui vendas parciais</small>
        </div>
        <div>
          <dt>Taxas pagas</dt>
          <dd>{fees.total === null ? '—' : display(fees.total)}</dd>
          <small>{fees.pending ? fees.pending + ' a conferir' : 'Compras e vendas'}</small>
        </div>
      </dl>
      {view === 'analytics' && byTrader.size > 0 && (
        <div
          className="bets-reference-table-wrap"
          role="region"
          aria-label="Resultados reais por tipster"
          tabIndex={0}
        >
          <ResponsiveTable className="product-table">
            <thead>
              <tr>
                <th scope="col">Tipster</th>
                <th scope="col">Encerradas</th>
                <th scope="col">Custo liquidado</th>
                <th scope="col">Resultado</th>
                <th scope="col" title="Odd executada menos odd do tipster">
                  Diferença média de odd
                </th>
                <th scope="col">Tempo médio até execução</th>
              </tr>
            </thead>
            <tbody>
              {[...byTrader]
                .sort((a, b) => b[1].pnl - a[1].pnl)
                .map(([wallet, row]) => (
                  <tr key={wallet}>
                    <td>{row.name}</td>
                    <td>{row.count}</td>
                    <td>{display(row.stake)}</td>
                    <td>{display(row.pnl)}</td>
                    <td>
                      {row.oddSamples
                        ? oddDelta.format(row.delta / row.oddSamples) + ' (' + row.oddSamples + ')'
                        : '—'}
                    </td>
                    <td>
                      {row.delaySamples
                        ? formatExecutionDelay(row.delay / row.delaySamples) +
                          ' (' +
                          row.delaySamples +
                          ')'
                        : '—'}
                    </td>
                  </tr>
                ))}
            </tbody>
          </ResponsiveTable>
        </div>
      )}
      <a href="#pm-bot-results">Ver resultados do bot</a>
    </section>
  );
}
