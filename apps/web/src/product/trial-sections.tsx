import { useTrialField } from './trial-navigation.js';
import { calendarTotals } from './trial-checks.js';
import { Categories } from './trial-insights.js';
import type { TrialReport } from '@stakeframe/shared';
import {
  cash,
  count,
  numberBR,
  percent,
  signed,
  stamp,
  tone,
  linkTo,
  groups,
  type Stat,
} from './trial-model.js';
import { shortTipster, odds } from './polymarket-paper-engine.js';
import { dateOf } from './central-model.js';

const routes: Record<string, string> = {
  '': 'Painel',
  overview: 'Painel',
  'central/painel': 'Painel',
  'central/apostas': 'Apostas',
  bets: 'Apostas',
  'central/acompanhar': 'Acompanhar',
  'central/banca': 'Banca',
  finance: 'Lançamentos',
  calendar: 'Calendário',
  'telegram-bilhetes': 'Bilhetes',
  'central/relatorio': 'Análises',
  analytics: 'Análises',
  'central/ranking': 'Ranking interno',
  'central/origens': 'Origens',
  'central/exposicao': 'Exposição',
  'central/conciliacao': 'Conciliação',
  'central/avisos': 'Avisos',
  'central/bot': 'Atividade do bot',
  'pm-bot-results': 'Resultados',
};
export function trialPage(route: string) {
  if (route === 'overview?mensal') return 'Análises';
  const key = route.split('?')[0]!;
  if (key.startsWith('bets/') || key === 'imports' || key === 'hedge') return 'Bilhetes';
  return Object.hasOwn(routes, key) ? routes[key] : undefined;
}
export function CalendarTrial({
  unit,
  data,
  value,
  month,
  change,
  set,
}: {
  data: TrialReport;
  unit: number;
  value: string;
  month: string;
  change: (m: string) => void;
  set: (v: string) => void;
}) {
  const today = dateOf(Date.now());
  const [units, setUnits] = useTrialField('units', false);
  const daily = (n: number) =>
    (n > 0 ? '+' : '') + odds.format(units && unit > 0 ? n / unit : n) + (units ? ' U' : '');

  const dates = new Map(data.days?.map((r) => [r.day, r]));
  const first = new Date(month + '-01T12:00:00Z');
  function move(by: number) {
    first.setUTCMonth(first.getUTCMonth() + by);
    change(first.toISOString().slice(0, 7));
    set('');
  }
  const length = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();

  const { net, entries, fallback, closed, fees } = calendarTotals(data, month);
  const schedule =
    data.scheduleCounts?.period === (value || month) ? data.scheduleCounts : undefined;
  const detail = value ? dates.get(value) : undefined;
  const elsewhere = (data.days ?? []).flatMap(({ day, otherMonths }) => {
    const entries = otherMonths?.find((o) => o.month === month)?.entries;
    return entries && !day.startsWith(month) ? [{ day, entries }] : [];
  });
  const moved = elsewhere.reduce((sum, r) => sum + r.entries, 0);
  return (
    <section className="tr-reconcile e9-calendar">
      <div className="tr-line">
        <div className="tr-title">
          <button type="button" aria-label="Mês anterior" onClick={() => move(-1)}>
            ‹
          </button>
          <h3>
            {first.toLocaleString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
          </h3>
          <button type="button" aria-label="Próximo mês" onClick={() => move(1)}>
            ›
          </button>
        </div>
        <span>
          {numberBR(entries)} entradas ·{' '}
          <b className={tone(net)}>{closed ? (units ? daily(net) : signed(net)) : '—'}</b>
        </span>
        <select
          aria-label="Unidade do resultado"
          value={units ? 'u' : 'usd'}
          onChange={(e) => setUnits(e.target.value === 'u')}
        >
          <option value="usd">Valor em US$</option>
          <option value="u" disabled={unit <= 0}>
            Unidades (U)
          </option>
        </select>
        <button
          type="button"
          onClick={() => {
            change(today.slice(0, 7));
            set(today);
          }}
        >
          Hoje
        </button>
      </div>
      <div className="e9-days">
        <span>
          Encerradas <b>{numberBR(closed)}</b>
        </span>
        <span>
          Abertas <b>{numberBR(entries - closed)}</b>
        </span>
        <span>
          Taxas <b>{cash(fees)}</b>
        </span>
      </div>
      <div className="tr-calendar">
        {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((w) => (
          <small key={w}>{w}</small>
        ))}
        {Array.from({ length }, (_, i) => {
          const day = month + '-' + String(i + 1).padStart(2, '0'),
            r = dates.get(day);
          return (
            <button
              key={day}
              data-tone={r?.closed ? tone(r.net) : ''}
              aria-label={
                day.split('-').reverse().join('/') +
                ' · ' +
                (r
                  ? numberBR(r.entries) +
                    ' entradas · ' +
                    (r.closed ? (units ? daily(r.net) : signed(r.net)) : 'Sem liquidações')
                  : 'Sem entradas')
              }
              aria-pressed={day === value}
              aria-current={day === today ? 'date' : undefined}
              type="button"
              style={i === 0 ? { gridColumnStart: first.getUTCDay() + 1 } : undefined}
              onClick={() => set(day === value ? '' : day)}
            >
              <span>{i + 1}</span>
              <b className={tone(r?.net ?? 0)}>
                {r?.closed ? (
                  <>
                    <span className="e9-full">{daily(r.net)}</span>
                    <span className="e9-short">
                      {(units && unit > 0 ? r.net / unit : r.net).toLocaleString('pt-BR', {
                        notation: 'compact',
                        maximumFractionDigits: 1,
                        signDisplay: 'exceptZero',
                      })}
                    </span>
                  </>
                ) : (
                  '—'
                )}
              </b>
              <small>{r ? numberBR(r.entries) : ' '}</small>
            </button>
          );
        })}
      </div>
      <small>
        Resultado {units ? 'em unidades de ' + cash(unit) : 'em US$'} por data do evento ·
        quantidade de entradas.{' '}
        {!schedule &&
          fallback > 0 &&
          (fallback === 1
            ? '1 sem data de evento usa a data da entrada. '
            : numberBR(fallback) + ' sem data de evento usam a data da entrada. ')}
        Horário de Brasília.
      </small>
      {schedule && (value ? detail?.entries : entries) ? (
        <section className="e9-schedule" aria-label="Horários dos eventos">
          <strong>Horários {value ? 'do dia' : 'do mês'}</strong>
          <span>
            Confirmados <b>{numberBR(schedule.confirmed)}</b>
          </span>
          <span>
            Sem horário fixo <b>{numberBR(schedule.flexible)}</b>
          </span>
          <span>
            A confirmar <b>{numberBR(schedule.pending)}</b>
          </span>
          {schedule.conflict > 0 && (
            <span>
              Dados divergentes <b>{numberBR(schedule.conflict)}</b>
            </span>
          )}
          {schedule.unavailable > 0 && (
            <span>
              Consulta indisponível <b>{numberBR(schedule.unavailable)}</b>
            </span>
          )}
          {schedule.flexible + schedule.pending + schedule.conflict + schedule.unavailable > 0 && (
            <small>
              Sem horário confirmado, vale a data da entrada. Quando a Polymarket informar o início,
              o resultado passa para o dia do evento.
            </small>
          )}
        </section>
      ) : null}
      {!value && moved > 0 && (
        <details className="tr-calendar-dates">
          <summary>
            {numberBR(moved)}{' '}
            {moved === 1 ? 'entrada deste mês aparece' : 'entradas deste mês aparecem'} em outro mês
          </summary>
          <small>
            O calendário usa o início do evento informado pela Polymarket. Abra a data para conferir
            as entradas do dia.
          </small>
          <div>
            {elsewhere.map(({ day, entries }) => (
              <button
                type="button"
                key={day}
                onClick={() => {
                  change(day.slice(0, 7));
                  set(day);
                }}
              >
                {day.split('-').reverse().join('/')} · {numberBR(entries)}{' '}
                {entries === 1 ? 'entrada' : 'entradas'}
              </button>
            ))}
          </div>
        </details>
      )}
      {value && (
        <div className="tr-line e9-day">
          <span>
            Resultado do dia{' '}
            <b className={tone(detail?.net ?? 0)}>
              {detail?.closed ? (units ? daily(detail.net) : signed(detail.net)) : '—'}
            </b>{' '}
            · Taxas {cash(detail?.fees ?? 0)}
          </span>
          <button onClick={() => set('')} type="button">
            Limpar dia {value.split('-').reverse().join('/')} ×
          </button>
        </div>
      )}
    </section>
  );
}

export function TrialSection({
  section,
  data,
  stats,
  capital,
  category,
  choose,
}: {
  choose: (c: string) => void;
  section: string;
  data: TrialReport;
  stats: Stat;
  capital: number;
  category: string;
}) {
  const results = data.results;
  const total = capital * data.total;
  const free = data.bank?.free ?? total + results.reduce((s, r) => s + r.cash - capital, 0);
  if (section === 'Bilhetes')
    return (
      <section className="tr-reconcile">
        <h3>Bilhetes simulados</h3>
        <small>
          Aqui aparecem as seleções do bot. Os bilhetes importados pelo Telegram e a edição das
          apostas das outras casas ficam na visão Real.
        </small>
      </section>
    );
  if (section === 'Lançamentos')
    return (
      <section className="tr-reconcile">
        <h3>Movimentos das bancas virtuais</h3>
        <small>
          Abra uma entrada para consultar a compra, as taxas e os créditos de saída. Depósitos e
          saques pertencem à visão Real.
        </small>
      </section>
    );
  if (section === 'Análises') return <Categories data={data} category={category} choose={choose} />;
  if (section === 'Banca')
    return (
      <section className="tr-reconcile">
        <div className="tr-line">
          <h3>Bancas virtuais independentes</h3>
          <a href="#pm-bot-results?lab=run">Simular banca compartilhada →</a>
        </div>
        <small>
          Saldo global em US$ · todas as categorias. Cada perfil parte de {cash(capital)}. A banca
          compartilhada é um cenário à parte.
        </small>
        <div className="tr-formula">
          <span>
            Capital inicial somado<b>{cash(total)}</b>
          </span>
          <i>·</i>
          <span>
            Saldo livre somado<b>{cash(free)}</b>
          </span>
          <i>·</i>
          <span>
            Menor saldo livre
            <b>{cash(data.bank?.min ?? Math.min(capital, ...results.map((r) => r.cash)))}</b>
          </span>
        </div>
        <div className="tr-line">
          <span>Patrimônio estimado após venda integral</span>
          <b>
            {data.bank?.open != null &&
            data.bank.open === data.bank.priced &&
            data.bank.proceeds != null
              ? cash(free + (data.bank.proceeds ?? 0))
              : 'Cotação parcial'}
          </b>
        </div>
        <small>
          Livro de até 5 min · {data.bank?.priced ?? 0} de {data.bank?.open ?? stats.open} abertas
          com saída integral simulável, após taxas. Sem cotação completa o total fica pendente.
        </small>
        <small>
          {numberBR(data.total)} bancas. Os saldos já incluem as saídas parciais. Cada tipster só
          usa a própria banca.
        </small>
      </section>
    );
  if (section === 'Conciliação' || section === 'Avisos')
    return (
      <section className="tr-reconcile">
        <h3>{section} · ciclos e liquidações</h3>
        <div className="tr-formula">
          <span>
            Lacunas detectadas<b>{data.gaps}</b>
          </span>
          <i>·</i>
          <span>
            Em avaliação<b>{data.queued}</b>
          </span>
          <i>·</i>
          <span>
            Resultado na curva<b>{cash((data.curve ?? []).reduce((v, r) => v + r.net, 0))}</b>
          </span>
        </div>
        <small>
          Confira o cálculo de cada entrada encerrada no extrato. Último ciclo{' '}
          {data.seen ? stamp(Date.parse(data.seen), true) : 'pendente'}.
        </small>
      </section>
    );
  if (section === 'Origens') {
    const memberships = new Map(data.members?.map((m) => [m.wallet, m.groups]));
    return (
      <section className="tr-reconcile">
        <h3>Desempenho por grupo</h3>
        {Object.entries(groups).map(([g, label]) => {
          const rows = results.filter((r) => memberships.get(r.wallet)?.includes(g));
          const net = rows.reduce((s, r) => s + r.net, 0);
          return (
            <div className="tr-segment" key={g}>
              <b>{label}</b>
              <span>{rows.length} tipsters</span>
              <span>{rows.reduce((v, r) => v + count(r), 0)} entradas</span>
              <b className={tone(net)}>{signed(net)}</b>
            </div>
          );
        })}
        <small>
          Uma carteira pode aparecer em vários grupos. Os totais gerais contam cada carteira uma
          vez.
        </small>
      </section>
    );
  }
  if (section === 'Exposição')
    return (
      <section className="tr-reconcile">
        <h3>Maiores custos em aberto</h3>
        {results
          .filter((r) => r.open)
          .sort((a, b) => (b.exposure ?? 0) - (a.exposure ?? 0))
          .slice(0, 10)
          .map((r) => (
            <div className="tr-segment" key={r.wallet}>
              <a href={linkTo(r.wallet, category)}>{shortTipster(r.name)}</a>
              <span>{r.open} abertas</span>
              <span>{percent(r.exposure ?? 0, stats.exposure ?? 0)}</span>
              <b>{cash(r.exposure ?? 0)}</b>
            </div>
          ))}
        {!stats.open && <small>Sem posições abertas.</small>}
      </section>
    );
  return null;
}
export function Decisions({ data, category }: { data: TrialReport; category: string }) {
  const names = new Map(data.members?.map((m) => [m.wallet, m.name]));
  const labels = {
    queued: 'Em avaliação',
    skipped: 'Não executada',
    entered: 'Simulada',
    repeat: 'Repetição',
  };
  return (
    <div className="tr-entries">
      <p>
        Compras detectadas dentro da faixa de odds. Uma repetição da mesma seleção não cria outra
        posição. Antes do registro de decisões, só estão disponíveis as entradas e filas
        preservadas.
      </p>
      {data.signals?.map((s) => (
        <div key={s.wallet + s.token + s.id} className="tr-wait">
          <span title={'Sinal ' + s.id + ' · Seleção ' + s.token}>
            {s.market} <b>· {s.side}</b>
            <small>
              {stamp(s.signal, true)} · {s.category} ·{' '}
              <a href={linkTo(s.wallet, category)}>
                {shortTipster(names.get(s.wallet) ?? s.wallet)}
              </a>
            </small>
          </span>
          <span>
            Odd {odds.format(1 / s.price)}
            <small>{s.odd ? 'Entrada ' + odds.format(s.odd) : 'Sinal'}</small>
          </span>
          <span>
            {labels[s.stage]}
            <small>
              {s.recovered ? 'Sinal recuperado · ' : ''}
              {s.legacy
                ? s.reason || s.at
                  ? 'Registro recuperado · '
                  : 'Registro recuperado'
                : ''}
              {s.seen
                ? 'Coleta ' + stamp(s.seen, true) + ' · ' + (s.attempts ?? 0) + ' avaliações · '
                : ''}
              {s.reason ??
                (s.at ? 'Espera de ' + odds.format((s.at - s.signal) / 1000) + ' s' : '')}
            </small>
          </span>
        </div>
      ))}
      {!data.signals?.length && <div className="tr-blank">Nenhum sinal neste recorte.</div>}
    </div>
  );
}
