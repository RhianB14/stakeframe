import { useState } from 'react';
import { hourlyGrid, hours, bands } from './central-telemetry.js';
import { by, format, pct, totals, type Entry } from './central-model.js';
import { Delta, Export, Performance, short, type Context } from './central-ui.js';

const dimensions = {
  sport: 'Esporte',
  league: 'Campeonato',
  name: 'Tipster',
  source: 'Origem',
  house: 'Casa',
  odd: 'Faixa de odd',
  day: 'Dia do jogo',
  outcome: 'Resultado',
};
type Dimension = keyof typeof dimensions;
export function bucket(row: Entry, field: Dimension) {
  if (field === 'odd') {
    if (row.odd == null) return 'Sem odd';
    return row.odd < 1.5
      ? 'Abaixo de 1,50'
      : row.odd < 2
        ? '1,50 a < 2,00'
        : row.odd < 3
          ? '2,00 a < 3,00'
          : '3,00 ou mais';
  }
  if (field === 'outcome')
    return row.open
      ? 'Aberta'
      : row.residual
        ? 'Saldo residual'
        : row.net === null
          ? 'Sem resultado'
          : row.net > 0
            ? 'Ganho'
            : row.net < 0
              ? 'Perda'
              : 'Empate';
  if (field === 'day') return row.day.split('-').reverse().join('/') || 'Sem data';
  return row[field] || 'Sem informação';
}

const compactMoney = new Intl.NumberFormat('pt-BR', {
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
  notation: 'compact',
});
function Hourly({
  rows,
  coin,
  open,
  sport,
}: Pick<Context, 'rows' | 'coin' | 'open'> & { sport: string | undefined }) {
  const { cells, included } = hourlyGrid(rows);
  return (
    <details className="sf-hourly">
      <summary>Resultado por horário e odd · {sport || 'Todos os esportes'}</summary>
      <small>
        {included} de {rows.length} entradas · Somente encerradas com resultado, odd e horário do
        jogo em Brasília · {coin}
      </small>
      {included > 0 && (
        <>
          <div className="sf-heat">
            <span>Hora</span>
            {bands.map((b) => (
              <small key={b}>{b}</small>
            ))}
          </div>
          {cells.map((line, i) => (
            <div className="sf-heat" key={hours[i]}>
              <small>{hours[i]}</small>
              {line.map((items, j) => {
                if (!items.length) return <span key={j}>—</span>;
                const net = items.reduce((s, item) => s + item.net!, 0);
                const label = hours[i] + ' · Odd ' + bands[j];
                const description =
                  label + ' · ' + format(net, coin) + ' · ' + items.length + ' entradas';
                return (
                  <button
                    type="button"
                    key={j}
                    title={description}
                    aria-label={description}
                    onClick={() => open(label, items)}
                    data-result={net > 0 ? 'up' : net < 0 ? 'down' : 'flat'}
                  >
                    {compactMoney.format(net)}
                    <small>
                      {items.length} {items.length === 1 ? 'entrada' : 'entradas'}
                    </small>
                  </button>
                );
              })}
            </div>
          ))}
        </>
      )}
    </details>
  );
}
const fields = Object.keys(dimensions) as Dimension[];
export function Insights({
  rows,
  coin,
  open,
}: {
  rows: Entry[];
  coin: Context['coin'];
  open: Context['open'];
}) {
  const [field, split] = useState<Dimension>('sport');
  const [filters, change] = useState<Partial<Record<Dimension, string>>>({});
  const [limit, expand] = useState(8);
  const [order, sort] = useState('net');
  const match = (r: Entry) => fields.every((k) => !filters[k] || bucket(r, k) === filters[k]);
  const list = rows.filter(match);
  const total = totals(list);
  const groups = by(list, (r) => bucket(r, field))
    .map(([key, items]) => ({ key, items, s: totals(items) }))
    .sort((a, b) =>
      order === 'risk'
        ? b.s.dip - a.s.dip
        : order === 'count'
          ? b.items.length - a.items.length
          : order === 'loss'
            ? a.s.net - b.s.net
            : b.s.net - a.s.net,
    );
  const max = Math.max(0.01, ...groups.map((g) => Math.abs(g.s.net)));
  return (
    <section className="sf-breakdown">
      <div className="sf-line">
        <div>
          <h2>De onde veio o resultado?</h2>
          <small>Período A · Data do jogo · {coin}</small>
        </div>
        <div className="sf-tools">
          <select
            aria-label="Agrupar por"
            value={field}
            onChange={(e) => {
              split(e.target.value as Dimension);
              expand(8);
            }}
          >
            {fields.map((f) => (
              <option key={f} value={f}>
                {dimensions[f]}
              </option>
            ))}
          </select>
          <select
            aria-label="Ordem dos resultados"
            value={order}
            onChange={(e) => sort(e.target.value)}
          >
            <option value="net">Maior resultado</option>
            <option value="loss">Menor resultado</option>
            <option value="risk">Maior queda</option>
            <option value="count">Mais entradas</option>
          </select>
        </div>
      </div>
      <div className="sf-tools sf-insight-filters">
        {fields
          .filter((k) => k !== 'day')
          .map((k) => {
            const options = [...new Set(rows.map((r) => bucket(r, k)).concat(filters[k] ?? ''))]
              .filter(Boolean)
              .sort((a, b) => a.localeCompare(b, 'pt-BR'));
            if (options.length < 2 && !filters[k]) return null;
            return (
              <select
                key={k}
                aria-label={'Filtrar por ' + dimensions[k]}
                value={filters[k] ?? ''}
                onChange={(e) => {
                  change({ ...filters, [k]: e.target.value });
                  expand(8);
                }}
              >
                <option value="">{dimensions[k]} · Todos</option>
                {options.map((x) => (
                  <option value={x} key={x}>
                    {short(x)}
                  </option>
                ))}
              </select>
            );
          })}
        {Object.values(filters).some(Boolean) && (
          <button onClick={() => change({})}>Limpar recorte</button>
        )}
      </div>
      {!list.length ? (
        <p>Nenhuma entrada neste recorte.</p>
      ) : (
        <>
          <Performance rows={list} coin={coin} />
          <small>
            Volume {total.missing ? 'parcial ' : ''}
            {format(total.volume, coin)} · Maior queda {format(total.dip, coin)} · Maior sequência
            de perdas {total.lossRun}
            {total.fees && ' · Taxas conhecidas ' + format(total.fees.total, coin)}
          </small>
          <Hourly rows={list} coin={coin} open={open} sport={filters.sport} />
          <div className="sf-breakdown-list">
            {groups.slice(0, limit).map(({ key, items, s }) => (
              <button
                key={key}
                title={key}
                onClick={() => open(dimensions[field] + ' · ' + short(key), items)}
              >
                <span>
                  {short(key)}
                  <small>
                    {items.length} entradas · {s.open} abertas
                  </small>
                </span>
                <span>
                  <small>ROI</small>
                  {pct(s.roi)}
                </span>
                <span>
                  <small>Maior queda</small>
                  {format(s.dip, coin)}
                </span>
                <span>
                  <Delta v={s.net} coin={coin} />
                  <span className="sf-relative-bar" aria-hidden="true">
                    <i
                      style={{
                        width: (Math.abs(s.net) / max) * 100 + '%',
                        background:
                          s.net < 0 ? 'var(--sf-red, #ed666d)' : 'var(--sf-green, #20c799)',
                      }}
                    />
                  </span>
                </span>
              </button>
            ))}
          </div>
          <div className="sf-line">
            {limit < groups.length && (
              <button onClick={() => expand(limit + 20)}>
                Mostrar mais · {groups.length - limit}
              </button>
            )}
            <Export rows={list} coin={coin} />
          </div>
        </>
      )}
      <small>
        A queda mede a maior perda desde um pico de resultado realizado, pela data dos jogos. Os
        filtros acima afetam apenas este recorte.
      </small>
    </section>
  );
}
