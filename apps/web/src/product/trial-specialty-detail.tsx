import type { SpecialtyStats, TrialSpecialties } from '@stakeframe/shared';
import { cash, signed, tone, numberBR, stamp, linkTo, percent } from './trial-model.js';

type Column = TrialSpecialties['categories'][number];
type Player = TrialSpecialties['rows'][number];
export function label(name: string) {
  const m = name.match(/^0x[\da-f]{40}(?:-\d+)?$/i);
  return m ? name.slice(0, 7) + '…' + name.slice(38, 42) : name;
}
export function sample(s: SpecialtyStats) {
  return s.closed < 20
    ? 'Amostra insuficiente'
    : s.closed < 100 || s.days - s.pending < 7
      ? 'Preliminar'
      : '100+ encerradas · 7+ dias completos';
}
export function Metrics({ stats: s }: { stats: SpecialtyStats }) {
  return (
    <dl className="sp-metrics">
      <div>
        <dt>Líquido realizado</dt>
        <dd className={tone(s.net)}>{s.closed ? signed(s.net) : '—'}</dd>
      </div>
      <div>
        <dt>ROI líquido</dt>
        <dd>{percent(s.net, s.cost)}</dd>
      </div>
      <div>
        <dt>Encerradas</dt>
        <dd>{numberBR(s.closed)}</dd>
      </div>
      <div>
        <dt>Em aberto</dt>
        <dd>{numberBR(s.open)}</dd>
      </div>
      <div>
        <dt>Custo em aberto</dt>
        <dd>{cash(s.exposure)}</dd>
      </div>
      <div>
        <dt>Taxas totais</dt>
        <dd>{cash(s.fees)}</dd>
      </div>
    </dl>
  );
}
export function Clock({ stats }: { stats: SpecialtyStats }) {
  const b = stats.bitcoin;
  if (!b) return null;
  const sec = (v: number | null) => (v == null ? '—' : numberBR(Math.round(v * 10) / 10) + ' s');
  return (
    <details className="sp-clock">
      <summary>
        Bitcoin · 5 min{' '}
        <span>
          {numberBR(b.rounds)} rodadas · {numberBR(b.unknown)}{' '}
          {b.unknown === 1 ? 'entrada' : 'entradas'} sem rodada confirmada
        </span>
      </summary>
      <dl className="sp-metrics">
        <div>
          <dt>Entradas identificadas</dt>
          <dd>{numberBR(b.known)}</dd>
        </div>
        <div>
          <dt>Atraso mediano</dt>
          <dd>{sec(b.delay)}</dd>
        </div>
        <div>
          <dt>Tempo restante mediano</dt>
          <dd>{sec(b.secondsLeft)}</dd>
        </div>
        <div>
          <dt>Últimos 30 s</dt>
          <dd>{numberBR(b.nearEnd)}</dd>
        </div>
        <div>
          <dt>Após o limite</dt>
          <dd>{numberBR(b.late)}</dd>
        </div>
        <div>
          <dt>Com saída cotada</dt>
          <dd>{b.tradable ? b.quoted + ' de ' + b.tradable : '—'}</dd>
        </div>
      </dl>
      {b.recent.length > 0 && (
        <div className="sp-rounds">
          <b>Últimas entradas com rodada confirmada</b>
          {b.recent.map((r, i) => (
            <div key={i}>
              <span>
                {label(r.name)} · {r.side}
                <small>{stamp(r.at, true)}</small>
                <small>btc-updown-5m-{r.round / 1000}</small>
              </span>
              <span>
                Atraso {sec(r.delay)}
                <small>{r.left <= 0 ? 'Prazo encerrado' : sec(r.left) + ' até o fim'}</small>
              </span>
              <span>{r.status}</span>
            </div>
          ))}
        </div>
      )}
      <small>
        Saída com preço positivo observado nos últimos cinco minutos entre as abertas com rodada em
        curso. Rodadas incertas ou vencidas na entrada ficam fora da comparação de listas.
      </small>
    </details>
  );
}
export function Duel({ column, capital }: { column: Column; capital: number }) {
  const c = column.duel;
  if (!c)
    return (
      <p className="sp-tip">
        A lista selecionada não tem ambos os grupos para {column.category}. Os resultados
        individuais seguem disponíveis.
      </p>
    );
  return (
    <section className="sp-duel">
      <div>
        <h3>{column.category} · comparação após o corte</h3>
        <small>
          {cash(capital)} por grupo · {c.common} {c.common === 1 ? 'perfil' : 'perfis'} em comum ·
          Mesma sequência de sinais
        </small>
      </div>
      <div className="sp-pair">
        {(
          [
            ['Especialistas', c.specialists],
            ['Top 20 geral', c.general],
          ] as const
        ).map(([label, v]) => (
          <div key={label}>
            <h4>
              {label}{' '}
              <small>
                {v.active} de {v.members} ativos
              </small>
            </h4>
            <strong className={tone(v.net)}>{v.closed ? signed(v.net) : '—'}</strong>
            <span>
              ROI {percent(v.net, v.cost)} · {v.closed} de {v.entries} encerradas
            </span>
            <small>
              Caixa {cash(v.cash)} · Taxas {cash(v.fees)} · Queda {cash(v.drawdown)}
            </small>
            <small>
              Descartes {v.rejected} · Sem livro válido {v.withoutBook}
            </small>
          </div>
        ))}
      </div>
      <small>
        Simulação com caixa compartilhado dentro de cada lista. Os resultados abaixo usam as bancas
        individuais originais.
      </small>
    </section>
  );
}
export function SpecialtyDetail({
  person,
  category,
  close,
}: {
  person: Player;
  category: string;
  close: () => void;
}) {
  const cell = person.cells.find((c) => c.category === category);
  const s = cell?.stats ?? person.total;
  const original = cell?.original ? category : '';
  return (
    <section className="sp-detail" aria-label="Ficha da especialidade">
      <div className="sp-line">
        <div>
          <h3>
            {label(person.name)} · {category || 'Geral do filtro'}
          </h3>
          <small>
            {sample(s)}
            {cell?.specialist ? ' · Especialista da lista fixa' : ''}
          </small>
        </div>
        <button type="button" onClick={close}>
          Fechar ficha
        </button>
      </div>
      <Metrics stats={s} />
      <dl className="sp-metrics">
        <div>
          <dt>Custo encerrado</dt>
          <dd>{cash(s.cost)}</dd>
        </div>
        <div>
          <dt>Maior queda</dt>
          <dd>{s.closed ? cash(s.drawdown) : '—'}</dd>
        </div>
        <div>
          <dt>Dias ativos</dt>
          <dd>{s.days}</dd>
        </div>
        <div>
          <dt>Dias positivos</dt>
          <dd>{s.days > s.pending ? s.profitable + ' de ' + (s.days - s.pending) : '—'}</dd>
        </div>
        <div>
          <dt>Eventos identificados</dt>
          <dd>{s.events}</dd>
        </div>
        <div>
          <dt>Maior evento</dt>
          <dd>{s.concentration === null ? '—' : percent(s.concentration, 1)}</dd>
        </div>
      </dl>
      <small>
        {s.pending} {s.pending === 1 ? 'dia' : 'dias'} em andamento ou com posições em aberto.{' '}
        {s.unlinked
          ? s.unlinked + ' entradas sem evento vinculado. Concentração indisponível.'
          : 'A concentração mede a parcela do custo no maior evento.'}
      </small>
      <Clock stats={s} />
      <a href={linkTo(person.wallet, original)}>
        Histórico da sessão{original ? ' · ' + original : ' · Todas as categorias'} →
      </a>
    </section>
  );
}
