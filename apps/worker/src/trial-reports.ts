import { createHash } from 'node:crypto';
import type { Database } from '@stakeframe/db';
import type { PickRow } from './polymarket-trial.js';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';
const step = 300000,
  hour = 3600000,
  day = 24 * hour;
const zone = 'America/Sao_Paulo';
const clock = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: zone,
});
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: zone });
const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const fmt = (x: number) => usd.format(x);
const short = (x: string, n = 35) => x.replace(/\s+/g, ' ').slice(0, n);
const pct = (x: number, y: number) =>
  y ? ((100 * x) / y).toFixed(2).replace('.', ',') + '%' : '—';
export function trialDigest(
  rows: PickRow[],
  start: number,
  end: number,
  kind: 'entry' | 'hourly' | 'daily',
  size: number,
  capital: number,
  open: number,
  gaps: number,
) {
  const incoming = rows.filter((r) => r.at! >= start && r.at! < end);
  if (kind === 'entry') {
    const lines = incoming.map((r) =>
      [
        clock.format(r.at!) + ' · ' + short(r.name) + ' · ' + r.category,
        short(r.market, 110) + ' · ' + short(r.side, 38),
        'Odd ' +
          r.odd!.toFixed(2).replace('.', ',') +
          ' · ' +
          fmt(r.stake!) +
          ' + taxa ' +
          fmt(r.entryFee ?? 0),
        ...(r.start
          ? [
              'Evento ' +
                date.format(Date.parse(r.start)) +
                ' ' +
                clock.format(Date.parse(r.start)) +
                ' BRT',
            ]
          : []),
      ].join('\n'),
    );
    const pages: string[] = [];
    const header =
      '🧪 SIMULAÇÃO · ' +
      incoming.length +
      ' entradas · ' +
      clock.format(start) +
      '–' +
      clock.format(end) +
      ' BRT';
    let current = header;
    for (const line of lines) {
      if (current.length + line.length > 3800) {
        pages.push(current);
        current = header;
      }
      current += '\n\n' + line;
    }
    if (lines.length) pages.push(current);
    return pages;
  }
  const daily = kind === 'daily';
  const settled = rows.filter(
    (r) => r.settled !== undefined && r.settled >= start && r.settled < end,
  );
  const sum = (list: PickRow[], value: (r: PickRow) => number) =>
    list.reduce((n, p) => n + value(p), 0);
  const net = sum(settled, (r) => r.pnl!),
    cost = sum(settled, (r) => r.stake! + (r.entryFee ?? 0));
  const fees =
    sum(incoming, (r) => r.entryFee ?? 0) + sum(settled, (r) => (r.fees ?? 0) - (r.entryFee ?? 0));
  function groups(key: (r: PickRow) => string) {
    const out = new Map<string, { name: string; count: number; net: number; cost: number }>();
    for (const r of settled) {
      const k = key(r);
      const item = out.get(k) ?? { name: k === r.wallet ? r.name : k, count: 0, net: 0, cost: 0 };
      item.count++;
      item.net += r.pnl!;
      item.cost += r.stake! + (r.entryFee ?? 0);
      out.set(k, item);
    }
    return [...out.values()].sort((a, b) => b.net - a.net);
  }
  const traders = groups((r) => r.wallet);
  const categories = groups((r) => r.category);
  const line = (g: (typeof traders)[number]) =>
    short(g.name, 26) + ' · ' + g.count + ' · ' + fmt(g.net) + ' · ROI ' + pct(g.net, g.cost);
  const wins = settled.filter((p) => p.pnl! > 0).length,
    losses = settled.filter((p) => p.pnl! < 0).length;
  const text = [
    '🧪 SIMULAÇÃO · ' + (daily ? 'Fechamento diário' : 'Resumo da hora'),
    date.format(start) + ' · ' + clock.format(start) + '–' + clock.format(end) + ' BRT',
    size.toLocaleString('pt-BR') + ' carteiras · ' + fmt(capital) + ' iniciais por tipster',
    'Entradas ' + incoming.length + ' · ' + fmt(sum(incoming, (r) => r.stake!)) + ' em stakes',
    'Tipsters com entradas ' +
      new Set(incoming.map((r) => r.wallet)).size +
      ' · Em aberto agora ' +
      open,
    'Encerradas ' +
      settled.length +
      ' · ' +
      wins +
      ' positivas · ' +
      losses +
      ' negativas · ' +
      (settled.length - wins - losses) +
      ' neutras',
    'Líquido das liquidações ' +
      fmt(net) +
      ' · ROI ' +
      pct(net, cost) +
      ' · Acerto ' +
      pct(wins, wins + losses),
    'Taxas de entrada e de vendas concluídas ' + fmt(fees) + ' · já descontadas',
    ...(gaps ? ['Coleta parcial · ' + gaps + ' janelas incompletas desde o início'] : []),
    ...(settled.length
      ? [
          '',
          'Tipster · encerradas · líquido · ROI',
          ...traders.slice(0, daily ? 10 : 3).map(line),
          ...(daily && traders.length > 10
            ? ['', 'Menores resultados', ...traders.slice(10).slice(-5).reverse().map(line)]
            : []),
          '',
          'Categorias',
          ...categories.slice(0, daily ? 20 : 5).map(line),
          ...categories
            .slice(daily ? 20 : 5)
            .filter((g) => g.name === 'Bitcoin · 5 min')
            .map(line),
        ]
      : []),
    'Resultado por encerramento, em dinheiro virtual. Amostras pequenas podem oscilar.',
  ].join('\n');
  return [text];
}
export async function sendTrialReports(
  db: Database,
  config: PolymarketTelegramConfig,
  prior: number,
  created: number,
  now: number,
  chatId: number,
  capital: number,
  size: number,
) {
  const uid = config.recipientUserId;
  const cursor = prior || Math.floor(created / step) * step;
  const end = cursor + step;
  if (end > now) return;
  const onHour = end % hour === 0,
    midnight = onHour && clock.format(end) === '00:00';
  const start = Math.max(created, end - (midnight ? day : onHour ? hour : step));
  const rows = await db.pool.query<{ data: PickRow }>(
    `select data from integration.polymarket_trial_pick where user_id=$1 and
 (opened_at>=to_timestamp($2::float8/1000) or settled_at>=to_timestamp($2::float8/1000)) order by opened_at,wallet,token`,
    [uid, start],
  );
  const summary = await db.pool.query<{ open: number; missed_windows: number }>(
    `select missed_windows,(select count(*)::int from integration.polymarket_trial_pick where user_id=$1 and stage='open') as open from integration.polymarket_trial where user_id=$1`,
    [uid],
  );
  const { open, missed_windows } = summary.rows[0]!;
  const notifications = [];
  for (const [kind, span] of [
    ['entry', step],
    ['hourly', hour],
    ['daily', day],
  ] as const) {
    if ((kind === 'hourly' && !onHour) || (kind === 'daily' && !midnight)) continue;
    const messages = trialDigest(
      rows.rows.map((r) => r.data),
      Math.max(end - span, created),
      end,
      kind,
      size,
      capital,
      open,
      missed_windows,
    );
    for (const [index, body] of messages.entries())
      notifications.push({
        kind,
        body,
        key: createHash('sha256')
          .update(['trial', created, end, kind, index].join(':'))
          .digest('hex'),
      });
  }
  await db.pool.query(
    `with advanced as (
 update integration.polymarket_trial set last_report=$3 where user_id=$1 and last_report=$2 and
 floor(extract(epoch from created_at)*1000)::bigint=$6 returning user_id)
 insert into integration.polymarket_paper_telegram_delivery(user_id,event_key,event_kind,chat_id,message_text,delivery_state)
 select user_id,m.key,m.kind,$4,m.body,'pending' from advanced cross join jsonb_to_recordset($5::jsonb) m(key text,kind text,body text)
 on conflict(user_id,event_key)do nothing`,
    [
      uid,
      prior,
      end,
      chatId && Number.isSafeInteger(chatId) ? chatId : config.chatId,
      JSON.stringify(notifications),
      created,
    ],
  );
}
