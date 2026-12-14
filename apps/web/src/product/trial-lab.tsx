import { useTrialField } from './trial-navigation.js';
import { useQuery } from '@tanstack/react-query';
import type { TrialLab, TrialQuery } from '@stakeframe/shared';
import {
  cash,
  numberBR as n,
  percent,
  signed,
  tone,
  linkTo,
  stamp,
  trialRead,
  downloadTable,
} from './trial-model.js';
import './trial-lab.css';

type Period = NonNullable<TrialQuery['lab']>;
const modes = {
  pool: 'Banca compartilhada',
  unique: 'Uma por seleção',
  confirm: 'Com confirmação',
  control: 'Com fila · controle',
  instant: 'Somente imediatas',
};
const sections = ['Bancas', 'Execução', 'Bitcoin 5 min', 'Saídas', 'Decisões'];
const dec = (v: number | null, d = 2) =>
  v === null
    ? '—'
    : v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const delta = (v: number | null) => (v === null ? '—' : (v > 0 ? '+' : '') + dec(v, 3) + '¢');
const sec = (v: number | null) => (v === null ? '—' : dec(v) + ' s');
const countLabel = (value: number, one: string, many: string) =>
  n(value) + ' ' + (value === 1 ? one : many);
function Movement({ value, count }: { value: number; count: number }) {
  return <b className={tone(value)}>{count ? signed(value) : '—'}</b>;
}
function Bar({ value, total }: { value: number; total: number }) {
  return (
    <span className="lab-bar" aria-hidden>
      <i style={{ width: Math.max(0, Math.min(100, total ? (100 * value) / total : 0)) + '%' }} />
    </span>
  );
}

function Banks({ d, category }: { d: TrialLab; category: string }) {
  const b = d.base;
  return (
    <>
      <section className="lab-card">
        <div className="tr-line">
          <h3>Mesmas entradas, cinco cenários</h3>
          <button
            type="button"
            onClick={() =>
              downloadTable('laboratorio-bancas', [
                [
                  'Cenário',
                  'Categoria',
                  'Desde UTC',
                  'Até UTC',
                  'Banca inicial USD',
                  'Entradas',
                  'Encerradas',
                  'Resultado USD',
                  'Taxas USD',
                  'Caixa USD',
                  'Pico de exposição USD',
                  'Maior exposição por evento USD',
                  'Evento',
                  'Pior queda realizada USD',
                  'Sem saldo',
                  'Sem volume',
                  'Excluídas',
                  'Sem dados',
                ],
                ...d.scenarios.map((r) => [
                  modes[r.name],
                  category || 'Todas',
                  new Date(d.from).toISOString(),
                  new Date(d.until).toISOString(),
                  d.capital,
                  r.entries,
                  r.closed,
                  r.net,
                  r.fees,
                  r.cash,
                  r.peak,
                  r.peakEvent ? r.eventPeak : '',
                  r.peakEvent ?? '',
                  r.drawdown,
                  r.rejectedCash,
                  r.rejectedBook,
                  r.excluded,
                  r.missing,
                ]),
              ])
            }
          >
            ↓ CSV
          </button>
        </div>
        <small>
          Cada linha começa com {cash(d.capital)} para todos os tipsters deste recorte. O filtro
          reinicia a simulação. As bancas originais continuam separadas.
        </small>
        <small className="lab-swipe">Deslize a tabela para ver os demais indicadores →</small>
        <div className="lab-scroll" tabIndex={0} role="region" aria-label="Cenários virtuais">
          <table>
            <thead>
              <tr>
                {[
                  'Cenário',
                  'Entradas',
                  'Fechadas',
                  'Líquido',
                  'ROI',
                  'Caixa',
                  'Pico em risco',
                  'Pior queda',
                  'Sem saldo',
                  'Sem volume',
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.scenarios.map((v) => (
                <tr key={v.name}>
                  <td>
                    <b>{modes[v.name]}</b>
                    <small>
                      {n(v.excluded)} fora da regra · {n(v.missing)} sem dados
                    </small>
                  </td>
                  <td>{n(v.entries)}</td>
                  <td>{n(v.closed)}</td>
                  <td>
                    <Movement value={v.net} count={v.closed} />
                  </td>
                  <td>{percent(v.net, v.cost)}</td>
                  <td>{cash(v.cash)}</td>
                  <td>{cash(v.peak)}</td>
                  <td>{cash(v.drawdown)}</td>
                  <td>{n(v.rejectedCash)}</td>
                  <td>{n(v.rejectedBook)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="lab-base">
          <span>Bancas individuais · referência</span>
          <b>{countLabel(b.entries, 'entrada', 'entradas')}</b>
          <span>{countLabel(b.closed, 'encerrada', 'encerradas')}</span>
          <Movement value={b.net} count={b.closed} />
          <span>ROI {percent(b.net, b.cost)}</span>
        </div>
        {d.scenarios[0]?.peakEvent && (
          <small>
            Maior exposição simultânea a um evento na banca compartilhada ·{' '}
            <b>{cash(d.scenarios[0].eventPeak)}</b> · {d.scenarios[0].peakEvent}. Considera apenas
            eventos identificados.
          </small>
        )}
        <details className="lab-trace">
          <summary>Como interpretar e comparar as bancas</summary>
          <p>
            O cálculo reprocessa entradas aceitas no teste individual em ordem de execução, com
            desempate pela carteira e seleção. Considera o custo com taxa e libera o retorno apenas
            ao encerrar. A pior queda usa o resultado realizado acumulado.
          </p>
          <p>
            Uma por seleção permite uma compra de cada lado de contrato. A confirmação exige outra
            carteira com entrada registrada nos 30 segundos anteriores, sem empates, e usa o preço
            da segunda. Só vale a primeira confirmação executável.
          </p>
          <p>
            Para comparar a fila, use as duas últimas linhas. Ambas exigem registros de coleta. Uma
            exclui quem precisou esperar. O efeito sobre o caixa pode liberar outras entradas.
            Sinais rejeitados no teste original não são executados aqui.
          </p>
          <p>
            O volume disponível limita a reutilização de uma oferta. Sem profundidade registrada,
            admite-se apenas uma entrada por seleção e instante. Resultados de janelas sobrepostas
            não devem ser somados.
          </p>
        </details>
      </section>
      <div className="lab-split">
        <section className="lab-card">
          <h3>Sobreposição de carteiras</h3>
          <div className="lab-line">
            <span>Outro sinal em ±30 s</span>
            <b>{percent(d.neighbors, d.total)}</b>
          </div>
          <Bar value={d.neighbors} total={d.total} />
          <small>
            {countLabel(d.neighbors, 'entrada', 'entradas')}. Inclui empates e sinais posteriores.
            Apenas descritivo.
          </small>
          <div className="lab-line">
            <span>Outra execução anterior em até 30 s</span>
            <b>{percent(d.prior, d.monitored)}</b>
          </div>
          <Bar value={d.prior} total={d.monitored} />
          <small>
            {n(d.prior)} de {countLabel(d.monitored, 'entrada monitorada', 'entradas monitoradas')}.
            Coincidência por si só não comprova coordenação.
          </small>
          <div className="lab-line">
            <span>Em seleções com 50+ carteiras</span>
            <b>{n(d.crowded)}</b>
          </div>
        </section>
        <section className="lab-card">
          <h3>Maior concentração</h3>
          <small>Por lado do contrato · abra a ficha da primeira carteira</small>
          {d.concentration.slice(0, 5).map((r) => (
            <div key={r.token} className="lab-line">
              <a href={linkTo(r.wallet, category)} title={r.market + ' · ' + r.side}>
                {r.market} · {r.side}
              </a>
              <b>{n(r.entries)}</b>
              <Movement count={r.closed} value={r.net} />
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
function Execution({ d }: { d: TrialLab }) {
  return (
    <section className="lab-card">
      <h3>Quanto custou chegar depois?</h3>
      <div className="lab-figures">
        <div>
          <small>Custo extra por cota</small>
          <strong>{delta(d.drag)}</strong>
          <small>Com taxa, ante o sinal</small>
        </div>
        <div>
          <small>Taxas de entrada</small>
          <strong>{cash(d.fee)}</strong>
          <small>{percent(d.fee, d.volume)} do valor apostado</small>
        </div>
        <div>
          <small>90% das entradas em até</small>
          <strong>{sec(d.p90)}</strong>
          <small>Inclui a espera na fila</small>
        </div>
      </div>
      <h3>Ofertas após a entrada virtual</h3>
      <small>
        Primeira leitura disponível até 10 s após cada alvo. A diferença compara o custo por cota,
        com taxa, no mesmo sinal e com as mesmas regras. Valor positivo significa preço maior.
      </small>
      <small className="lab-swipe">Deslize a tabela para ver os demais indicadores →</small>
      <div className="lab-scroll" tabIndex={0} role="region" aria-label="Execução por atraso">
        <table>
          <thead>
            <tr>
              {[
                'Alvo',
                'Vencidos',
                'Observados',
                'Permitidos',
                'Sem oferta válida',
                'Atraso adicional médio',
                'Diferença média',
              ].map((l) => (
                <th key={l}>{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.delays.map((q) => (
              <tr key={q.seconds}>
                <td>+{q.seconds} s</td>
                <td>{n(q.due)}</td>
                <td>{n(q.observed)}</td>
                <td>{n(q.filled)}</td>
                <td>{n(q.observed - q.filled)}</td>
                <td>{q.observed ? sec(q.late) : '—'}</td>
                <td>{delta(q.drift)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        Sem leitura dentro do prazo, o preço permanece desconhecido. As observações não movimentam o
        saldo.
      </small>
    </section>
  );
}
function Bitcoin({ d }: { d: TrialLab }) {
  return (
    <section className="lab-card">
      <div className="tr-line">
        <h3>Relógio do Bitcoin · 5 minutos</h3>
        <b>{countLabel(d.btcRoundCount, 'rodada distinta', 'rodadas distintas')}</b>
      </div>
      <small>
        Fases relativas ao início da rodada identificada pelo contrato.{' '}
        {countLabel(d.btcMatched, 'entrada identificada', 'entradas identificadas')} por
        correspondência exata do token. Uma rodada pode aparecer em mais de uma fase.
      </small>
      <small className="lab-swipe">Deslize a tabela para ver os demais indicadores →</small>
      <div className="lab-scroll" tabIndex={0} role="region" aria-label="Fases da rodada">
        <table>
          <thead>
            <tr>
              {['Fase', 'Rodadas', 'Entradas', 'Encerradas', 'Taxas', 'Líquido', 'ROI'].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.bitcoin.map((row) => (
              <tr key={row.label}>
                <td>
                  {row.label}
                  <Bar value={row.entries} total={Math.max(...d.bitcoin.map((r) => r.entries))} />
                </td>
                <td>{n(row.rounds)}</td>
                <td>{n(row.entries)}</td>
                <td>{n(row.closed)}</td>
                <td>{cash(row.fees)}</td>
                <td>
                  <Movement value={row.net} count={row.closed} />
                </td>
                <td>{percent(row.net, row.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="lab-figures">
        <div>
          <small>Rodadas encerradas</small>
          <strong>{n(d.btcClosed)}</strong>
          <small>Com todas as entradas liquidadas</small>
        </div>
        <div>
          <small>Rodadas positivas</small>
          <strong>{percent(d.btcPositive, d.btcClosed)}</strong>
          <small>
            {n(d.btcPositive)} de {n(d.btcClosed)}
          </small>
        </div>
        <div>
          <small>Líquido por rodada encerrada</small>
          <strong>
            <Movement count={d.btcClosed} value={d.btcClosed ? d.btcNet / d.btcClosed : 0} />
          </strong>
          <small>Média após taxas</small>
        </div>
      </div>
      {d.btcRounds.length > 0 && (
        <details className="lab-trace">
          <summary>Resultado por rodada · até 24 mais recentes</summary>
          {d.btcRounds.map((r) => (
            <div className="lab-line" key={r.start}>
              <span>
                {stamp(r.start)}–{stamp(r.start + 300000).slice(-5)} BRT
              </span>
              <span>
                {n(r.closed)} de {n(r.entries)} encerradas
              </span>
              {r.entries === r.closed ? (
                <Movement count={r.closed} value={r.net} />
              ) : (
                <b>Em aberto</b>
              )}
            </div>
          ))}
        </details>
      )}
      <small>
        Rodadas com horário desconhecido não entram nesta grade. A pré-abertura inclui operações
        antes do início, quando o contrato já estava disponível.
      </small>
    </section>
  );
}
function Exits({ d }: { d: TrialLab }) {
  const e = d.exits;
  return (
    <section className="lab-card">
      <h3>Mesma compra, quatro formas de sair</h3>
      <small>
        {countLabel(e.paired, 'entrada encerrada', 'entradas encerradas')} com todas as alternativas
        disponíveis · {n(e.missing)} em acompanhamento ou com dados incompletos.
      </small>
      {(
        [
          ['Regra atual do teste', e.actual],
          ['Esperar a resolução', e.hold],
          ['Vender quando houver oferta a 99,9¢', e.target],
          ['Seguir a fração vendida pelo tipster', e.follow],
        ] as const
      ).map(([label, value]) => (
        <div className="lab-line" key={label}>
          <span>{label}</span>
          <Movement count={e.paired} value={value} />
        </div>
      ))}
      <small>
        A comparação é líquida de taxas. A venda depende de ofertas e volume observados. A fração
        considera só as compras e vendas vistas desde o sinal. O restante recebe o resultado
        oficial. Sem histórico suficiente, excluímos o par.
      </small>
    </section>
  );
}
function Decisions({ d }: { d: TrialLab }) {
  const s = d.signals;
  return (
    <section className="lab-card">
      <h3>O caminho dos sinais</h3>
      <small>
        Sinais dentro da faixa de odds, por horário de origem. As demais abas recortam por horário
        de entrada. Sinais em fila podem atravessar o limite do período.
      </small>
      <div className="lab-figures">
        {(
          [
            ['Executados', s.entered],
            ['Na fila', s.queued],
            ['Descartados', s.skipped],
            ['Repetidos', s.repeat],
          ] as const
        ).map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{n(v)}</strong>
          </div>
        ))}
      </div>
      <h3>Motivos de descarte</h3>
      {s.reasons.map((r) => (
        <div key={r.reason}>
          <div className="lab-line">
            <span>{r.reason}</span>
            <b>{n(r.count)}</b>
          </div>
          <Bar value={r.count} total={s.skipped} />
        </div>
      ))}
      {!s.reasons.length && <small>Nenhum descarte neste período.</small>}
    </section>
  );
}

export function WalletImpact({
  owner,
  wallet,
  category,
}: {
  owner: string;
  wallet: string;
  category: string;
}) {
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(owner, { lab: 'run', compare: wallet, ...(category ? { category } : {}) }, false),
    staleTime: 60000,
  });
  const d = data?.experiment;
  const base = d?.scenarios.find((x) => x.name === 'pool'),
    other = d?.without;
  return (
    <section className="lab-card" aria-label="Impacto do tipster">
      <div className="tr-line">
        <h3>Impacto na banca compartilhada</h3>
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          Recalcular
        </button>
      </div>
      {error && <p role="alert">Falha ao calcular o impacto. Tente novamente.</p>}
      {isFetching && !d && <small role="status">Recalculando as duas bancas…</small>}
      {d && base && other && (
        <>
          <small>
            Desde o início do teste · {category || 'Todas as categorias'} · {cash(d.capital)} por
            cenário. Retirar o tipster da simulação pode liberar saldo e volume para outras
            entradas.
          </small>
          <div className="lab-figures">
            {(
              [
                ['Com o tipster', base],
                ['Sem o tipster', other],
              ] as const
            ).map(([title, r]) => (
              <div key={title}>
                <small>{title}</small>
                <strong>
                  <Movement value={r.net} count={r.closed} />
                </strong>
                <small>
                  {countLabel(r.entries, 'entrada', 'entradas')} ·{' '}
                  {countLabel(r.closed, 'encerrada', 'encerradas')}
                </small>
                <small>Pior queda {cash(r.drawdown)}</small>
              </div>
            ))}
            <div>
              <small>Diferença realizada</small>
              <strong>
                <Movement count={base.closed + other.closed} value={base.net - other.net} />
              </strong>
              <small>Resultado com o tipster − resultado sem ele</small>
              <small>
                Exposição em aberto · {cash(d.capital + base.net - base.cash)} e{' '}
                {cash(d.capital + other.net - other.cash)}
              </small>
            </div>
          </div>
          <small>
            Comparação virtual. Posições abertas ainda podem alterar a diferença. O cadastro e os
            favoritos permanecem intactos.
          </small>
        </>
      )}
      {!error && !isFetching && !other && (
        <small>Sem comparação disponível para este perfil.</small>
      )}
    </section>
  );
}

export function TrialLaboratory({
  owner,
  active,
  initial,
}: {
  owner: string;
  active: boolean;
  initial: string;
}) {
  const [period, change] = useTrialField<Period>('lab.period', () => {
    const t = new URLSearchParams(location.hash.split('?')[1]).get('lab');
    return t === 'week' || t === 'run' ? t : 'day';
  });
  const [fixed, pin] = useTrialField('lab.fixed', () => {
    const params = new URLSearchParams(location.hash.split('?')[1]);
    const day = params.get('day') ?? '';
    return params.get('lab') === 'day' &&
      /^\d{4}-\d\d-\d\d$/.test(day) &&
      Number.isFinite(Date.parse(day))
      ? day
      : '';
  });
  const [category, choose] = useTrialField('lab.category', initial),
    [selected, set] = useTrialField('lab.selected', 0);
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(
      owner,
      { lab: period, ...(fixed ? { day: fixed } : {}), ...(category ? { category } : {}) },
      active,
    ),
    refetchInterval: active ? 120000 : false,
    staleTime: 60000,
  });
  const d = data?.experiment;
  return (
    <div className="lab-layout">
      <div className="tr-header">
        <div>
          <h2>Laboratório de cópias</h2>
          <small>
            Dinheiro virtual ·{' '}
            {d ? stamp(d.from) + ' a ' + stamp(d.until) + ' BRT' : 'Comparação de cenários'}
          </small>
        </div>
        <div className="tr-control">
          <select
            aria-label="Período do laboratório"
            value={fixed ? 'fixed' : period}
            onChange={(e) => {
              pin('');
              change(e.target.value as Period);
            }}
          >
            {fixed && <option value="fixed">Dia {fixed.split('-').reverse().join('/')}</option>}
            <option value="day">Últimas 24 horas</option>
            <option value="week">Últimos 7 dias</option>
            <option value="run">Desde o início</option>
          </select>
          <select
            aria-label="Categoria do laboratório"
            value={category}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Todas as categorias</option>
            {[...new Set([...(d?.categories ?? []), category])].filter(Boolean).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <button type="button" disabled={isFetching} onClick={() => void refetch()}>
            Atualizar
          </button>
        </div>
      </div>
      {error && (
        <p className="tr-alert" role="alert">
          Falha ao consultar o laboratório. {d ? 'Exibindo a última leitura.' : 'Tente atualizar.'}
        </p>
      )}
      {!d && !error && (
        <p className="tr-blank" role="status">
          {isFetching
            ? 'Reproduzindo entradas em ordem de execução…'
            : 'Ainda não há sessão de teste.'}
        </p>
      )}
      {d && d.from > d.until && <p>Este dia está fora do período da sessão de teste.</p>}
      {d && d.from <= d.until && (
        <>
          <div className="lab-figures">
            <div>
              <small>Entradas virtuais</small>
              <strong>{n(d.total)}</strong>
              <small>{countLabel(d.tokens, 'seleção', 'seleções')}</small>
            </div>
            <div>
              <small>Tipsters com entrada</small>
              <strong>{n(d.wallets)}</strong>
              <small>Carteiras distintas</small>
            </div>
            <div>
              <small>Atraso mediano</small>
              <strong>{sec(d.median)}</strong>
              <small>Do sinal à entrada</small>
            </div>
            <div>
              <small>Cobertura da coleta detalhada</small>
              <strong>{percent(d.monitored, d.total)}</strong>
              <small>{countLabel(d.monitored, 'entrada', 'entradas')} com horários</small>
            </div>
          </div>
          {d.gaps > 0 && (
            <small role="status">
              Coleta parcial · {countLabel(d.gaps, 'janela incompleta', 'janelas incompletas')}{' '}
              desde o início do teste.
            </small>
          )}
          {!d.total && (
            <p>Sem entradas neste recorte. Confira o período, a categoria ou as decisões.</p>
          )}
          <div role="group" aria-label="Análises do laboratório" className="tr-tabs">
            {sections.map((s, i) => (
              <button type="button" key={s} aria-pressed={selected === i} onClick={() => set(i)}>
                {s}
              </button>
            ))}
          </div>
          {selected === 0 ? (
            <Banks d={d} category={category} />
          ) : selected === 1 ? (
            <Execution d={d} />
          ) : selected === 2 ? (
            <Bitcoin d={d} />
          ) : selected === 3 ? (
            <Exits d={d} />
          ) : (
            <Decisions d={d} />
          )}
          <small>
            O período seleciona entradas. O resultado considera as liquidações conhecidas até a
            consulta, sem incluir o CLUTCH. Cenários hipotéticos não alteram o teste original.
          </small>
        </>
      )}
    </div>
  );
}
