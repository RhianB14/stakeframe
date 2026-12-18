import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { EfficiencyReport } from '@stakeframe/shared';
import { cash, numberBR as n, percent, signed, stamp, tone, trialRead } from './trial-model.js';
import { shortTipster } from './polymarket-paper-engine.js';

type Stats = EfficiencyReport['firstEntries'];
type Cause = EfficiencyReport['discarded'][number]['cause'];
const titles = {
  cash: 'Saldo insuficiente',
  liquidity: 'Liquidez insuficiente',
  odds: 'Odd acima do limite',
};
const description = {
  cash: 'Usamos o valor original mais taxas quando faltou apenas saldo. Outros limites de risco continuam valendo.',
  liquidity:
    'Usamos a primeira cotação viável de US$ 2,50 ou US$ 1, nessa ordem, abaixo da entrada original. Só entram descartes por fila cheia ou prazo esgotado.',
  odds: 'Usamos o valor original sem o teto de odd. A odd mínima, a queda máxima, o saldo e os limites de risco continuam valendo.',
};
function Result({ s }: { s: Stats }) {
  return <strong className={tone(s.net)}>{s.closed ? signed(s.net) : '—'}</strong>;
}
function Summary({ s, title }: { s: Stats & { unpriced?: number }; title: string }) {
  return (
    <div>
      <b>{title}</b>
      <Result s={s} />
      <small>
        ROI {percent(s.net, s.cost)} · {n(s.closed)} encerradas
      </small>
      <small>
        {n(s.open)} abertas · {cash(s.locked)} de custo
      </small>
      <small>Taxas totais {cash(s.fees)}</small>
      {s.unpriced !== undefined && <small>{n(s.unpriced)} sem preço executável</small>}
    </div>
  );
}

function Impact({
  report,
  choose,
  single,
  reason,
  setReason,
}: {
  report: EfficiencyReport;
  choose: (wallet: string, name: string) => void;
  single: boolean;
  reason: Cause;
  setReason: (next: Cause) => void;
}) {
  const [order, sort] = useState('net'),
    [term, search] = useState('');
  const [page, go] = useState(0);
  const d = report.discarded.find((s) => s.cause === reason)!;
  const rows = report.profiles
    .filter(
      (p) =>
        p.cause === reason &&
        (p.name + ' ' + p.wallet).toLowerCase().includes(term.trim().toLowerCase()),
    )
    .sort((a, b) =>
      order === 'count'
        ? b.signals - a.signals
        : Number(!!b.closed) - Number(!!a.closed) ||
          (order === 'loss' ? a.net - b.net : b.net - a.net) ||
          b.signals - a.signals,
    );
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / 10) - 1));
  return (
    <section className="cap-box">
      <div>
        <h3>Descartes por motivo</h3>
        <small>Selecione um motivo para conferir as cotações e o resultado hipotético.</small>
      </div>
      <div className="cap-strip">
        {report.discarded.map((s) => (
          <button
            type="button"
            key={s.cause}
            aria-pressed={s.cause === reason}
            onClick={() => {
              setReason(s.cause);
              go(0);
              search('');
            }}
          >
            <b>{titles[s.cause]}</b>
            <Result s={s} />
            <small>
              {n(s.signals)} sinais · {n(s.unique)} seleções
            </small>
            <small>
              {n(s.closed)} resolvidas · {n(s.open)} pendentes
            </small>
          </button>
        ))}
      </div>
      <div className="eff-evidence">
        <b>
          {titles[reason]} · {n(d.documented)} de {n(d.signals)} sinais com cotação
        </b>
        <div className="eff-meter" aria-hidden="true">
          <i style={{ width: (d.signals ? (d.documented / d.signals) * 100 : 0) + '%' }} />
        </div>
        <small>
          {n(d.signals - d.documented)} sem cotação viável registrada
          {d.otherLimit ? ' · ' + n(d.otherLimit) + ' com outro limite' : ''} ·{' '}
          {n(d.closed + d.open)} seleções avaliadas
        </small>
        <p>{description[reason]}</p>
        {d.closed + d.open > 0 ? (
          <small>
            ROI {percent(d.net, d.cost)} · Custo das resolvidas {cash(d.cost)} · Em aberto{' '}
            {cash(d.locked)} · Taxas totais {cash(d.fees)}
          </small>
        ) : (
          <small>Sem dados suficientes para calcular o retorno.</small>
        )}
      </div>
      <small>
        Uma cotação por carteira, seleção e motivo. O mesmo mercado pode aparecer em mais de um
        grupo ou ter outra entrada aceita. Cada hipótese é isolada. Somá-las superestima o efeito na
        banca.
      </small>
      {!single && (
        <div className="cap-list">
          <h3>Tipsters afetados</h3>
          <div className="cap-bar cap-search">
            <input
              type="search"
              aria-label="Pesquisar tipster afetado"
              placeholder="Nome ou carteira"
              value={term}
              onChange={(e) => {
                search(e.target.value);
                go(0);
              }}
            />
            <select
              aria-label="Ordenar impacto"
              value={order}
              onChange={(e) => {
                sort(e.target.value);
                go(0);
              }}
            >
              <option value="net">Maiores ganhos simulados</option>
              <option value="loss">Maiores perdas simuladas</option>
              <option value="count">Mais descartes</option>
            </select>
          </div>
          {rows.slice(current * 10, current * 10 + 10).map((p) => (
            <button
              className="cap-row eff-profile"
              type="button"
              key={p.wallet}
              onClick={() => choose(p.wallet, p.name)}
            >
              <span>
                <b>{shortTipster(p.name)}</b>
                <small>
                  {n(p.signals)} sinais · {n(p.unique)} seleções
                </small>
              </span>
              <span>
                <small>Resolvidas</small>
                {n(p.closed)}
              </span>
              <span>
                <small>Pendentes</small>
                {n(p.open)}
              </span>
              <span>
                <small>ROI</small>
                {percent(p.net, p.cost)}
              </span>
              <span>
                <small>Líquido hipotético</small>
                <Result s={p} />
              </span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
          {!rows.length && <small>Nenhum perfil neste recorte.</small>}
          {rows.length > 10 && (
            <div className="cap-bar">
              <button type="button" disabled={!current} onClick={() => go(current - 1)}>
                Anterior
              </button>
              <small>
                Página {current + 1} de {Math.ceil(rows.length / 10)}
              </small>
              <button
                type="button"
                disabled={(current + 1) * 10 >= rows.length}
                onClick={() => go(current + 1)}
              >
                Próxima
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
type Props = { owner: string; wallet?: string; name?: string; back: () => void };
export function Efficiency({ owner, wallet, name, back }: Props) {
  const [filter, select] = useState('');
  const [reason, setReason] = useState<Cause>('cash');
  const [member, pick] = useState<{ wallet: string; name: string }>();
  const target = member?.wallet || wallet;
  const { data, error, isFetching, refetch } = useQuery({
    ...trialRead(
      owner,
      {
        capital: 'efficiency',
        ...(target ? { wallet: target } : {}),
        ...(filter ? { category: filter } : {}),
      },
      false,
    ),
    retry: 1,
    staleTime: 30000,
  });
  const r = data?.efficiency;
  const change = (w?: string, label?: string) => {
    pick(w && label ? { wallet: w, name: label } : undefined);
    window.scrollTo({ top: 0 });
  };
  return (
    <section className="cap-board" aria-label="Eficiência das entradas">
      <div className="cap-bar">
        <button type="button" onClick={() => (member ? change() : back)}>
          ← {member ? 'Todos os tipsters' : wallet ? 'Voltar à carteira' : 'Bancas virtuais'}
        </button>
        <button type="button" onClick={() => void refetch()} disabled={isFetching}>
          Atualizar
        </button>
      </div>
      <div className="cap-bar cap-search">
        <div>
          <h2>Eficiência das entradas</h2>
          <small>
            {target ? shortTipster(member?.name || name || target) : 'Todos os tipsters'} · Últimas
            24 h {r ? '· ' + stamp(r.asOf) + ' BRT' : ''}
          </small>
        </div>
        <select
          aria-label="Categoria da análise"
          value={filter}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Todas as categorias</option>
          {[...new Set([...(r?.categories ?? []), filter])].filter(Boolean).map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      {error && (
        <p role="alert">
          Falha ao consultar a eficiência. {r ? 'Mostrando a última consulta.' : 'Tente atualizar.'}
        </p>
      )}
      {!r && !error && (
        <p role="status">{isFetching ? 'Conferindo as entradas…' : 'Sem sessão de teste.'}</p>
      )}
      {r && (
        <>
          <section className="cap-box">
            <h3>Resultado do teste</h3>
            <div className="cap-strip">
              <Summary title="Primeiras entradas" s={r.firstEntries} />
              <Summary title="Reentradas" s={r.reentries} />
            </div>
            <small>
              Compras das últimas 24 h, incluindo saídas antecipadas. O líquido e o ROI usam as
              encerradas após taxas. As taxas totais incluem também as abertas.{' '}
              {data?.gaps ? n(data.gaps) + ' lacunas históricas na coleta.' : ''}
            </small>
          </section>
          <Impact
            report={r}
            single={!!target}
            choose={change}
            reason={reason}
            setReason={setReason}
          />
          <section className="cap-box">
            <h3>Comparação de valores por entrada</h3>
            {r.first === null ? (
              <p>Aguardando cotação válida para o valor original.</p>
            ) : (
              <>
                <small>
                  {n(r.observations)} avaliações com cotação desde {stamp(r.first)} BRT. Cada
                  cenário começa com {cash(r.initial)} por carteira. O último permite ultrapassar o
                  saldo.
                </small>
                <div className="cap-strip eff-values">
                  {r.scenarios.map((s) => (
                    <Summary
                      key={s.unlimited ? 'free' : s.stake}
                      title={cash(s.stake) + (s.unlimited ? ' · Sem teto de caixa' : '')}
                      s={s}
                    />
                  ))}
                </div>
                <h3>Mesmas entradas · US$ 2,50 e US$ 5</h3>
                <small>
                  Somente quando os dois valores foram aceitos para a mesma carteira e seleção, na
                  mesma avaliação. Este recorte já faz parte dos cenários acima.
                </small>
                {r.paired.some((s) => s.open + s.closed > 0) ? (
                  <div className="cap-strip">
                    {r.paired.map((s) => (
                      <Summary key={s.stake} title={cash(s.stake)} s={s} />
                    ))}
                  </div>
                ) : (
                  <small>Sem entradas em comum neste recorte.</small>
                )}
              </>
            )}
            <details>
              <summary>Como interpretar a comparação</summary>
              <p>
                Os descartes e os cenários usam sinais das últimas 24 h. O bot registra preços
                disponíveis no livro e respeita o mínimo de cotas e as taxas. Sinais fora da faixa
                de odds do tipster são filtrados antes de consultar o livro e ficam fora da análise.
              </p>
              <p>
                Nos cenários de valor, as compras consomem o saldo em ordem de avaliação e aguardam
                o resultado oficial. O filtro de categoria mantém o caixa comprometido em outras
                modalidades. A simulação começa sem posições anteriores à janela.
              </p>
              <p>
                Um traço indica ausência de resultados confirmados. Os cenários e os descartes são
                independentes do saldo e do resultado do teste.
              </p>
            </details>
          </section>
        </>
      )}
    </section>
  );
}
