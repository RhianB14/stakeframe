import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  TRIAL_PAIR_LIMIT,
  positionEntryTime,
  positionRealized,
  positionState,
  type RealPosition,
  type TrialReport,
} from '@stakeframe/shared';
import { realLedgerQuery } from './central-data.js';
import { format, positions, stamp, walletWindow } from './central-model.js';
import { trialRead, numberBR, signed } from './trial-model.js';
import { comparePeriod, validPairReport, type PairRange } from './trial-pairs.js';
import './trial-compare.css';

const odd = (value: number) =>
  value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });

type Scope = {
  owner: string;
  wallet: string;
  category: string;
  started: string | undefined;
  day: string | undefined;
  month: string | undefined;
};
function calendarRange({ day, month }: Scope): PairRange {
  if (day) return { from: day, to: day };
  if (!month) return { from: '', to: '' };
  const next = new Date(month + '-01T12:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1, 0);
  return { from: month + '-01', to: next.toISOString().slice(0, 10) };
}

function Results({
  report,
  real,
  wallet,
}: {
  report: TrialReport;
  real: RealPosition[];
  wallet: string;
}) {
  const [limit, show] = useState(20);
  const [filter, change] = useState('');
  const s = useMemo(() => comparePeriod(wallet, report.latest, real), [wallet, report, real]);
  const visible = s.rows.filter(
    (r) => !filter || (filter === 'matched' ? !!r.match : r.reason === filter),
  );
  if (!s.rows.length) return <p>Nenhuma entrada de teste neste período e categoria.</p>;
  return (
    <>
      <strong>
        {numberBR(s.matched)} de {numberBR(s.rows.length)} entradas do período com par único
      </strong>
      <small>
        Sem par na carteira · {s.unmatched} · Associações ambíguas · {s.ambiguous} · Dados
        incompletos · {s.missing}
      </small>
      {!!s.fallback && (
        <small>Data da entrada usada em {s.fallback} registro(s) sem horário de evento.</small>
      )}
      {!!s.matched && (
        <div className="sf-pair-kpis">
          <div>
            <small>Diferença média de odd</small>
            <b>{s.meanOdd === null ? '—' : (s.meanOdd > 0 ? '+' : '') + odd(s.meanOdd)}</b>
            <small>Real menos Teste · {s.matched} pares</small>
          </div>
          <div>
            <small>Taxas de entrada · Teste → Real</small>
            <b>{s.fees ? format(s.trialFees) + ' → ' + format(s.realFees) : '—'}</b>
            <small>{s.fees} pares com as duas taxas</small>
          </div>
          <div>
            <small>Realizado · Teste → Real</small>
            <b>{s.settled ? signed(s.trialNet) + ' → ' + signed(s.realNet) : '—'}</b>
            <small>{s.settled} pares encerrados em ambos os modos</small>
          </div>
        </div>
      )}
      <label>
        Mostrar na lista
        <select
          value={filter}
          onChange={(e) => {
            change(e.target.value);
            show(20);
          }}
        >
          <option value="">Todas as entradas ({s.rows.length})</option>
          <option value="matched">Pares únicos ({s.matched})</option>
          <option value="Sem par na carteira">Sem par ({s.unmatched})</option>
          <option value="Associação ambígua">Ambíguas ({s.ambiguous})</option>
          <option value="Dados incompletos">Dados incompletos ({s.missing})</option>
        </select>
      </label>
      <small>
        Teste → Real · Valores em US$ e horários de Brasília. Os valores investidos podem ser
        diferentes.
      </small>
      <div className="sf-pairs">
        {visible.slice(0, limit).map(({ sample, match, reason }, i) => (
          <div key={[sample.token, sample.at, i].join('-')}>
            <span>
              {sample.market} · {sample.side}
              <small>
                {sample.category} ·{' '}
                {sample.start
                  ? 'Evento ' + stamp(Date.parse(sample.start))
                  : 'Entrada ' + stamp(sample.at)}
              </small>
            </span>
            {match ? (
              <>
                <span>
                  Odd {odd(sample.odd)} → {odd(match.odd)}
                  <small>
                    Taxa {format(sample.entryFee)} → {format(match.entryFees)}
                  </small>
                </span>
                <details>
                  <summary>Detalhes da ordem real</summary>
                  <small>
                    Sinal {stamp(sample.signal!)} · Execução {stamp(sample.at)} →{' '}
                    {stamp(positionEntryTime(match))}
                  </small>
                  <small>
                    Valor {format(sample.stake)} → {format(match.stake)}
                  </small>
                  <small>
                    Resultado {format(sample.pnl)} →{' '}
                    {format(positionState(match) === 'settled' ? positionRealized(match) : null)}
                  </small>
                  <small>Ordem {match.orderId}</small>
                </details>
              </>
            ) : (
              <small>{reason}</small>
            )}
          </div>
        ))}
      </div>
      {limit < visible.length && (
        <button type="button" onClick={() => show(limit + 40)}>
          Ver mais pares e entradas · {limit} de {visible.length}
        </button>
      )}
    </>
  );
}

function Period({ owner, wallet, category, started, range }: { range: PairRange } & Scope) {
  // Wait for the chosen scope to settle before reading thousands of entries.
  const [ready, start] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => start(true), 120);
    return () => window.clearTimeout(timer);
  }, []);
  const report = useQuery({
    ...trialRead(
      owner,
      {
        pairing: '1',
        wallet,
        ...(category && { category }),
        ...(range.from && { pairFrom: range.from }),
        ...(range.to && { pairTo: range.to }),
      },
      false,
    ),
    retry: 1,
    enabled: ready,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const valid = report.data && validPairReport(report.data, wallet, category, range, started);
  const ledger = useQuery({
    ...realLedgerQuery,
    enabled: !!valid && !!report.data?.latest.length,
    select: ({ state }) => ({ blocked: walletWindow(state).blocked, rows: positions(state) }),
  });
  const pending =
    report.isFetching || (!!valid && !!report.data?.latest.length && ledger.isPending);
  const refresh = () => {
    void report.refetch();
    if (valid && report.data?.latest.length) void ledger.refetch();
  };
  if (pending || report.isPending)
    return <p role="status">Conferindo entradas de todo o período…</p>;
  if (!report.isError && report.data?.pairing?.limited)
    return (
      <p role="alert">
        Mais de {numberBR(TRIAL_PAIR_LIMIT)} entradas no recorte. Reduza o período ou selecione uma
        categoria. Nenhum cálculo parcial foi exibido.
      </p>
    );
  if (report.isError || !report.data || !valid || (report.data.latest.length && ledger.isError))
    return (
      <p role="alert">
        Não foi possível confirmar o período completo.{' '}
        <button type="button" onClick={refresh}>
          Tentar novamente
        </button>
      </p>
    );
  if (report.data.latest.length && ledger.data?.blocked)
    return <p role="alert">A comparação aguarda a sincronização da nova carteira.</p>;
  return (
    <>
      <div className="sf-pair-scope">
        <small>
          {category || 'Todas as categorias'} · Consulta do teste em{' '}
          {stamp(Date.parse(report.data.pairing!.asOf))}
        </small>
        <button type="button" onClick={refresh} disabled={ledger.isFetching}>
          Atualizar comparação
        </button>
      </div>
      <Results report={report.data} wallet={wallet} real={ledger.data?.rows ?? []} />
    </>
  );
}

export default function TrialCompare(scope: Scope) {
  const [expanded, setExpanded] = useState(false);
  const [range, apply] = useState(() => calendarRange(scope));
  const [draft, change] = useState(range);
  const invalid = !!draft.from && !!draft.to && draft.from > draft.to;
  const edited = draft.from !== range.from || draft.to !== range.to;
  return (
    <details className="e9-audit sf-compare" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>Comparar Teste × Real por período</summary>
      {expanded && (
        <div className="e9-checks">
          <p>
            Somente leitura · Mesmo tipster, seleção e instante exato do sinal na carteira real
            atual. A ausência de um par não indica falha de execução.
          </p>
          <p>
            A categoria e as datas do evento no teste definem o recorte. Inclui todas as páginas,
            abertas e encerradas, independentemente da busca na lista.
          </p>
          <form
            className="sf-pair-scope"
            onSubmit={(e) => {
              e.preventDefault();
              if (!invalid) apply(draft);
            }}
          >
            <label>
              De
              <input
                type="date"
                aria-label="Comparar a partir de"
                value={draft.from}
                onChange={(e) => change({ ...draft, from: e.target.value })}
              />
            </label>
            <label>
              Até
              <input
                type="date"
                aria-label="Comparar até"
                value={draft.to}
                onChange={(e) => change({ ...draft, to: e.target.value })}
              />
            </label>
            <button type="submit" disabled={!edited || invalid}>
              Aplicar período
            </button>
            <button
              type="button"
              onClick={() => {
                const all = { from: '', to: '' };
                change(all);
                apply(all);
              }}
            >
              Todo o período
            </button>
          </form>
          {invalid ? (
            <p role="alert">A data final deve ser igual ou posterior à inicial.</p>
          ) : edited ? (
            <p role="status">Aplique as datas para consultar o período.</p>
          ) : (
            <Period key={JSON.stringify([scope.category, range])} {...scope} range={range} />
          )}
        </div>
      )}
    </details>
  );
}
