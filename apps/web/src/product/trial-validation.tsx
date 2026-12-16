import { TRIAL_COMPARISON_CUT } from '@stakeframe/shared';
import { StudyPlan } from './trial-selection.js';
import { ResponsiveTable } from './responsive-table.js';
import { useState } from 'react';
import { useTrialField } from './trial-navigation.js';
import { useQuery } from '@tanstack/react-query';
import {
  validationLimits,
  validationLimitSchema,
  type TrialValidation as Data,
  type ValidationRank,
} from '@stakeframe/shared';
import {
  cash,
  downloadTable,
  percent,
  signed,
  numberBR as n,
  stamp,
  tone,
  trialRead,
  linkTo,
} from './trial-model.js';
import { shortTipster } from './polymarket-paper-engine.js';
import { TrialComparison, exportStrategies } from './trial-comparison.js';
import './trial-lab.css';
import './trial-validation.css';

const labels = ['Risco', 'Custos', 'Classificação', 'Estratégias', 'Saúde'];
const points = [
  'ROI',
  'Lucro',
  'Dias positivos',
  'Amostra',
  'Queda',
  'Custo de cópia',
  'Diversificação',
];
const names: Record<string, string> = {
  pool: 'Todos',
  selection: 'Uma por seleção',
  event: 'Uma por evento',
  limits: 'Com limites',
  near: 'Início em até 24 h',
  btc: 'Bitcoin · 5 min',
  previous: 'Top 20 anterior',
  topLimits: 'Top 20 com limites',
  specialists: 'Especialistas',
  top10: 'Top 10',
  top20: 'Top 20',
  top50: 'Top 50',
  confirm: 'Duas carteiras em 30 s',
};
const capsNames = [
  'Evento',
  'Seleção',
  'Tipster',
  'Categoria',
  'Exposição total',
  'Perda diária',
  'Perda semanal',
  'Liga',
  'Posições simultâneas',
];
const num = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const gap = (s: number) => (s < 60 ? Math.floor(s) + ' s' : Math.floor(s / 60) + ' min');
const count = (v: number, s: string, plural = s + 's') => n(v) + ' ' + (v === 1 ? s : plural);
const label = (r: ValidationRank) =>
  r.missing || r.mismatch
    ? 'Dados incompletos'
    : r.closed < 20
      ? 'Amostra insuficiente'
      : r.net <= 0
        ? 'Sem lucro'
        : r.score === null
          ? 'Dados incompletos'
          : r.unlinked
            ? 'Vínculo parcial'
            : r.days < 7 || r.closed < 100
              ? 'Preliminar'
              : r.score >= 90
                ? 'Elite'
                : r.score >= 80
                  ? 'Excelente'
                  : r.score >= 70
                    ? 'Bom'
                    : r.score >= 50
                      ? 'Em observação'
                      : 'Insuficiente';
function Amount({ v }: { v: number }) {
  return <b className={tone(v)}>{signed(v)}</b>;
}
function riskAfterPairs(r: Data['risk']) {
  return r.incomplete ? '—' : cash(Math.max(0, r.atRisk - r.offset));
}
function Exposure({ d }: { d: Data }) {
  const r = d.risk;
  return (
    <section className="lab-card">
      <div className="lab-line">
        <h3>Risco das posições abertas</h3>
        <small>
          {n(r.identified)} de {n(d.totals.open)} com mercado binário identificado
        </small>
      </div>
      <div className="tv-exposure">
        <div>
          <small>Valor em risco</small>
          <strong>{r.incomplete ? '—' : cash(r.atRisk)}</strong>
          <small>Após créditos e taxas</small>
        </div>
        <div>
          <small>Compensação estimada</small>
          <strong>{cash(r.offset)}</strong>
          <small>{count(r.pairs, 'par confirmado', 'pares confirmados')}</small>
        </div>
        <div>
          <small>Perda potencial</small>
          <strong>{riskAfterPairs(r)}</strong>
          <small>Se o restante perder</small>
        </div>
        <div>
          <small>Na fila de liquidez</small>
          <strong>{d.queueStake == null ? '—' : cash(d.queueStake)}</strong>
          <small>{count(d.scopeQueued, 'sinal', 'sinais')} · sem reserva</small>
        </div>
      </div>
      {!!r.incomplete && (
        <p className="tr-alert" role="status">
          {count(r.incomplete, 'posição aberta', 'posições abertas')} com valores incompletos. A
          perda total fica indisponível.
        </p>
      )}
      <details className="tv-note">
        <summary>Como calculamos o risco</summary>
        <p>
          De cada posição aberta, descontamos os créditos recebidos do valor apostado mais as taxas.
          Créditos excedentes ficam separados.
        </p>
        <p>
          Consideramos apenas cotas restantes dos dois lados de um mesmo mercado binário na mesma
          carteira. Cada par compensa até US$ 1 no cenário de liquidação. Sem confirmação dos dois
          tokens, mantemos o risco integral. O cálculo não envia ordens.
        </p>
        <p>
          A fila mostra os sinais do recorte pela stake atual, sem taxas. Nenhum saldo foi reservado
          para esses sinais.
        </p>
      </details>
    </section>
  );
}
function Risk({ d }: { d: Data }) {
  const [sort, change] = useTrialField<'entries' | 'exposure' | 'net'>('risk.sort', 'exposure');
  const rows = [...d.events]
    .sort((a, b) => (sort === 'net' ? a.net - b.net : b[sort] - a[sort]))
    .slice(0, 12);
  return (
    <>
      <Exposure d={d} />
      <section className="lab-card">
        <div className="lab-line">
          <h3>Concentração por evento</h3>
          <select
            aria-label="Ordenar eventos"
            value={sort}
            onChange={(e) => change(e.target.value as typeof sort)}
          >
            <option value="exposure">Maior exposição</option>
            <option value="entries">Mais entradas</option>
            <option value="net">Maiores perdas</option>
          </select>
        </div>
        <small>
          {count(d.eventCount, 'evento vinculado', 'eventos vinculados')} ·{' '}
          {count(d.totals.unlinked, 'entrada')} sem vínculo.{' '}
          {count(d.totals.inferred, 'vínculo recuperado', 'vínculos recuperados')} pelo token até o
          corte. Até 12 eventos por ordem. Custo aberto inclui taxa de entrada e soma as bancas
          individuais.
        </small>
        {rows.map((r) => (
          <details key={r.key} className="tv-event">
            <summary>
              <span>
                <b>{r.label}</b>
                <small>
                  {count(r.wallets, 'carteira')} · {count(r.sides, 'seleção', 'seleções')} ·{' '}
                  {count(r.entries, 'entrada')}
                </small>
              </span>
              <span>
                <b>{cash(r.exposure)}</b>
                <small>{percent(r.exposure, d.totals.exposure)} do custo aberto</small>
              </span>
              <span>
                <Amount v={r.net} />
                <small>Realizado</small>
              </span>
            </summary>
            <div className="lab-line tv-event-risk">
              <span>
                Créditos parciais <b>{cash(r.partial)}</b>
              </span>
              <span>
                Compensação <b>{cash(r.risk.offset)}</b>
              </span>
              <span>
                Perda potencial <b>{riskAfterPairs(r.risk)}</b>
              </span>
            </div>
            <small>
              {r.key} · {count(r.open, 'aberta')} · {count(r.closed, 'encerrada')} · Taxas{' '}
              {cash(r.buyFees + r.sellFees + r.openFees)} · Até 12 seleções mais copiadas
            </small>
            {r.top.map((s, i) => (
              <div className="lab-line" key={i}>
                <span>
                  {s.market} · <b>{s.side}</b>
                  <small>
                    {count(s.entries, 'entrada')} · {count(s.open, 'aberta')} · {cash(s.atRisk)} em
                    risco antes de compensações
                  </small>
                </span>
                <Amount v={s.net} />
              </div>
            ))}
          </details>
        ))}
        {!rows.length && <p>Nenhum evento identificado no período.</p>}
        <small>
          Mapas e lados com o mesmo evento aparecem juntos. A compensação fica restrita aos pares
          confirmados.
        </small>
      </section>
    </>
  );
}
function exportCosts(d: Data) {
  const at = new Date(d.now).toISOString();
  const start = new Date(d.start).toISOString();
  const cut = new Date(d.cut).toISOString();
  downloadTable('stakeframe-custos-' + d.now, [
    [
      'Consulta UTC',
      'Início UTC',
      'Corte UTC',
      'Categoria',
      'Tipster',
      'Carteira',
      'Encerradas',
      'Abertas',
      'Stake encerrada USD',
      'Retorno bruto USD',
      'Bruto USD',
      'Taxas de entrada USD',
      'Taxas de saída USD',
      'Líquido USD',
      'Custo aberto USD',
      'Taxas das abertas USD',
      'Créditos parciais USD',
      'Sem taxa',
      'Taxa estimada',
      'Taxa sem referência',
      'Incompletas',
      'Divergências',
    ],
    ...d.portfolio.map((r) => [
      at,
      start,
      cut,
      d.scope || 'Todas',
      r.name,
      r.wallet,
      r.closed,
      r.open,
      r.cost - r.buyFees,
      r.cost - r.buyFees + r.gross,
      r.gross,
      r.buyFees,
      r.sellFees,
      r.net,
      r.exposure,
      r.openFees,
      r.partial,
      r.feeFree,
      r.feeEstimated,
      r.entries - r.feeFree - r.feeEstimated,
      r.missing,
      r.mismatch,
    ]),
  ]);
}
function Costs({ d }: { d: Data }) {
  const t = d.totals;
  const losses = d.portfolio
    .filter((r) => !r.missing && r.gross > 0 && r.net < 0)
    .sort((a, b) => a.net - b.net);
  return (
    <div className="lab-split">
      <section className="lab-card">
        <div className="lab-line">
          <h3>Do bruto ao líquido</h3>
          <button
            type="button"
            className="ui-button ui-button-secondary"
            onClick={() => exportCosts(d)}
            disabled={!d.portfolio.length}
          >
            Exportar custos em CSV
          </button>
        </div>
        <div className="lab-line">
          <span>Apostado sem taxas</span>
          <b>{cash(t.cost - t.buyFees)}</b>
        </div>
        <div className="lab-line">
          <span>Retorno antes das taxas</span>
          <b>{cash(t.cost - t.buyFees + t.gross)}</b>
        </div>
        <div className="lab-line">
          <span>Bruto das encerradas</span>
          <Amount v={t.gross} />
        </div>
        <div className="lab-line">
          <span>Taxas de entrada</span>
          <b>{cash(t.buyFees)}</b>
        </div>
        <div className="lab-line">
          <span>Taxas de saída</span>
          <b>{cash(t.sellFees)}</b>
        </div>
        <div className="lab-base">
          <b>Realizado</b>
          <Amount v={t.net} />
        </div>
        <small>
          Retorno bruto menos stake e taxas das encerradas. ROI sobre {cash(t.cost)} de custo.{' '}
          {n(t.mismatch)} divergências e {n(t.missing)} registros incompletos.
        </small>
        <h3>Posições abertas</h3>
        <div className="lab-line">
          <span>Créditos parciais recebidos</span>
          <b>{cash(t.partial)}</b>
        </div>
        <div className="lab-line">
          <span>Taxas já incorridas</span>
          <b>{cash(t.openFees)}</b>
        </div>
        <div className="lab-line">
          <span>
            Saída estimada · {t.priced}/{t.open} cotadas
          </span>
          {t.priced ? <Amount v={t.marked} /> : <b>—</b>}
        </div>
        <small>
          As abertas sem oferta integral recente ficam fora da estimativa. O líquido realizado já
          inclui as taxas das encerradas.
        </small>
      </section>
      <section className="lab-card">
        <h3>Origem das taxas</h3>
        <small>{count(t.entries, 'entrada')} · abertas e encerradas</small>
        <div className="lab-line">
          <span>Estimadas pela tabela do mercado</span>
          <b>{n(t.feeEstimated)}</b>
        </div>
        <div className="lab-line">
          <span>Mercado sem taxa</span>
          <b>{n(t.feeFree)}</b>
        </div>
        <div className="lab-line">
          <span>Sem referência confirmada</span>
          <b>{n(t.entries - t.feeFree - t.feeEstimated)}</b>
        </div>
        <small>
          O teste usa as taxas registradas na simulação. Se faltar a tabela de origem, preservamos o
          valor registrado. Entradas sem valores suficientes ficam fora das somas financeiras.
        </small>
        <h3>Lucro consumido por taxas</h3>
        <small>
          {n(d.lossByFees)} carteiras passaram de lucro bruto para prejuízo. Até 12 maiores perdas.
        </small>
        {losses.slice(0, 12).map((r) => (
          <div className="lab-line" key={r.wallet}>
            <a href={linkTo(r.wallet, d.scope)}>{shortTipster(r.name)}</a>
            <span>
              <Amount v={r.gross} /> → <Amount v={r.net} />
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}
function Scores({ d }: { d: Data }) {
  const [filter, search] = useTrialField('scores.search', '');
  const [max, more] = useTrialField('scores.max', 20);
  const [order, sort] = useTrialField('scores.order', 'score');
  const rows = d.portfolio.filter((r) =>
    (r.name + ' ' + r.wallet).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  if (order === 'net') rows.sort((a, b) => b.net - a.net);
  if (order === 'volume') rows.sort((a, b) => b.closed - a.closed);
  if (order === 'risk') rows.sort((a, b) => b.drawdownRate - a.drawdownRate);
  if (order === 'legacy') rows.sort((a, b) => (b.legacy ?? -1) - (a.legacy ?? -1));
  return (
    <section className="lab-card">
      <div className="lab-line">
        <h3>{count(d.eligible, 'perfil', 'perfis')} com nota</h3>
        <select
          aria-label="Ordenar perfis"
          value={order}
          onChange={(e) => {
            sort(e.target.value);
            more(20);
          }}
        >
          <option value="score">Nota atual</option>
          <option value="legacy">Nota anterior</option>
          <option value="net">Maior lucro</option>
          <option value="volume">Mais encerradas</option>
          <option value="risk">Maior queda</option>
        </select>
        <input
          type="search"
          aria-label="Buscar perfil na validação"
          placeholder="Nome ou carteira"
          value={filter}
          onChange={(e) => {
            search(e.target.value);
            more(20);
          }}
        />
      </div>
      <small>
        Classificação relativa do recorte, atualizada a cada leitura. Requer lucro positivo, 20
        encerradas, vínculos de evento, preço e um dia completo. Preliminar até 100 encerradas e
        sete dias completos. Entradas sem vínculo contam no maior evento para calcular o risco. A
        nota não é uma probabilidade de ganho.
      </small>
      <small>
        Versão 1 · ROI 20% · lucro 20% · dias positivos 15% · amostra 10% · queda 15% · custo de
        cópia 10% · diversificação 10%. O critério anterior usa 40% de lucro, 35% de ROI e 25% de
        volume.
      </small>
      {rows.slice(0, max).map((r) => (
        <details key={r.wallet} className="tv-event">
          <summary>
            <span>
              <b>{shortTipster(r.name)}</b>
              <small>
                {count(r.closed, 'encerrada')} · {count(r.open, 'aberta')} ·{' '}
                {count(r.events, 'evento')}
              </small>
            </span>
            <span>
              <b>{r.score === null ? '—' : num(r.score)}</b>
              <small>{label(r)}</small>
            </span>
            <span>
              <Amount v={r.net} />
              <small>ROI {percent(r.net, r.cost)}</small>
            </span>
          </summary>
          <div className="lab-base">
            <a href={linkTo(r.wallet, d.scope)}>Auditar carteira →</a>
            <span>Nota anterior {r.legacy === null ? '—' : num(r.legacy)}</span>
          </div>
          {r.points.map((pt, i) => (
            <div className="tv-points" key={i}>
              <span>{points[i]}</span>
              <meter
                aria-label={points[i]}
                value={pt}
                min={0}
                max={[20, 20, 15, 10, 15, 10, 10][i]}
              />
              <b>{num(pt)} pts</b>
            </div>
          ))}
          <small>
            {r.goodDays}/{r.days} dias completos positivos · queda {cash(r.drawdown)} (
            {num(r.drawdownRate * 100)}%) · taxas das encerradas {cash(r.buyFees + r.sellFees)} ·
            custo extra {r.drag === null ? '—' : num(r.drag) + '¢ por cota'} · {r.unlinked} sem
            evento
          </small>
          <div className="lab-line">
            <span>Sem a melhor aposta positiva</span>
            <Amount v={r.withoutBest} />
          </div>
          <div className="lab-line">
            <span>Sem o melhor evento positivo</span>
            {r.unlinked ? <b>Vínculo parcial</b> : <Amount v={r.withoutEvent} />}
          </div>
          <small>
            {cash(r.exposure)} em aberto · {r.priced}/{r.open} cotadas ·{' '}
            {r.priced ? signed(r.marked) : '—'} estimado
          </small>
        </details>
      ))}
      {rows.length > max && (
        <button type="button" onClick={() => more(max + 20)}>
          Mostrar mais 20
        </button>
      )}
      {!rows.length && <p>Nenhum perfil neste recorte.</p>}
    </section>
  );
}
function Strategies({
  d,
  limits,
  apply,
  verified,
  revised,
}: {
  d: Data;
  limits: string;
  apply: (s: string) => void;
  verified: boolean;
  revised: boolean;
}) {
  const [forward, order] = useTrialField('strategy.order', 'rank');
  const [list, chooseList] = useTrialField('strategy.list', 'both');
  const members = d.forward.filter((r) => {
    const current = r.rank > 0 && r.rank <= 20;
    if (list === 'both') return current || r.old > 0;
    if (list === 'old') return r.old > 0;
    if (list === 'overlap') return current && r.old > 0;
    if (list === 'inactive') return (current || r.old > 0) && !r.entries;
    return r.rank > 0 && r.rank <= Number(list);
  });
  const [inputs, edit] = useState(limits ? limits.split(',') : validationLimits.map(() => '0'));
  const v = inputs.map((i) => i.trim().replace(',', '.')).join(',');
  const valid = validationLimitSchema.safeParse(v).success;
  const group = d.group;
  return (
    <>
      <section className="lab-card">
        <h3>Limites da simulação</h3>
        <small>
          Valores em US$, exceto a quantidade de posições. Zero desativa o limite. A liga é inferida
          pelo código do evento e entradas sem liga ficam fora quando esse limite está ativo.
          Confira o resultado de “Com limites” contra “Todos”. Uma alteração aqui não afeta o
          executor. A perda é líquida por dia e por semana iniciada na segunda-feira em Brasília.
        </small>
        <form
          className="tv-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) apply(v);
          }}
        >
          {capsNames.map((l, i) => (
            <label key={l}>
              {l}
              <input
                inputMode="decimal"
                value={inputs[i]}
                onChange={(e) => edit(inputs.map((x, j) => (j === i ? e.target.value : x)))}
              />
            </label>
          ))}
          <button type="submit" disabled={!valid}>
            Simular limites
          </button>
        </form>
        {!valid && (
          <small role="alert">
            Use valores de zero a 9.999.999,99 com até duas casas decimais e quantidades inteiras.
          </small>
        )}
        {valid && v !== (limits || validationLimits.map(() => 0).join(',')) && (
          <small>Alterações ainda não aplicadas.</small>
        )}
      </section>
      <section className="lab-card">
        <div className="lab-line">
          <h3>Uma banca compartilhada por estratégia</h3>
          <button
            type="button"
            className="ui-button ui-button-secondary"
            onClick={() => exportStrategies(d, names, verified, revised, limits)}
          >
            Exportar estratégias em CSV
          </button>
        </div>
        <small>
          Reprodução das compras aceitas, na ordem de execução. Resultado sobre encerradas. O caixa
          só recebe o retorno no encerramento. Faltas de dados e de liquidez não viram compras.
        </small>
        <div className="lab-scroll">
          <ResponsiveTable>
            <thead>
              <tr>
                {[
                  'Estratégia',
                  'Ativos / grupo',
                  'Entradas',
                  'Abertas',
                  'Líquido',
                  'ROI',
                  'Taxas',
                  'Pior queda',
                  'Caixa',
                  'Pico em jogo',
                  'Por regra',
                  'Sem caixa',
                  'Sem volume',
                  'Sem dados',
                  'Compras sem livro',
                  'Comprometido',
                  'Custo omitido',
                  'Líquido omitido',
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.scenarios.map((s) => (
                <tr key={s.name}>
                  <td>{names[s.name]}</td>
                  <td>
                    {s.membersActive} / {s.members ?? 'Todos'}
                  </td>
                  <td>{n(s.entries)}</td>
                  <td>{n(s.entries - s.closed)}</td>
                  <td>{s.closed ? <Amount v={s.net} /> : '—'}</td>
                  <td>{percent(s.net, s.cost)}</td>
                  <td>{cash(s.fees)}</td>
                  <td>{cash(s.drawdown)}</td>
                  <td>{cash(s.cash)}</td>
                  <td>{cash(s.peak)}</td>
                  <td>{s.blocked}</td>
                  <td>{s.rejectedCash}</td>
                  <td>{s.rejectedBook}</td>
                  <td>{s.missing}</td>
                  <td>{s.audit ? n(s.audit.unverifiedEntries) : '—'}</td>
                  <td>{s.audit ? cash(s.audit.committed) : '—'}</td>
                  <td>{s.audit ? cash(s.audit.skippedCost) : '—'}</td>
                  <td>{s.audit?.skippedClosed ? <Amount v={s.audit.skippedNet} /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        </div>
        <small>
          O custo omitido soma as compras recusadas por regra, saldo ou volume. O líquido omitido
          mostra o histórico das recusadas já encerradas, apenas como referência. Esses valores
          ficam fora do caixa. Compras sem dados suficientes ficam separadas.
        </small>
        {d.scenarios
          .filter((s) => s.causes.some(Boolean))
          .map((s) => (
            <small key={s.name}>
              {names[s.name]} ·{' '}
              {s.causes
                .map((c, i) => (c ? capsNames[i] + ' ' + n(c) : ''))
                .filter(Boolean)
                .join(' · ')}
            </small>
          ))}
        <small>
          Sem início conhecido, a regra de 24 h separa a entrada em “Sem dados”. Uma por evento
          exige vínculo. As estratégias usam apenas vínculos disponíveis na entrada. A categoria
          pode diferir da classificação atualizada. A confirmação usa carteiras distintas e não
          garante independência entre elas.
        </small>
      </section>
      {group ? (
        <section className="lab-card">
          <h3>Participantes da lista fixa · versão {group.version}</h3>
          <small>
            Seleção formada de {stamp(group.start)} até {stamp(group.cut)} BRT. Sinais aceitos a
            partir de {stamp(group.captured, true)} · {d.excluded} entradas de sinais anteriores
            excluídas. Os números a seguir usam as bancas individuais.
          </small>
          <small>
            {cash(group.rules.paperCapital)} iniciais · {cash(group.rules.stake)} por entrada +
            taxas · odds {num(group.rules.minOdd)} a {num(group.rules.maxOdd)} · queda máxima{' '}
            {num(group.rules.maxOddDrop)} · {group.roster} participantes · {group.gaps} lacunas
            acumuladas antes da seleção.
          </small>
          <label className="tr-line">
            Mostrar participantes
            <select value={list} onChange={(e) => chooseList(e.target.value)}>
              <option value="both">Os dois Top 20</option>
              <option value="10">Top 10 atual</option>
              <option value="20">Top 20 atual</option>
              <option value="50">Top 50 atual</option>
              <option value="old">Top 20 anterior</option>
              <option value="overlap">Em comum nos dois Top 20</option>
              <option value="inactive">Sem entradas individuais nos Top 20</option>
            </select>
          </label>
          <label className="tr-line">
            Ordenar após a seleção
            <select value={forward} onChange={(e) => order(e.target.value)}>
              <option value="rank">Posição na seleção</option>
              <option value="net">Líquido realizado</option>
              <option value="volume">Entradas</option>
              <option value="roi">ROI</option>
            </select>
          </label>
          <div className="lab-scroll">
            <ResponsiveTable>
              <thead>
                <tr>
                  {[
                    'Tipster',
                    'Nota nova · posição',
                    'Anterior · posição',
                    'Entradas',
                    'Encerradas',
                    'Líquido',
                    'ROI',
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {members
                  .sort((a, b) => {
                    if (forward === 'volume') return b.entries - a.entries;
                    if (forward === 'rank')
                      return list === 'old'
                        ? a.old - b.old
                        : (a.rank || Infinity) - (b.rank || Infinity) || a.old - b.old;
                    const metric = (r: typeof a) =>
                      forward === 'net'
                        ? r.closed
                          ? r.net
                          : -Infinity
                        : r.cost
                          ? r.net / r.cost
                          : -Infinity;
                    return metric(b) - metric(a) || b.closed - a.closed;
                  })
                  .map((r) => (
                    <tr key={r.wallet}>
                      <td>
                        <a href={linkTo(r.wallet, d.scope)}>{shortTipster(r.name)}</a>
                        <small>
                          {group.origins.find((o) => o.wallet === r.wallet)?.groups.join(' · ')}
                        </small>
                      </td>
                      <td>{r.rank || '—'}</td>
                      <td>{r.old || '—'}</td>
                      <td>{r.entries}</td>
                      <td>{r.closed}</td>
                      <td>{r.closed ? <Amount v={r.net} /> : '—'}</td>
                      <td>{percent(r.net, r.cost)}</td>
                    </tr>
                  ))}
              </tbody>
            </ResponsiveTable>
          </div>
          {!members.length && <small>Sem perfis nesta seleção.</small>}
        </section>
      ) : (
        <small>
          Escolha uma lista fixa no período para comparar os grupos Top 10, 20 e 50. Filtre a
          categoria para comparar especialistas.
        </small>
      )}
    </>
  );
}
function Health({ d, seen, gaps }: { d: Data; seen: string | null; gaps: number }) {
  const age = seen ? Math.max(0, (d.now - Date.parse(seen)) / 1000) : null;
  const types: Record<string, string> = {
    entry: 'Entradas',
    hourly: 'Resumo da hora',
    daily: 'Diário',
    sent: 'Enviado',
    unconfirmed: 'Sem confirmação',
    sending: 'Enviando',
    pending: 'Pendente',
    failed: 'Falhou',
  };
  return (
    <section className="lab-card">
      <div className="lab-line">
        <h3>Coleta e envio · sessão de teste</h3>
        <a href="#pm-bot-results?lab=health">Abrir diagnóstico ao vivo →</a>
      </div>
      <div className="lab-base">
        <b>
          {age === null
            ? 'Aguardando primeiro ciclo'
            : age > 90
              ? 'Verificar coleta'
              : 'Ciclo recente'}
        </b>
        <span>{seen ? stamp(Date.parse(seen), true) + ' BRT' : '—'}</span>
      </div>
      <div className="lab-line">
        <span>Janelas incompletas desde o início</span>
        <b>{gaps}</b>
      </div>
      <div className="lab-line">
        <span>Sinais na fila agora</span>
        <b>{d.queued}</b>
      </div>
      <div className="lab-line">
        <span>Espera mais longa</span>
        <b>{d.oldest ? gap((d.now - d.oldest) / 1000) : '—'}</b>
      </div>
      <div className="lab-line">
        <span>95% das compras do recorte ocorreram em até</span>
        <b>{d.delay95 === null ? '—' : num(d.delay95) + ' s'}</b>
      </div>
      <div className="lab-line">
        <span>Última atividade da fonte</span>
        <b>{d.feed ? stamp(d.feed, true) + ' BRT' : '—'}</b>
      </div>
      <div className="lab-line">
        <span>Sinais observados · últimos 5 min</span>
        <b>{n(d.recent)}</b>
      </div>
      <div className="lab-line">
        <span>Atraso mediano das compras</span>
        <b>{d.median === null ? '—' : num(d.median) + ' s'}</b>
      </div>
      <div className="lab-line">
        <span>Abertas com preço de saída recente · recorte</span>
        <b>
          {d.totals.priced} / {d.totals.open}
        </b>
      </div>
      <h3>Telegram · 24 horas</h3>
      <small>
        Somente lotes identificados nesta versão da simulação. Cada parte é uma mensagem. Um envio
        sem confirmação pode ter sido recebido.
      </small>
      {d.health.map((h) => (
        <div className="lab-line" key={h.kind + h.state}>
          <span>
            {types[h.kind] ?? h.kind} · {types[h.state] ?? h.state}
            <small>Última janela · {stamp(h.latest)}</small>
          </span>
          <b>{h.count}</b>
        </div>
      ))}
      {!d.health.length && <small>Nenhum lote identificado nesse intervalo.</small>}
      {!!d.windows.length && (
        <details>
          <summary>Últimas partes da sessão</summary>
          {d.windows.map((w) => (
            <div className="lab-line" key={w.at + w.kind + w.part}>
              <span>
                {stamp(w.at)} · {types[w.kind] ?? w.kind} · parte {w.part}
              </span>
              <b>{types[w.state] ?? w.state}</b>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
export default function ValidationBoard({
  owner,
  active,
  initial,
  initialTab,
}: {
  owner: string;
  active: boolean;
  initial: string;
  initialTab: number;
}) {
  const [category, choose] = useTrialField('validation.category', initial),
    [freeze, select] = useTrialField('validation.freeze', () => {
      const f = new URLSearchParams(location.hash.split('?')[1]).get('freeze') ?? '';
      return /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : '';
    }),
    [extend, setExtend] = useTrialField(
      'validation.extend',
      () => new URLSearchParams(location.hash.split('?')[1]).get('extend') === '1',
    ),
    [limits, apply] = useTrialField('validation.limits', ''),
    [verified, setVerified] = useTrialField('validation.verified', false),
    [revised, setRevised] = useTrialField('validation.revised', false),
    [tab, show] = useTrialField('validation.tab', () =>
      new URLSearchParams(location.hash.split('?')[1]).get('strategy') === '1' ? 3 : initialTab,
    );
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(
      owner,
      {
        validation: '1',
        ...(category ? { category } : {}),
        ...(freeze ? { freeze, ...(extend ? { extend: '1' as const } : {}) } : {}),
        ...(freeze && revised ? { revised: '1' as const } : {}),
        ...(tab === 3 && verified ? { verified: '1' as const } : {}),
        ...(limits ? { caps: limits } : {}),
      },
      active,
    ),
    refetchInterval: active ? 120000 : false,
    staleTime: 60000,
  });
  const d = data?.validation,
    t = d?.totals;
  return (
    <div className="lab-layout tv-board">
      <div className="tr-header">
        <div>
          <h2>Validação de estratégias</h2>
          <small>
            Dinheiro virtual ·{' '}
            {d
              ? stamp(d.start) + ' a ' + stamp(d.cut) + ' BRT · posição em ' + stamp(d.now, true)
              : 'Bancas de teste'}
          </small>
        </div>
        <div className="tr-control">
          <select
            aria-label="Período de validação"
            value={freeze}
            onChange={(e) => {
              select(e.target.value);
              setRevised(false);
            }}
          >
            <option value="">Últimos 7 dias</option>
            {[...new Set([...(d?.dates ?? []), freeze])].filter(Boolean).map((s) => (
              <option key={s} value={s}>
                Lista de {s.split('-').reverse().join('/')}
              </option>
            ))}
          </select>
          {freeze && (
            <select
              aria-label="Acompanhamento"
              value={extend ? '11' : '7'}
              onChange={(e) => setExtend(e.target.value === '11')}
            >
              <option value="7">Primeiros 7 dias</option>
              <option value="11">7 dias + 4 de confirmação</option>
            </select>
          )}
          {freeze && (
            <select
              aria-label="Liquidações da lista"
              value={revised ? 'revised' : 'cut'}
              onChange={(e) => setRevised(e.target.value === 'revised')}
            >
              <option value="cut">Até o fim da janela</option>
              <option value="revised">Revisão até agora</option>
            </select>
          )}
          <select
            aria-label="Categoria da validação"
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
        <p role="alert">
          Falha na leitura. {d ? 'Exibindo a última consulta.' : 'Tente atualizar.'}
        </p>
      )}
      {!d && !error && (
        <p role="status">{isFetching ? 'Conferindo as entradas…' : 'Nenhuma sessão disponível.'}</p>
      )}
      {d && (
        <StudyPlan
          data={d}
          selected={
            freeze === TRIAL_COMPARISON_CUT &&
            !!d.group &&
            tab === 3 &&
            !extend &&
            !category &&
            !limits &&
            !revised &&
            !verified
          }
          open={(date) => {
            choose('');
            select(date);
            setExtend(false);
            setRevised(false);
            setVerified(false);
            apply('');
            show(3);
          }}
        />
      )}
      {d &&
        t &&
        (freeze && !d.group ? (
          <p role="alert">Lista indisponível nesta sessão. Escolha outro período.</p>
        ) : (
          <>
            <div className="lab-figures">
              <div>
                <small>Encerradas · após taxas</small>
                <strong className={tone(t.net)}>{signed(t.net)}</strong>
                <small>
                  {count(t.closed, 'encerrada')} · ROI {percent(t.net, t.cost)}
                </small>
              </div>
              <div>
                <small>Exposição das abertas</small>
                <strong>{cash(t.exposure)}</strong>
                <small>
                  {count(t.open, 'posição', 'posições')} · {n(t.open - t.priced)} sem cotação
                </small>
              </div>
              <div>
                <small>Taxas das encerradas</small>
                <strong>{cash(t.buyFees + t.sellFees)}</strong>
                <small>{d.lossByFees} perfis passaram a prejuízo</small>
              </div>
              <div>
                <small>Eventos vinculados</small>
                <strong>{n(d.eventCount)}</strong>
                <small>{count(t.unlinked, 'entrada')} sem vínculo</small>
              </div>
            </div>
            <small>
              Os totais somam bancas individuais.{' '}
              {d.group
                ? 'Até ' +
                  (extend ? '11' : '7') +
                  ' dias de novas entradas após a seleção. ' +
                  (revised
                    ? 'Revisão com liquidações até a consulta.'
                    : 'Apenas liquidações dentro da janela. Créditos parciais históricos dependem dos registros disponíveis.')
                : 'A seleção diária fica disponível após a primeira virada de dia do teste.'}
            </small>
            {!!(
              t.missing ||
              t.mismatch ||
              d.drift ||
              (d.group ? d.windowGaps !== 0 : data?.gaps)
            ) && (
              <p className="tr-alert" role="status">
                {d.drift ? 'Regras ou participantes mudaram desde o corte. ' : ''}
                {d.group
                  ? d.windowGaps == null
                    ? 'Lacunas do período indisponíveis'
                    : d.windowGaps + ' lacunas no período'
                  : (data?.gaps || 0) + ' lacunas desde o início do teste'}{' '}
                · {t.missing} dados incompletos · {t.mismatch} divergências. Interprete os totais
                como parciais.
              </p>
            )}
            <div role="group" aria-label="Seções da validação" className="tr-tabs">
              {labels.map((l, i) => (
                <button type="button" key={l} aria-pressed={tab === i} onClick={() => show(i)}>
                  {l}
                </button>
              ))}
            </div>
            {tab === 0 ? (
              <Risk d={d} />
            ) : tab === 1 ? (
              <Costs d={d} />
            ) : tab === 2 ? (
              <Scores d={d} />
            ) : tab === 3 ? (
              <>
                <TrialComparison
                  d={d}
                  extend={extend}
                  revised={revised}
                  latest={() => {
                    select(d.dates[0]!);
                    setRevised(false);
                  }}
                  verified={verified}
                  setVerified={setVerified}
                />
                <Strategies
                  d={d}
                  limits={limits}
                  apply={apply}
                  verified={verified}
                  revised={revised}
                />
              </>
            ) : (
              <Health d={d} seen={data?.seen ?? null} gaps={data?.gaps ?? 0} />
            )}
          </>
        ))}
    </div>
  );
}
