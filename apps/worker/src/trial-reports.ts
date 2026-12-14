import { createHash } from 'node:crypto';
import type { Database } from '@stakeframe/db';
import type { PickRow, Rules } from './polymarket-trial.js';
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
  context?: {
    url: string;
    queued: number;
    skipped: number;
    eventNet?: number;
    eventCount?: number;
    rulesText?: string;
    selection?: {
      date: string;
      version: number;
      captured: number;
      selected: string[];
      old: string[];
      url: string;
    };
    reason?: string;
  },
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
      ' BRT' +
      (context
        ? '\nFila ' +
          context.queued +
          ' · Descartes no período ' +
          context.skipped +
          (context.reason ? '\nPrincipal motivo · ' + short(context.reason, 70) : '') +
          '\n' +
          context.url
        : '');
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
  const observed = incoming.filter((r) => r.price > 0 && r.odd && r.stake && r.signal);
  const drift = sum(
    observed,
    (r) => 100 * ((r.stake! + (r.entryFee ?? 0)) / (r.stake! * r.odd!) - r.price),
  );
  const latencies = observed.map((r) => (r.at! - r.signal) / 1000).sort((a, b) => a - b);
  const concentration = new Map<string, number>();
  for (const r of incoming) concentration.set(r.token, (concentration.get(r.token) ?? 0) + 1);
  const carry = settled.filter((r) => r.at !== undefined && r.at < start);
  const known = settled.every((r) => r.fees !== undefined && r.entryFee !== undefined);
  const closedFees = sum(settled, (r) => r.fees ?? 0);
  const byEvent = new Map<string, number>();
  for (const r of incoming) {
    const key = r.slug
      ?.trim()
      .toLowerCase()
      .replace(/-more-markets$/, '');
    if (key) byEvent.set(key, (byEvent.get(key) ?? 0) + 1);
  }
  const largest = [...byEvent].sort((a, b) => b[1] - a[1])[0];
  const cohort = context?.selection;
  const groupLine = (name: string, wallets: string[]) => {
    const members = new Set(wallets.slice(0, 20));
    const accepts = (p: PickRow) =>
      members.has(p.wallet) &&
      !!cohort &&
      p.signal >= cohort.captured &&
      p.at !== undefined &&
      p.at >= cohort.captured;
    const held = settled.filter(accepts);
    const entered = incoming.filter(accepts).length;
    return (
      name +
      ' (' +
      members.size +
      ') · ' +
      entered +
      (entered === 1 ? ' entrada · ' : ' entradas · ') +
      held.length +
      (held.length === 1 ? ' encerrada · ' : ' encerradas · ') +
      fmt(sum(held, (p) => p.pnl!))
    );
  };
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
    ...(settled.length
      ? [
          known
            ? 'Bruto das encerradas ' + fmt(net + closedFees) + ' · Taxas ' + fmt(closedFees)
            : 'Taxas incompletas nas encerradas',
          'Entradas anteriores encerradas agora · ' +
            carry.length +
            ' · ' +
            fmt(sum(carry, (r) => r.pnl!)),
        ]
      : []),
    ...(largest
      ? [
          'Maior concentração por evento · ' +
            largest[1] +
            ' de ' +
            incoming.length +
            ' entradas · ' +
            short(largest[0], 64),
        ]
      : []),
    'Líquido das liquidações ' +
      fmt(net) +
      ' · ROI ' +
      pct(net, cost) +
      ' · Acerto ' +
      pct(wins, wins + losses),
    ...(observed.length
      ? [
          'Custo extra médio por cota com taxa ' +
            (drift / observed.length).toFixed(3).replace('.', ',') +
            '¢ · ' +
            observed.length +
            ' amostras',
          'Atraso de até ' +
            latencies[Math.ceil(latencies.length * 0.9) - 1]!.toFixed(1).replace('.', ',') +
            ' s em 90% · ' +
            concentration.size +
            ' seleções · ' +
            incoming.filter((r) => r.lab?.queuedAt).length +
            ' entradas após fila registradas',
        ]
      : []),
    ...(context
      ? [
          'Fila atual ' + context.queued + ' · Descartes por hora do sinal ' + context.skipped,
          ...(context.reason ? ['Principal motivo · ' + short(context.reason, 70)] : []),
          ...(daily && context.eventNet !== undefined
            ? [
                'Calendário do dia · ' +
                  context.eventCount +
                  ' encerradas · ' +
                  fmt(context.eventNet) +
                  ' até o envio',
              ]
            : []),
          ...(cohort
            ? [
                'Lista fixa de ' +
                  cohort.date.split('-').reverse().join('/') +
                  ' · v' +
                  cohort.version +
                  ' · bancas individuais, neste intervalo',
                groupLine('Top 20 novo', cohort.selected),
                groupLine('Top 20 anterior', cohort.old),
                'Comparar bancas compartilhadas ' + cohort.url,
              ]
            : []),
          ...(daily && context.rulesText ? [context.rulesText] : []),
          (daily ? 'Laboratório · entradas do dia ' : 'Laboratório · últimas 24 h ') + context.url,
        ]
      : []),
    'Taxas das novas entradas e saídas concluídas ' + fmt(fees) + ' · já descontadas',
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
  const pages: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current.length + line.length >= 3800) {
      pages.push(current);
      current = '🧪 SIMULAÇÃO · Continuação';
    }
    current += (current ? '\n' : '') + line;
  }
  if (current) pages.push(current);
  return pages;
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
  rules?: Rules,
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
  // Follow the oldest still-active list for eleven days. The eligibility
  // window includes only signals observed after the original capture.
  const cohort = onHour
    ? (
        await db.pool.query<{
          date: string;
          captured: number;
          version: number;
          selected: string[];
          old: string[];
        }>(
          `select cutoff::text date,(snapshot->>'captured')::float8 captured,(snapshot->>'version')::int version,
   snapshot->'selected' as selected,snapshot->'old' as old from integration.polymarket_trial_cohort
   where user_id=$1 and (snapshot->>'captured')::bigint >=$2 and (snapshot->>'captured')::bigint<$3
   and jsonb_array_length(snapshot->'selected')>0 order by cutoff limit 1`,
          [uid, end - 11 * day, end],
        )
      ).rows[0]
    : undefined;
  const dateKey = new Date(end - 3 * hour - 1).toISOString().slice(0, 10);
  const ruleSnapshot =
    rules && midnight
      ? [
          'Regras no envio · ' + fmt(rules.stake) + ' por entrada + taxa',
          'Odds ' +
            rules.minOdd.toLocaleString('pt-BR') +
            ' a ' +
            rules.maxOdd.toLocaleString('pt-BR') +
            ' · queda ' +
            rules.maxOddDrop.toLocaleString('pt-BR') +
            ' · fila 15 min',
          'Limites · posições ' +
            (rules.maxOpen || 'sem teto') +
            ' · exposição ' +
            (rules.maxExposure ? fmt(rules.maxExposure) : 'sem teto'),
          'Venda a 99,9¢ ' +
            (rules.autoSell999 === 1 ? 'ativa' : 'desligada') +
            ' · piso de venda ' +
            (100 * rules.minExitPrice).toLocaleString('pt-BR') +
            '¢',
        ].join('\n')
      : undefined;
  const queued = (
    await db.pool.query<{ n: number }>(
      `select count(*)::int n from integration.polymarket_trial_pick where user_id=$1 and stage='queue'`,
      [uid],
    )
  ).rows[0]!.n;
  const eventDay = midnight
    ? (
        await db.pool.query<{ net: number; n: number }>(
          `select count(*)::int n,coalesce(sum((data->>'pnl')::numeric),0)::float8 net
   from integration.polymarket_trial_pick where user_id=$1 and stage='closed'
   and coalesce((data->>'start')::timestamptz,opened_at)>=to_timestamp($2::float8/1000)
   and coalesce((data->>'start')::timestamptz,opened_at)<to_timestamp($3::float8/1000)`,
          [uid, end - day, end],
        )
      ).rows[0]
    : undefined;
  for (const [kind, span] of [
    ['entry', step],
    ['hourly', hour],
    ['daily', day],
  ] as const) {
    if ((kind === 'hourly' && !onHour) || (kind === 'daily' && !midnight)) continue;
    const declines = (
      await db.pool.query<{ total: number; reason: string }>(
        `select (sum(count(*))over())::int total,detail->>'reason' reason
      from integration.polymarket_trial_signal where user_id=$1 and stage='skipped' and signal_at>=$2 and signal_at<$3
      group by 2 order by count(*)desc,reason limit 1`,
        [uid, Math.max(end - span, created), end],
      )
    ).rows[0];
    const messages = trialDigest(
      rows.rows.map((r) => r.data),
      Math.max(end - span, created),
      end,
      kind,
      size,
      capital,
      open,
      missed_windows,
      {
        queued,
        skipped: declines?.total ?? 0,
        url: new URL(
          '/#pm-bot-results?lab=day' + (kind === 'daily' ? '&day=' + dateKey : ''),
          config.siteUrl,
        ).href,
        ...(cohort
          ? {
              selection: {
                ...cohort,
                url: new URL(
                  '/#pm-bot-results?lab=validation&freeze=' +
                    cohort.date +
                    (end > cohort.captured + 7 * day ? '&extend=1' : ''),
                  config.siteUrl,
                ).href,
              },
            }
          : {}),
        ...(ruleSnapshot && kind === 'daily' ? { rulesText: ruleSnapshot } : {}),
        ...(declines?.reason ? { reason: declines.reason } : {}),
        ...(eventDay ? { eventNet: eventDay.net, eventCount: eventDay.n } : {}),
      },
    );
    for (const [index, body] of messages.entries())
      notifications.push({
        kind,
        part: index + 1,
        body:
          messages.length > 1
            ? 'Parte ' + (index + 1) + ' de ' + messages.length + '\n' + body
            : body,
        key: createHash('sha256')
          .update(['trial', created, end, kind, index].join(':'))
          .digest('hex'),
      });
  }
  await db.pool.query(
    `with advanced as (
 update integration.polymarket_trial set last_report=$3 where user_id=$1 and last_report=$2 and
 floor(extract(epoch from created_at)*1000)::bigint=$6 returning user_id)
 insert into integration.polymarket_paper_telegram_delivery(user_id,event_key,event_kind,chat_id,message_text,delivery_state,trial_created,trial_window,trial_part)
 select user_id,m.key,m.kind,$4,m.body,'pending',$6,$3,m.part from advanced cross join jsonb_to_recordset($5::jsonb) m(key text,kind text,body text,part int)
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
