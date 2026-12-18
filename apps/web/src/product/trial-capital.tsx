import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type CapitalReport } from '@stakeframe/shared';
import {
  cash,
  linkTo,
  numberBR as n,
  percent,
  signed,
  stamp,
  tone,
  trialRead,
} from './trial-model.js';
import { shortTipster, odds } from './polymarket-paper-engine.js';
import { Efficiency } from './trial-efficiency.js';
import './trial-capital.css';

type Account = CapitalReport['accounts'][number];
const range = (a: Account, stake: number) =>
  stake <= 0 ? 3 : a.cash + 1e-9 < stake ? 0 : a.cash < stake * 10 ? 1 : 2;
const labels = ['Sem saldo para 1 entrada', 'Saldo baixo', 'Disponível', 'Sem referência'];
const nameOf = (a: Account) => shortTipster(a.name || a.wallet);
const quantity = (value: number, one: string, many = one + 's') =>
  n(value) + ' ' + (value === 1 ? one : many);
function Runway({ a, report: r }: { a: Account; report: CapitalReport }) {
  const level = range(a, r.stake);
  return (
    <span className={'cap-state cap-state-' + level}>
      <strong>{cash(a.cash)}</strong>
      <small>{labels[level]}</small>
      <span className="cap-gauge">
        <i style={{ width: Math.max(0, Math.min(100, (100 * a.cash) / (r.initial || 1))) + '%' }} />
      </span>
    </span>
  );
}

function Wallet({ owner, wallet, back }: { owner: string; wallet: string; back: () => void }) {
  const [page, go] = useState(1);
  const [compare, show] = useState(false);
  const { data, isFetching, error, refetch } = useQuery({
    ...trialRead(owner, { capital: '1', wallet, page }, false),
    enabled: !compare,
    retry: 1,
  });
  const r = data?.capital;
  const d = r?.detail,
    a = r?.accounts[0];
  if (compare)
    return (
      <Efficiency owner={owner} wallet={wallet} name={a?.name || wallet} back={() => show(false)} />
    );
  return (
    <section className="cap-board">
      <div className="cap-bar">
        <button type="button" onClick={back}>
          ← Todas as bancas
        </button>
        <a href={linkTo(wallet, '')}>Abrir ficha do tipster →</a>
      </div>
      {error && (
        <p role="alert">
          Falha ao consultar a carteira.{' '}
          <button type="button" onClick={() => void refetch()}>
            Tentar novamente
          </button>
        </p>
      )}
      {!r || !d || !a ? (
        <p role="status">
          {isFetching ? 'Consultando carteira…' : 'Sem dados para esta carteira.'}
        </p>
      ) : (
        <>
          <div className="cap-bar">
            <div>
              <small>Banca virtual · {stamp(r.asOf, true)} BRT</small>
              <h2>{nameOf(a)}</h2>
              <small>{a.wallet}</small>
            </div>
            <button type="button" onClick={() => void refetch()} disabled={isFetching}>
              Atualizar
            </button>
          </div>
          <div className="cap-strip">
            <div>
              <small>Saldo livre</small>
              <Runway a={a} report={r} />
            </div>
            <div>
              <small>Resultado realizado</small>
              <strong className={tone(a.net)}>{signed(a.net)}</strong>
              <small>Após taxas</small>
            </div>
            <div>
              <small>Comprometido líquido</small>
              <strong>{cash(a.committed)}</strong>
              <small>{quantity(a.open, 'aberta')} · após vendas parciais</small>
            </div>
            <div>
              <small>Descartes por saldo · 24 h</small>
              <strong>{n(a.missed)}</strong>
              <small>{quantity(a.unique, 'seleção distinta', 'seleções distintas')}</small>
            </div>
          </div>
          <small>
            Saldo livre = {cash(r.initial)} iniciais + resultado realizado − valor comprometido. O
            comprometido pode ficar negativo após vendas parciais.
          </small>
          <button type="button" className="cap-compare" onClick={() => show(true)}>
            Eficiência das entradas · 24 h →
          </button>
          <section className="cap-box">
            <h3>Comparação de entradas</h3>
            <p>
              Simulações independentes até a resolução oficial. Cada cenário começa com{' '}
              {cash(r.initial)}. O último remove apenas a restrição de saldo.
            </p>
            {d.first === null ? (
              <p role="status">
                Aguardando a primeira cotação auditável deste tipster. O histórico anterior continua
                disponível abaixo.
              </p>
            ) : (
              <>
                <small>
                  {quantity(d.observations, 'avaliação', 'avaliações')} desde {stamp(d.first)} BRT ·
                  Sem efeito sobre a banca do teste
                </small>
                <div className="cap-scenarios">
                  {d.scenarios.map((s, i) => (
                    <article key={i} className={s.unlimited ? 'cap-extra' : ''}>
                      <small>{s.unlimited ? 'Sem limite de caixa' : 'Banca individual'}</small>
                      <h3>{cash(s.stake)} por entrada</h3>
                      <strong className={tone(s.net)}>{s.closed ? signed(s.net) : '—'}</strong>
                      <small>Realizado · ROI {percent(s.net, s.cost)}</small>
                      <dl>
                        {Object.entries({
                          Abertas: n(s.open),
                          Encerradas: n(s.closed),
                          'Taxas totais': cash(s.fees),
                          'Em aberto': cash(s.locked),
                          'Capital exigido¹': cash(s.peakFunding),
                          'Sem saldo': n(s.insufficient),
                          'Sem execução': n(s.missing),
                          'Outros limites': n(s.limits),
                          'Já em aberto': n(s.duplicates),
                        }).map(([k, v]) => (
                          <div key={k}>
                            <dt>{k}</dt>
                            <dd>{v}</dd>
                          </div>
                        ))}
                      </dl>
                      <small>Entre os descartes por saldo</small>
                      <b>
                        {quantity(s.fromDeclines, 'aceita')} ·{' '}
                        {quantity(s.declinedClosed, 'encerrada')}
                      </b>
                      <small>
                        Líquido desse grupo{' '}
                        <b className={tone(s.declinedNet)}>
                          {s.declinedClosed ? signed(s.declinedNet) : '—'}
                        </b>
                      </small>
                    </article>
                  ))}
                </div>
                <small>
                  ¹ Maior necessidade de caixa desde a primeira cotação, considerando os retornos já
                  confirmados. O resultado dos descartes já faz parte do realizado de cada cenário.
                </small>
              </>
            )}
            <details>
              <summary>Como a comparação funciona</summary>
              <p>
                Usamos apenas avaliações com livro e taxa confirmados para o valor original. Cada
                valor é testado no mesmo livro, respeitando cotas mínimas, liquidez, odds e limites.
                Uma seleção em aberto bloqueia outra compra da mesma seleção.
              </p>
              <p>
                O saldo só volta quando o resultado oficial é observado. Vendas antecipadas e sinais
                antigos sem cotação ficam fora. O ROI considera o custo com taxas das encerradas. Os
                cenários podem divergir do teste principal.
              </p>
            </details>
          </section>
          <section className="cap-box">
            <h3>Descartes por saldo · últimas 24 horas</h3>
            <small>
              {n(a.eligible)} com falta de saldo como único impedimento ·{' '}
              {n(a.documented - a.eligible)} com outro limite · {n(a.missed - a.documented)} sem
              cotação registrada. Sinais repetidos podem se referir à mesma seleção.
            </small>
            {d.declined.map((v, i) => (
              <article className="cap-decision" key={i}>
                <div>
                  <small>
                    Sinal {stamp(v.at, true)} BRT · {v.category}
                  </small>
                  <b>
                    {v.market} · {v.side}
                  </b>
                  <small>
                    {v.quote
                      ? v.quote.otherLimit
                        ? 'Também excedia um limite de risco'
                        : 'Impedimento apenas de saldo'
                      : 'Histórico sem cotação registrada'}
                  </small>
                </div>
                {v.quote && (
                  <div>
                    <b>
                      Faltaram{' '}
                      {v.quote.stake + v.quote.fees - v.quote.cash < 0.005
                        ? 'menos de US$ 0,01'
                        : cash(v.quote.stake + v.quote.fees - v.quote.cash)}
                    </b>
                    <small>
                      Avaliação {stamp(v.quote.at, true)} BRT · Livre {cash(v.quote.cash)} · Entrada{' '}
                      {cash(v.quote.stake)} · Taxa US${' '}
                      {v.quote.fees.toLocaleString('pt-BR', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 5,
                      })}{' '}
                      · Odd {odds.format(v.quote.odd)}
                    </small>
                  </div>
                )}
              </article>
            ))}
            {a.missed === 0 && <p>Nenhum descarte por saldo no período.</p>}
            {(page > 1 || a.missed > 10) && (
              <div className="cap-bar">
                <button type="button" disabled={page === 1} onClick={() => go(page - 1)}>
                  Anterior
                </button>
                <span>Página {page}</span>
                <button type="button" disabled={page * 10 >= a.missed} onClick={() => go(page + 1)}>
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
export default function TrialCapital({ owner }: { owner: string }) {
  const [wallet, select] = useState('');
  const [term, search] = useState('');
  const [filter, restrict] = useState('all');
  const [page, go] = useState(0);
  const [order, sort] = useState('missed');
  const [compare, show] = useState(false);
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(owner, { capital: '1' }, true),
    enabled: !wallet && !compare,
    retry: 1,
  });
  const r = data?.capital;
  if (compare) return <Efficiency owner={owner} back={() => show(false)} />;
  if (wallet) return <Wallet owner={owner} wallet={wallet} back={() => select('')} />;
  if (!r)
    return (
      <section role="status">
        <h2>Bancas virtuais</h2>
        <p>
          {error
            ? 'Não foi possível consultar as bancas.'
            : isFetching
              ? 'Lendo saldos…'
              : 'Sem sessão de teste.'}
        </p>
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          Tentar novamente
        </button>
      </section>
    );
  const accounts = r.accounts;
  const missed = accounts.reduce((sum, a) => sum + a.missed, 0);
  const low = accounts.filter((a) => range(a, r.stake) === 1).length,
    stopped = accounts.filter((a) => range(a, r.stake) === 0).length;
  const rows = accounts
    .filter(
      (a) =>
        (filter === 'all' ||
          (filter === 'missed' ? a.missed > 0 : range(a, r.stake) === Number(filter))) &&
        (a.name + ' ' + a.wallet).toLowerCase().includes(term.trim().toLowerCase()),
    )
    .sort((a, b) =>
      order === 'locked'
        ? b.committed - a.committed
        : order === 'net'
          ? a.net - b.net
          : order === 'cash'
            ? a.cash - b.cash
            : b.missed - a.missed || a.cash - b.cash,
    );
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / 15) - 1));
  const change = (s: string) => {
    restrict(s);
    go(0);
  };
  return (
    <section className="cap-board">
      <div className="cap-bar">
        <div>
          <h2>Bancas virtuais</h2>
          <small>
            {quantity(accounts.length, 'tipster')} · {cash(r.initial)} iniciais por carteira ·{' '}
            {stamp(r.asOf, true)} BRT
          </small>
        </div>
        <div className="cap-bar">
          <button type="button" className="cap-compare" onClick={() => show(true)}>
            Eficiência das entradas · 24 h →
          </button>
          <button type="button" disabled={isFetching} onClick={() => void refetch()}>
            Atualizar
          </button>
        </div>
      </div>
      {error && <p role="alert">Falha na atualização. Mostrando a última consulta.</p>}
      <div className="cap-strip">
        {(
          [
            ['0', 'Sem saldo para 1 entrada', stopped],
            ['1', 'Saldo baixo', low],
            ['missed', 'Descartes por saldo · 24 h', missed],
          ] as const
        ).map(([id, label, value]) => (
          <button
            type="button"
            key={id}
            aria-pressed={filter === id}
            onClick={() => {
              search('');
              change(filter === id ? 'all' : id);
            }}
          >
            <small>{label}</small>
            <strong className={value && id === '0' ? 'down' : ''}>{n(value)}</strong>
            <small>
              {id === 'missed'
                ? quantity(
                    accounts.filter((a) => a.missed).length,
                    'tipster afetado',
                    'tipsters afetados',
                  )
                : id === '0'
                  ? 'Menos de ' + cash(r.stake)
                  : 'De 1 a menos de 10 entradas'}
            </small>
          </button>
        ))}
      </div>
      <small>
        Os alertas usam a entrada de {cash(r.stake)} antes das taxas. O custo final varia por
        mercado.{' '}
        {data?.gaps
          ? n(data.gaps) + ' lacunas históricas na coleta. Os números podem ser parciais.'
          : ''}
      </small>
      <div className="cap-bar cap-search">
        <input
          aria-label="Buscar tipster ou carteira"
          placeholder="Buscar tipster ou carteira"
          type="search"
          value={term}
          onChange={(e) => {
            search(e.target.value);
            go(0);
          }}
        />
        <select
          aria-label="Situação da banca"
          value={filter}
          onChange={(e) => change(e.target.value)}
        >
          <option value="all">Todas as bancas</option>
          <option value="0">Sem saldo para 1 entrada</option>
          <option value="1">Saldo baixo</option>
          <option value="missed">Com descartes por saldo</option>
        </select>
        <select
          aria-label="Ordenar bancas"
          value={order}
          onChange={(e) => {
            sort(e.target.value);
            go(0);
          }}
        >
          <option value="missed">Mais descartes</option>
          <option value="cash">Menor saldo</option>
          <option value="locked">Maior comprometimento</option>
          <option value="net">Menor resultado</option>
        </select>
      </div>
      <div className="cap-box cap-list">
        <div className="cap-bar">
          <h3>{quantity(rows.length, 'banca')}</h3>
          <small>Selecione um perfil para comparar valores de entrada</small>
        </div>
        {rows.slice(current * 15, current * 15 + 15).map((a) => (
          <button
            key={a.wallet}
            type="button"
            className="cap-row"
            onClick={() => {
              select(a.wallet);
              window.scrollTo({ top: 0 });
            }}
          >
            <span>
              <b>{nameOf(a)}</b>
              <small>{quantity(a.open, 'aberta')}</small>
            </span>
            <Runway a={a} report={r} />
            <span>
              <small>Comprometido</small>
              <b>{cash(a.committed)}</b>
            </span>
            <span>
              <small>Realizado</small>
              <b className={tone(a.net)}>{signed(a.net)}</b>
            </span>
            <span>
              <small>Descartes · 24 h</small>
              <b>
                {n(a.missed)} · {quantity(a.unique, 'seleção', 'seleções')}
              </b>
            </span>
            <span aria-hidden="true">›</span>
          </button>
        ))}
        {!rows.length && <p>Nenhuma carteira encontrada com esses filtros.</p>}
        {rows.length > 15 && (
          <div className="cap-bar">
            <button type="button" disabled={!current} onClick={() => go(current - 1)}>
              Anterior
            </button>
            <span>
              Página {current + 1} de {Math.ceil(rows.length / 15)}
            </span>
            <button
              type="button"
              disabled={(current + 1) * 15 >= rows.length}
              onClick={() => go(current + 1)}
            >
              Próxima
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
