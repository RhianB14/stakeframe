import { useId, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  botPositionHref,
  positionBalance,
  type CentralPreferences,
  type Workspace,
} from '@stakeframe/shared';
import { PositionTimeline } from './polymarket-position-timeline.js';
import {
  entryStatus,
  dateOf,
  format,
  pct,
  stamp,
  totals,
  type Entry,
  type Currency,
} from './central-model.js';
import type { CentralData } from './central-data.js';
export type RowSelection = (rows: Entry[]) => Entry[];
export type SheetNote = string | ((ctx: Context, workspace: Workspace) => string);
export type Open = (name: string, rows: Entry[] | RowSelection, note?: SheetNote) => void;
export type Save = (patch: CentralPreferences) => void;
export type Context = {
  rows: Entry[];
  coin: Currency;
  today: string;
  data: CentralData;
  open: Open;
  detail: (r: Entry) => void;
  prefs: CentralPreferences;
  save: Save;
};
export const short = (s: string) =>
  /^0x[\da-f]{40}/i.test(s) ? s.slice(0, 8) + '…' + s.slice(38, 42) : s;
export const eventLabel = (r: Entry) =>
  r.time
    ? stamp(r.time)
    : !r.day && r.pm && /\bMVP\b/i.test(r.pm.market)
      ? 'Prêmio sem horário de jogo'
      : dayName(r.day);
export const dayName = (s: string) => (s ? s.split('-').reverse().join('/') : 'Sem data');
export function Delta({ v, coin }: { v: number | null; coin: Currency }) {
  return (
    <span className={v != null && Math.abs(v) >= 0.005 ? (v < 0 ? 'sf-loss' : 'sf-gain') : ''}>
      {v != null && v >= 0.005 ? '+' : ''}
      {format(v, coin)}
    </span>
  );
}
export function Badge({ name }: { name: string }) {
  const hue = Array.from(name).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 215);
  return (
    <i className="sf-avatar" aria-hidden data-tint={hue % 5}>
      {name.replace(/^0x/i, '').slice(0, 2).toUpperCase()}
    </i>
  );
}
export function ActionIcon({ action }: { action: 'view' | 'edit' | 'trash' | 'undo' }) {
  const paths = {
    view: 'M2 12 Q12 -2 22 12 Q12 26 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    edit: 'M4 16 17 3 21 7 8 20 3 21Z M14 6 18 10',
    trash: 'M3 6H21 M9 6V3H15V6 M6 6L7 21H17L18 6 M10 10V17 M14 10V17',
    undo: 'M4 10H15A5 5 0 0 1 15 20H9 M10 4 4 10 10 16',
  };
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={paths[action]} />
    </svg>
  );
}
export function Chart({ series, label }: { series: number[]; label: string }) {
  const shade = useId();
  if (series.length < 2) return <p>Sem resultados neste período.</p>;
  let lo = series[0]!,
    hi = lo;
  for (const n of series) {
    lo = Math.min(n, lo);
    hi = Math.max(n, hi);
  }
  const d = series
    .map(
      (n, i) =>
        (i ? 'L' : 'M') +
        ((i * 600) / (series.length - 1)).toFixed(2) +
        ' ' +
        (hi === lo ? 70 : 134 - (126 * (n - lo)) / (hi - lo)).toFixed(2),
    )
    .join('');
  return (
    <svg
      className="sf-chart"
      role="img"
      aria-label={label}
      viewBox="0 0 600 140"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={shade} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M0 36H600M0 70H600M0 104H600"
        stroke="currentColor"
        opacity=".22"
        strokeDasharray="4 5"
      />
      <path d={d + ' L600 140H0Z'} fill={'url(#' + shade + ')'} />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function Sheet({
  title,
  close,
  children,
  big = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  big?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      className={'sf-sheet sf-ui' + (big ? ' sf-large' : '')}
      ref={ref}
      onCancel={close}
      aria-label={title}
    >
      <div className="sf-line">
        <h2>{title}</h2>
        <button type="button" onClick={close} aria-label="Fechar">
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Summary({
  rows,
  coin,
  open,
  selectRows,
}: {
  rows: Entry[];
  coin: Currency;
  open: Open;
  selectRows?: RowSelection;
}) {
  const s = totals(rows);
  const tiles: [string, ReactNode, RowSelection][] = [
    ['Volume', format(s.volume, coin), (all) => all],
    [
      s.residual ? 'Custo restante' : 'Em aberto',
      format(s.held, coin),
      (all) => all.filter((x) => x.open || !!x.held),
    ],
    ['Realizado', <Delta coin={coin} v={s.net} />, (all) => totals(all).used],
    ['Taxas incluídas', format(s.fees?.total, coin), (all) => all],
  ];
  return (
    <div className="sf-tiles">
      {tiles.map(([name, value, subset]) => (
        <button
          key={name}
          onClick={() =>
            open(
              name,
              selectRows ? (all) => subset(selectRows(all)) : subset(rows),
              'Valores na moeda de origem. Taxas conhecidas já estão descontadas.',
            )
          }
        >
          <small>{name}</small>
          <strong>{value}</strong>
        </button>
      ))}
    </div>
  );
}
export function List({ rows, detail }: { rows: Entry[]; detail: (r: Entry) => void }) {
  const [count, setCount] = useState(15);
  return (
    <div>
      {rows.slice(0, count).map((r) => (
        <button key={r.id} className="sf-entry" onClick={() => detail(r)}>
          <Badge name={r.name} />
          <span>
            {r.event} · {r.choice}
            <small>
              {short(r.name)} · {dayName(r.day)} · {r.house}
            </small>
          </span>
          <span>
            {format(r.cost, r.coin)}
            <small>{r.net == null ? 'Em aberto' : <Delta coin={r.coin} v={r.net} />}</small>
          </span>
        </button>
      ))}
      {!rows.length && <p>Nenhum registro neste recorte.</p>}
      {count < rows.length && <button onClick={() => setCount(count + 30)}>Ver mais</button>}
    </div>
  );
}
export function Detail({
  row: r,
  data,
  archive,
}: {
  row: Entry;
  data: CentralData;
  archive: (r: Entry) => void;
}) {
  const quote = r.pm ? data.portfolio.data?.marks.get(r.pm.token)?.currentPrice : null;
  return (
    <>
      <h3>
        {r.event} · {r.choice}
      </h3>
      <p>
        {r.house} · {r.source} · {short(r.name)}
        {r.funding &&
          ' · ' +
            {
              cash: 'Dinheiro real',
              promo: 'Freebet',
              hybrid: 'Híbrida',
              unknown: 'Crédito a conferir',
            }[r.funding]}
      </p>
      <dl>
        {[
          ['Jogo', eventLabel(r)],
          ['Entrada', stamp(r.entered)],
          ['Valor', format(r.cost, r.coin)],
          [
            'Odd de entrada',
            r.odd?.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 }),
          ],
          ['Custo restante', format(r.held, r.coin)],
          ['Taxas', format(r.fee, r.coin)],
          ['Realizado', format(r.net, r.coin)],
          ['Situação', r.open ? 'Em aberto' : entryStatus(r)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v ?? '—'}</dd>
          </div>
        ))}
      </dl>
      {quote != null && r.pm && r.open && (
        <p>
          Variação estimada a mercado ·{' '}
          {format(quote * positionBalance(r.pm).remaining - (r.held ?? 0))}
        </p>
      )}
      <div className="sf-tools">
        <a className="sf-primary" href={r.pm ? botPositionHref(r.id) : '#bets/' + r.id}>
          {r.pm ? 'Abrir aposta e editar' : 'Ver bilhete'}
        </a>
        {r.bet && <a href={'#bets/edit/' + r.id}>Editar</a>}
        {r.pm?.wallet ? (
          <a href={'#central/tipsters?wallet=' + encodeURIComponent(r.pm.wallet)}>Ver tipster</a>
        ) : r.bet?.tipsterId ? (
          <a href={'#central/tipsters?id=' + encodeURIComponent(r.bet.tipsterId)}>Ver tipster</a>
        ) : null}
        <button onClick={() => archive(r)}>
          {r.archived ? 'Restaurar' : 'Mover para lixeira'}
        </button>
      </div>
      {r.pm ? (
        <PositionTimeline row={r.pm} />
      ) : (
        <>
          {r.bet?.selections.map((s, i) => (
            <p key={i}>
              {s.event} · {s.selection} ·{' '}
              {s.eventAt ? stamp(Date.parse(s.eventAt)) : (s.eventDate ?? 'Sem data')}
            </p>
          ))}
          <p>
            Registro em {r.bet && stamp(Date.parse(r.bet.createdAt))} · Retorno{' '}
            {format(Number(r.bet?.returnAmount), r.coin)}
          </p>
        </>
      )}
    </>
  );
}
export function ChartCard({
  rows,
  base,
  variation,
  coin,
}: {
  rows: Entry[];
  base: number | null;
  variation: number | null;
  coin: Currency;
}) {
  const [expanded, setExpanded] = useState(false),
    [wealth, setWealth] = useState(false);
  const s = totals(rows);
  const adjusted = wealth && base != null && variation != null;
  const points = adjusted
    ? [...s.series.map((n) => n + base!), base! + s.net + variation!]
    : s.series;
  const high = points.reduce((a, n) => Math.max(a, n), points[0]!);
  const current = points.at(-1)!;
  const label = adjusted ? 'Patrimônio sem aportes e saques' : 'Resultado realizado';
  const body = (
    <>
      <div className="sf-line">
        <div className="sf-tabs">
          <button onClick={() => setWealth(false)} aria-pressed={!adjusted}>
            Realizado
          </button>
          {base !== null && variation !== null && (
            <button onClick={() => setWealth(true)} aria-pressed={adjusted}>
              Patrimônio
            </button>
          )}
        </div>
        {!expanded && <button onClick={() => setExpanded(true)}>Ampliar ↗</button>}
      </div>
      <h3>{label}</h3>
      <strong className="sf-money">{format(current, coin)}</strong>
      <Chart series={points} label={label} />
      <small>
        Pico {format(high, coin)} · Desde o pico {format(current - high, coin)}
      </small>
      <small>
        {adjusted
          ? 'Saldo inicial e resultados. Só o último ponto inclui a variação da carteira.'
          : 'Pela data do evento. Entradas sem data aparecem no fim.'}
      </small>
    </>
  );
  return (
    <section className="sf-curve">
      {body}
      {expanded && (
        <Sheet big title={label} close={() => setExpanded(false)}>
          {body}
        </Sheet>
      )}
    </section>
  );
}
export function downloadReport(rows: Entry[], coin: Currency) {
  const xml = (s: string) =>
    Array.from(s)
      .filter((c) => c >= ' ' || c === '\n' || c === '\t' || c === '\r')
      .join('')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  const lines = [
    [
      'Data do jogo',
      'Entrada',
      'Evento',
      'Seleção',
      'Casa',
      'Tipster',
      'Origem',
      'Moeda',
      'Valor',
      'Odd',
      'Em aberto',
      'Resultado',
      'Taxas',
      'Estado',
    ],
    ...rows.map((r) => [
      r.day,
      stamp(r.entered),
      r.event,
      r.choice,
      r.house,
      r.name,
      r.source,
      r.coin,
      r.cost,
      r.odd,
      r.held,
      r.net,
      r.fee,
      entryStatus(r),
    ]),
  ];
  const file =
    '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="StakeFrame"><Table>' +
    lines
      .map(
        (line) =>
          '<Row>' +
          line
            .map(
              (v) =>
                '<Cell><Data ss:Type="' +
                (typeof v === 'number' ? 'Number' : 'String') +
                '">' +
                xml(String(v ?? '')) +
                '</Data></Cell>',
            )
            .join('') +
          '</Row>',
      )
      .join('') +
    '</Table></Worksheet></Workbook>';
  const link = document.createElement('a');
  link.download = 'stakeframe-' + coin + '-' + dateOf(Date.now()) + '.xml';
  link.href = URL.createObjectURL(new Blob([file], { type: 'application/xml;charset=utf-8' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
function printReport(rows: Entry[], coin: Currency) {
  const output = document.createElement('article');
  output.className = 'sf-print-report';
  const title = document.createElement('h1');
  title.textContent = 'StakeFrame · ' + coin + ' · ' + rows.length + ' entradas';
  const subtotal = document.createElement('p');
  const s = totals(rows);
  subtotal.textContent =
    'Volume ' +
    format(s.volume, coin) +
    ' · Realizado ' +
    format(s.net, coin) +
    ' · Taxas conhecidas ' +
    format(s.fees?.total, coin);
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const text of [
    'Dia do jogo',
    'Evento e seleção',
    'Casa e origem',
    'Tipster',
    'Valor',
    'Odd',
    'Resultado',
  ])
    head.insertCell().textContent = text;
  const body = table.createTBody();
  for (const r of rows) {
    const tr = body.insertRow();
    for (const value of [
      dayName(r.day),
      r.event + ' · ' + r.choice,
      r.house + ' · ' + r.source,
      r.name,
      format(r.cost, coin),
      r.odd?.toFixed(2) ?? '—',
      r.net === null ? 'Em aberto' : format(r.net, coin),
    ])
      tr.insertCell().textContent = value;
  }
  output.append(title, subtotal, table);
  document.body.append(output);
  try {
    window.print();
  } finally {
    output.remove();
  }
}
export function Export({ rows, coin }: { rows: Entry[]; coin: Currency }) {
  return (
    <div className="sf-tools sf-noprint">
      <button onClick={() => downloadReport(rows, coin)}>Excel · XML</button>
      <button onClick={() => printReport(rows, coin)}>Imprimir / PDF</button>
    </div>
  );
}
export function Performance({ rows, coin }: { rows: Entry[]; coin: Currency }) {
  const s = totals(rows);
  return (
    <p>
      {rows.length} entradas · {s.open} abertas · {rows.length - s.open - s.residual} encerradas{' '}
      {s.residual > 0 && '· ' + s.residual + ' com saldo residual '}· ROI {pct(s.roi)} · Acerto{' '}
      {pct(s.hit)}
      {s.missing ? ' · Valores incompletos' : ''}
      {s.fees?.pending ? ' · Taxas parciais' : ''} · {format(s.net, coin)} realizados
    </p>
  );
}
