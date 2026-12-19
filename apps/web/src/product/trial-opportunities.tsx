import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { auditLimits, type TrialQuery, type OpportunityReport } from '@stakeframe/shared';
import {
  numberBR as n,
  cash,
  signed,
  tone,
  stamp,
  linkTo,
  trialRead,
  percent,
} from './trial-model.js';
import { useTrialField } from './trial-navigation.js';
import { shortTipster, odds } from './polymarket-paper-engine.js';
import './trial-capital.css';
import './trial-opportunities.css';

type Item = OpportunityReport['items'][number];
type Props = { owner: string; wallet?: string; initial: string };
const causes = {
  cash: 'Saldo',
  liquidity: 'Liquidez',
  odds: 'Odd',
  time: 'Prazo ou encerramento',
  limits: 'Limites',
  data: 'Dados do mercado',
  other: 'Outros',
};
const states = {
  win: 'Ganho',
  loss: 'Perda',
  flat: 'Empate',
  pending: 'Aguardando resultado',
  unknown: 'Inconclusivo',
  copied: 'Já copiada',
  duplicate: 'Repetida',
};
const kinds = { capital: 'Saldo adicional', smaller: 'Entrada menor', price: 'Flexibilizar odds' };
const seconds = (ms: number | null) => (ms === null ? '—' : n(Math.round(ms / 10) / 100) + ' s');
const price = (odd: number | null) => (odd === null ? '—' : odds.format(odd));
const closed = (s: OpportunityReport['sample'] | OpportunityReport['scenario']) =>
  s.win + s.loss + s.flat;
function Amount({ net }: { net: number | null }) {
  return net === null ? <b>—</b> : <strong className={tone(net)}>{signed(net)}</strong>;
}
function Scenario({ r, apply }: { r: OpportunityReport; apply: (value?: string) => void }) {
  const s = r.scenario;
  const [invalid, warn] = useState(false);
  return (
    <section className="cap-box opp-scenario">
      <div className="cap-bar">
        <h3>Simular limites de odd</h3>
        <small>Somente leitura</small>
      </div>
      <p>
        Teste a primeira cotação que cobria o valor integral, com saldo e dentro dos limites de
        exposição. A queda máxima vale até a última cota necessária. Zero desativa a restrição de
        queda.
      </p>
      {r.base && (
        <small>
          Configuração do teste · {price(r.base.min)} a {price(r.base.max)} · Queda máxima{' '}
          {price(r.base.drop)}
        </small>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const parts = ['min', 'max', 'drop'].map((k) =>
            String(form.get(k)).trim().replace(',', '.'),
          );
          const result = auditLimits.safeParse(parts.join(','));
          warn(!result.success);
          if (result.success) apply(result.data);
        }}
      >
        {(['min', 'max', 'drop'] as const).map((key, i) => (
          <label key={key}>
            {['Odd mínima', 'Odd máxima', 'Queda máxima'][i]}
            <input
              name={key}
              inputMode="decimal"
              required
              maxLength={9}
              defaultValue={String(r.limits?.[key] ?? '').replace('.', ',')}
            />
          </label>
        ))}
        <button type="submit" className="opp-apply">
          Simular
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.form?.reset();
            warn(false);
            apply();
          }}
        >
          Restaurar
        </button>
      </form>
      {invalid && (
        <p role="alert">
          Use odds de 1 a 1.000, mínima até a máxima e queda de 0 a 1.000. Use até quatro casas
          decimais.
        </p>
      )}
      {s.observed ? (
        <div className="opp-result" role="status">
          <span>
            Dentro das regras
            <b>
              {n(s.eligible)} de {n(s.observed)}
            </b>
          </span>
          <span>
            Resolvidas<b>{n(closed(s))}</b>
          </span>
          <span>
            Em aberto<b>{n(s.pending)}</b>
          </span>
          <span>
            Líquido hipotético
            <Amount net={closed(s) ? s.net : null} />
          </span>
          <span>
            ROI<b>{percent(s.net, s.cost)}</b>
          </span>
        </div>
      ) : (
        <small>
          Sem cotação integral com profundidade registrada para comparar neste recorte. Sinais
          antigos sem essa evidência ficam de fora.
        </small>
      )}
      <small>
        Apenas descartes por preço ou liquidez. Uma hipótese por carteira e seleção, sem
        reinvestimento. O cenário usa a odd do tipster, o preço médio e a pior odd do livro. Não
        some esse resultado ao do teste.
      </small>
    </section>
  );
}
function Evidence({ item: x, profile }: { item: Item; profile: boolean }) {
  const q = x.quote;
  return (
    <details className="opp-row">
      <summary>
        <span>
          <b>
            {x.market} · {x.side || '—'}
          </b>
          <small>
            {stamp(x.signal)} · {shortTipster(x.name)} · {x.category}
          </small>
        </span>
        <span>
          {causes[x.cause]}
          <small>{x.kind ? kinds[x.kind] : 'Sem alternativa'}</small>
        </span>
        <span>
          {price(x.leader)} → {price(q?.odd ?? null)}
          <small>Tipster → hipótese</small>
        </span>
        <span>
          <Amount net={x.net} />
          <small>{states[x.state]}</small>
        </span>
        <span aria-hidden="true">⌄</span>
      </summary>
      <div className="opp-detail">
        <p>{x.reason}</p>
        <div className="opp-result">
          <span>
            Sinal · BRT<b>{stamp(x.signal, true)}</b>
          </span>
          <span>
            Até a leitura
            <b>{seconds(x.seen !== null && x.seen >= x.signal ? x.seen - x.signal : null)}</b>
          </span>
          <span>
            Tentativas<b>{x.attempts ?? '—'}</b>
          </span>
          <span>
            Até a cotação<b>{seconds(q ? q.at - x.signal : null)}</b>
          </span>
          <span>
            Entrada<b>{q ? cash(q.stake) : '—'}</b>
          </span>
          <span>
            Taxa<b>{q ? cash(q.fees) : '—'}</b>
          </span>
          <span>
            Resolução observada<b>{x.resolved ? stamp(x.resolved, true) : '—'}</b>
          </span>
          <span>
            Por cota<b>{x.payout === null ? '—' : cash(x.payout)}</b>
          </span>
        </div>
        {x.state === 'unknown' && (
          <small>
            Sem preço comprovado, fora da janela ou com outra restrição. Nenhum ganho ou prejuízo
            estimado.
          </small>
        )}
        {x.state === 'copied' && (
          <small>Já houve uma compra dessa seleção pela carteira nas últimas 24 horas.</small>
        )}
        {x.state === 'duplicate' && (
          <small>Outra cotação para essa carteira e seleção já foi contabilizada.</small>
        )}
        {x.test && (
          <p>
            Simulação de {cash(x.test.stake)} · Odd média {price(x.test.odd)} · Pior odd{' '}
            {price(x.test.floor)} · Taxa {cash(x.test.fees)} ·{' '}
            {x.test.allowed ? 'Dentro dos limites' : 'Fora dos limites'}
          </p>
        )}
        {!profile && (
          <a href={linkTo(x.wallet, x.category)}>Abrir ficha de {shortTipster(x.name)} →</a>
        )}
      </div>
    </details>
  );
}

export default function Opportunities(props: Props) {
  const [show, toggle] = useState(false);
  if (!props.wallet) return <Audit {...props} />;
  return (
    <div className="opp-profile">
      <button type="button" aria-expanded={show} onClick={() => toggle(!show)}>
        {show ? 'Ocultar oportunidades' : 'Auditar oportunidades deste tipster'}
      </button>
      {show && <Audit {...props} />}
    </div>
  );
}

function Audit({ owner, wallet, initial }: Props) {
  const [filters, update] = useTrialField<TrialQuery>('opportunities' + (wallet ? initial : ''), {
    category: initial || undefined,
  });
  const [term, search] = useState(filters.search ?? '');
  function change(values: TrialQuery) {
    update({ ...filters, page: 1, ...values });
  }
  const { data, isFetching, error, refetch } = useQuery({
    ...trialRead(owner, { ...filters, capital: 'opportunities', wallet }, false),
    retry: 1,
    staleTime: 60000,
  });
  const r = data?.opportunities,
    s = r?.sample;
  const selected = filters.auditCause;
  return (
    <section aria-label="Auditoria de oportunidades" className="cap-board opp-board">
      <div className="cap-bar">
        <div>
          <h2>Oportunidades</h2>
          <small>
            {wallet ? 'Este tipster' : 'Todos os tipsters'} · Últimas 24 h{' '}
            {r && '· ' + stamp(r.asOf, true) + ' BRT'}
          </small>
        </div>
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          Atualizar
        </button>
      </div>
      <form
        className="cap-bar cap-search"
        onSubmit={(e) => {
          e.preventDefault();
          change({ search: term.trim() || undefined });
        }}
      >
        <input
          aria-label="Buscar oportunidades"
          placeholder={wallet ? 'Evento ou seleção' : 'Evento, seleção, tipster ou carteira'}
          type="search"
          value={term}
          onChange={(e) => search(e.target.value)}
          maxLength={120}
        />
        <select
          aria-label="Categoria das oportunidades"
          value={filters.category ?? ''}
          onChange={(e) => change({ category: e.target.value || undefined })}
        >
          <option value="">Todas as categorias</option>
          {[...new Set([...(r?.categories ?? []), filters.category])].map(
            (c) => c && <option key={c}>{c}</option>,
          )}
        </select>
        <button type="submit">Buscar</button>
        <button
          type="button"
          onClick={() => {
            search('');
            update({});
          }}
        >
          Limpar filtros
        </button>
      </form>
      {error && (
        <p role="alert">
          Falha ao consultar os sinais. {r ? 'Mantivemos os últimos dados.' : 'Tente atualizar.'}
        </p>
      )}
      {!r && !error && (
        <p role="status">
          {isFetching ? 'Conferindo sinais e cotações…' : 'Nenhuma sessão de teste disponível.'}
        </p>
      )}
      {r && s && (
        <>
          <div className="cap-strip">
            <div>
              Descartes<strong>{n(r.skipped)}</strong>
              <small>{n(r.entered)} sinais copiados</small>
            </div>
            <div>
              Queda média da odd<strong>{price(r.meanDrop)}</strong>
              <small>
                {n(r.worse)} de {n(r.paired)} com odd pior
              </small>
            </div>
            <div>
              Até a leitura · P95<strong>{seconds(r.seenP95)}</strong>
              <small>{n(r.seenCount)} sinais</small>
            </div>
            <div>
              Até a compra · P95<strong>{seconds(r.copyP95)}</strong>
              <small>{n(r.copyCount)} cópias</small>
            </div>
          </div>
          <details className="cap-box">
            <summary>Velocidade da coleta e cobertura</summary>
            <p>
              P95 é o tempo em que 95% das observações terminaram. Os dois tempos começam no sinal.
              A contagem de odds piores compara as duas casas decimais exibidas. A média usa a
              precisão integral. Uma queda negativa indica que o bot obteve uma odd melhor.
            </p>
            {r.cycles.map((c) => (
              <p key={c.backup}>
                {
                  {
                    ready: 'Fora de backup',
                    running: 'Durante backups',
                    failed: 'Último backup falhou',
                    overdue: 'Backup atrasado',
                    unknown: 'Estado indisponível',
                  }[c.backup]
                }{' '}
                · {n(c.count)} ciclos · P95 {seconds(c.p95)} · {n(c.slow)} com 15 s ou mais
              </p>
            ))}
            <small>
              Ciclos de toda a sessão nas últimas 24 h. O painel inclui só decisões finais
              observadas. Ficam fora repetições ignoradas, fila ativa e odds do tipster filtradas
              antes da consulta ao livro.
            </small>
          </details>
          <section className="cap-box">
            <div className="cap-bar">
              <h3>Por que ficaram de fora?</h3>
              <button
                type="button"
                aria-pressed={!selected}
                onClick={() => change({ auditCause: undefined, auditState: undefined })}
              >
                Todos · {n(r.skipped)}
              </button>
            </div>
            <div className="opp-reasons">
              {r.breakdown
                .filter((c) => c.count)
                .map((c) => (
                  <button
                    type="button"
                    key={c.cause}
                    aria-pressed={selected === c.cause}
                    onClick={() =>
                      change({
                        auditCause: c.cause === selected ? undefined : c.cause,
                        auditState: undefined,
                      })
                    }
                  >
                    <span>{causes[c.cause]}</span>
                    <i aria-hidden="true">
                      <i style={{ width: percentWidth(c.count, r.skipped) }} />
                    </i>
                    <b>{n(c.count)}</b>
                  </button>
                ))}
            </div>
            {!r.skipped && <p>Nenhum descarte encontrado para os filtros.</p>}
            <h3>{selected ? causes[selected] : 'Todos os motivos'} · Resultado hipotético</h3>
            <div className="opp-result">
              <span>
                Ganhos<b>{n(s.win)}</b>
              </span>
              <span>
                Perdas<b>{n(s.loss)}</b>
              </span>
              <span>
                Empates<b>{n(s.flat)}</b>
              </span>
              <span>
                Pendentes<b>{n(s.pending)}</b>
              </span>
              <span>
                Após taxas
                <Amount net={closed(s) ? s.net : null} />
              </span>
              <span>
                ROI<b>{percent(s.net, s.cost)}</b>
              </span>
            </div>
            <small>
              {n(s.unknown)} inconclusivos · {n(s.copied)} já copiados · {n(s.duplicate)} repetidos
              · Taxas das resolvidas {closed(s) ? cash(s.fees) : '—'}
            </small>
            <details>
              <summary>Como o resultado foi calculado?</summary>
              <p>
                Uma cotação documentada por carteira e seleção. Simulamos saldo adicional, uma
                entrada menor ou uma faixa de odds mais ampla. Usamos a resolução oficial,
                descontando o custo da entrada e a taxa. Entradas abertas ou sem cotação não entram
                no lucro nem no ROI.
              </p>
              <p>
                Uma seleção já comprada na janela fica fora do cálculo. As hipóteses são
                independentes, sem caixa compartilhado ou saídas antecipadas. O filtro por motivo
                mantém a mesma deduplicação.
              </p>
            </details>
          </section>
          <Scenario
            key={filters.auditLimits ?? 'base'}
            r={r}
            apply={(auditLimits) => change({ auditLimits })}
          />
          <section className="cap-box">
            <div className="cap-bar">
              <h3>Histórico dos descartes · {n(r.count)}</h3>
              <select
                aria-label="Resultado do descarte"
                value={filters.auditState ?? ''}
                onChange={(e) =>
                  change({ auditState: (e.target.value || undefined) as TrialQuery['auditState'] })
                }
              >
                <option value="">Todos os resultados</option>
                {Object.entries(states).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div>
              {r.items.map((item, i) => (
                <Evidence
                  key={[item.wallet, item.signal, i, r.asOf].join('-')}
                  item={item}
                  profile={!!wallet}
                />
              ))}
            </div>
            {!r.items.length && <small>Nenhum sinal neste recorte.</small>}
            {r.count > r.size && (
              <div className="cap-bar">
                <button
                  type="button"
                  disabled={r.page === 1}
                  onClick={() => change({ page: r.page - 1 })}
                >
                  Anterior
                </button>
                <small>
                  Página {r.page} de {Math.ceil(r.count / r.size)}
                </small>
                <button
                  type="button"
                  disabled={r.page * r.size >= r.count}
                  onClick={() => change({ page: r.page + 1 })}
                >
                  Próxima
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
const percentWidth = (amount: number, total: number) => (100 * amount) / total + '%';
