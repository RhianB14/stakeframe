import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TrialQuery } from '@stakeframe/shared';
import { cash, numberBR, stamp, signed, tone, percent, trialRead } from './trial-model.js';
import { Pager } from './trial-ranking.js';
import './clutch-trial.css';

const names = { ai: 'IA do CLUTCH', smart: 'Smart Money', both: 'Concordância' };
const labels = {
  queue: 'Em avaliação',
  open: 'Em aberto',
  closed: 'Encerrada',
  skipped: 'Descartada',
};
type Filter = keyof typeof labels | '';
type Scope = NonNullable<TrialQuery['clutch']>;
export function ClutchTrial({
  owner,
  active,
  capital,
  stake,
}: {
  owner: string;
  active: boolean;
  capital: number;
  stake: number;
}) {
  const [scope, select] = useState<Scope>('all');
  const [stage, filter] = useState<Filter>('');
  const [page, setPage] = useState(1);
  const { data, error, refetch, isFetching } = useQuery(
    trialRead(owner, { clutch: scope, page, ...(stage ? { stage } : {}) }, active),
  );
  const report = data?.clutch;
  const now = Date.now();
  function choose(s: Scope) {
    select(s);
    setPage(1);
  }
  return (
    <section className="tr-data cl-lab" aria-label="Comparação CLUTCH">
      <div className="tr-line">
        <div>
          <h2>Estratégias CLUTCH</h2>
          <small>
            Somente teste · {cash(capital)} por estratégia · {cash(stake)} por entrada mais taxas
          </small>
        </div>
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          Atualizar
        </button>
      </div>
      {error && <p role="alert">A consulta falhou. Confira o horário da última atualização.</p>}
      {!report ? (
        <p role="status">
          {!data
            ? 'Consultando estratégias…'
            : 'Aguardando a conexão do observador do Telegram. A simulação por tipster segue separada.'}
        </p>
      ) : (
        <>
          <div className="cl-source">
            <span>
              {!active
                ? 'Pausado'
                : !report.cycle || now - report.cycle > 90000
                  ? 'Coleta pendente'
                  : 'Coleta às ' + stamp(report.cycle, true)}
            </span>
            <span>
              {now - report.sampled >= 120000
                ? 'Telegram sem atualização · novas entradas suspensas'
                : 'Telegram às ' + stamp(report.sampled, true)}
            </span>
            <span>
              Amostra de {report.wallets} carteiras · Desde {stamp(report.since)} BRT
            </span>
            {report.gaps > 0 && <span role="alert">{report.gaps} ciclos com lacunas</span>}
          </div>
          <div className="cl-cards">
            {(Object.keys(names) as (keyof typeof names)[]).map((id) => {
              const v = report.totals.find((r) => r.strategy === id);
              return (
                v && (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={scope === id}
                    onClick={() => choose(scope === id ? 'all' : id)}
                  >
                    <span>{names[id]}</span>
                    <strong className={tone(v.net)}>{signed(v.net)}</strong>
                    <small>Líquido realizado · ROI {percent(v.net, v.cost)}</small>
                    <span>
                      Caixa <b>{cash(v.cash)}</b>
                    </span>
                    <span>
                      Taxas totais <b>{cash(v.fees)}</b>
                    </span>
                    <span>
                      Abertas / encerradas{' '}
                      <b>
                        {v.open} / {v.closed}
                      </b>
                    </span>
                    <span>
                      Acerto <b>{percent(v.wins, v.closed)}</b>
                    </span>
                    <span>
                      Na fila / descartadas{' '}
                      <b>
                        {v.queued} / {numberBR(v.skipped)}
                      </b>
                    </span>
                  </button>
                )
              );
            })}
          </div>
          <details className="cl-info">
            <summary>Como comparar os resultados</summary>
            <p>
              A IA usa alertas do Telegram. Smart Money acompanha uma amostra fixa das carteiras do
              CLUTCH. Para haver concordância, as duas fontes precisam indicar a mesma seleção em
              até 15 minutos a partir do primeiro sinal. Se a carteira vender antes da entrada, o
              sinal dela perde a validade.
            </p>
            <p>
              As estratégias com IA exigem vantagem positiva ao preço disponível após taxas. Cada
              estratégia simula uma única entrada por seleção e acompanha o encerramento oficial ou
              a venda a 99,9% quando habilitada. O ROI usa o custo das encerradas. As bancas são
              independentes e ficam fora do total por tipster.
            </p>
          </details>
          <div className="tr-line">
            <h3>Decisões · {numberBR(report.matched)}</h3>
            <div className="cl-filter">
              <select
                aria-label="Estratégia CLUTCH"
                value={scope}
                onChange={(e) => choose(e.target.value as Scope)}
              >
                <option value="all">Todas as estratégias</option>
                {Object.entries(names).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                aria-label="Situação CLUTCH"
                value={stage}
                onChange={(e) => {
                  filter(e.target.value as Filter);
                  setPage(1);
                }}
              >
                <option value="">Todas as situações</option>
                {Object.entries(labels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {!report.rows.length && <p role="status">Nenhuma decisão neste filtro.</p>}
          {report.rows.map((p, i) => (
            <details className="cl-row" key={[p.strategy, p.token, p.signal, i].join('-')}>
              <summary>
                <span>
                  <b>
                    {p.market} · {p.side}
                  </b>
                  <small>
                    {names[p.strategy]} · {stamp(p.signal, true)} · {p.category}
                  </small>
                </span>
                <span>
                  {labels[p.stage]}
                  {p.pnl !== undefined && <strong className={tone(p.pnl)}>{signed(p.pnl)}</strong>}
                </span>
              </summary>
              <div>
                {p.reason && <b>{p.reason}</b>}
                {p.aiAt && (
                  <span>
                    IA · {stamp(p.aiAt, true)} · {percent(p.probability ?? 0, 1)} · Confiança{' '}
                    {p.confidence}/5
                  </span>
                )}
                {p.smartAt && (
                  <span>
                    Carteira · {stamp(p.smartAt, true)} · {p.source}
                  </span>
                )}
                <span>Preço do sinal · {(p.price * 100).toLocaleString('pt-BR')}¢</span>
                {p.edge !== undefined && (
                  <span>Vantagem após taxa · {p.edge.toFixed(2).replace('.', ',')} p.p.</span>
                )}
                {p.at && p.odd && (
                  <span>
                    Entrada · {stamp(p.at, true)} · {cash(p.stake ?? 0)} · Odd{' '}
                    {p.odd.toFixed(2).replace('.', ',')} · Taxas {cash(p.fees ?? 0)}
                  </span>
                )}
                {p.settled && <span>Encerramento · {stamp(p.settled, true)}</span>}
                {p.token && <small>Token · {p.token}</small>}
              </div>
            </details>
          ))}
          <Pager page={page} pages={Math.ceil(report.matched / 20)} select={setPage} />
        </>
      )}
    </section>
  );
}
