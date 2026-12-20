import { createHash } from 'node:crypto';
import { checkTrialFigures, type Database } from '@stakeframe/db';
import {
  TRIAL_COMPARISON_CUT,
  trialCoverageWait,
  trialSelectionTiming,
  reconcileTrialLot,
  type TrialAudit,
} from '@stakeframe/shared';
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
export function selectionAlert(created: number, from: number, end: number, captured?: number) {
  const status = trialSelectionTiming(end - 1, created, true, captured);
  if (status.state === 'overdue')
    return (
      '⚠️ Seleção diária em atraso · ' +
      date.format(end - 1) +
      ' · lista ausente no fechamento desta hora. Confira Saúde do bot.'
    );
  if (status.state === 'late' && captured !== undefined && captured >= from && captured < end)
    return (
      'Seleção diária recuperada às ' +
      clock.format(captured) +
      ' BRT. Só entram na comparação os sinais a partir da gravação.'
    );
  return '';
}
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: zone });
const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const fmt = (x: number) => usd.format(x);
const short = (x: string, n = 35) => x.replace(/\s+/g, ' ').slice(0, n);
const pct = (x: number, y: number) =>
  y ? ((100 * x) / y).toFixed(2).replace('.', ',') + '%' : '—';
function reportFigures(rows: PickRow[], start: number, end: number, entry: boolean) {
  const incoming = rows.filter((r) => r.at !== undefined && r.at >= start && r.at < end);
  const settled = entry
    ? []
    : rows.filter((r) => r.settled !== undefined && r.settled >= start && r.settled < end);
  const amounts = {
    entries: incoming.length,
    stake: incoming.reduce((n, p) => n + p.stake!, 0),
    closed: settled.length,
    net: settled.reduce((n, p) => n + p.pnl!, 0),
    cost: settled.reduce((n, p) => n + p.stake! + (p.entryFee ?? 0), 0),
    fees:
      incoming.reduce((n, p) => n + (p.entryFee ?? 0), 0) +
      settled.reduce((n, p) => n + (p.fees ?? 0) - (p.entryFee ?? 0), 0),
  };
  return { incoming, settled, amounts };
}
function strategyLines(picks: PickRow[], from: number, end: number) {
  // Compare only the same settled lots, with all simulations completed
  // no later than the cut. A missing exit is never counted as a loss.
  const lots = picks.filter(
    (p) =>
      p.settled !== undefined &&
      p.settled >= from &&
      p.settled < end &&
      p.lab?.officialAt !== undefined &&
      p.lab.officialAt < end &&
      p.lab.holdNet !== undefined &&
      p.lab.targetNet !== undefined &&
      p.lab.followNet !== undefined &&
      !p.lab.incomplete,
  );
  if (!lots.length) return ['Estratégias · sem amostra comum encerrada'];
  return [
    'Estratégias · ' + lots.length + ' encerradas comparáveis',
    'Manter até o fim ' +
      fmt(lots.reduce((v, p) => v + p.lab!.holdNet!, 0)) +
      ' · Saída a 99,9¢ ' +
      fmt(lots.reduce((v, p) => v + p.lab!.targetNet!, 0)) +
      ' · Seguir venda ' +
      fmt(lots.reduce((v, p) => v + p.lab!.followNet!, 0)),
  ];
}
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
    degraded?: number;
    bank?: number;
    strategy?: string[];
    selectionWarning?: string;
    collection?: string;
    profile?: (wallet: string) => string;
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
  const {
    incoming,
    settled,
    amounts: { fees, net, cost, stake },
  } = reportFigures(rows, start, end, kind === 'entry');
  if (kind === 'entry') {
    const lines = incoming.map((r) =>
      [
        clock.format(r.at!) +
          ' · ' +
          short(r.name) +
          ' · ' +
          r.category +
          (r.previousSettled ? ' · Reentrada' : ''),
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
          : [r.schedule === 'flexible' ? 'Mercado sem horário fixo' : 'Horário a confirmar']),
      ].join('\n'),
    );
    const pages: string[] = [];
    const header =
      '🧪 SIMULAÇÃO · ' +
      date.format(start) +
      ' · ' +
      incoming.length +
      ' entradas · ' +
      clock.format(start) +
      '–' +
      clock.format(end) +
      ' BRT\nValor das entradas ' +
      fmt(stake) +
      ' · Taxas ' +
      fmt(fees) +
      (context
        ? '\nFila ' +
          context.queued +
          ' · Descartes no período ' +
          context.skipped +
          (context.collection ? '\n' + context.collection : '') +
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
    if (lines.length || context?.collection) pages.push(current);
    return pages;
  }
  const daily = kind === 'daily';
  const sum = (list: PickRow[], value: (r: PickRow) => number) =>
    list.reduce((n, p) => n + value(p), 0);
  function groups(key: (r: PickRow) => string) {
    const out = new Map<
      string,
      { wallet: string; name: string; count: number; net: number; cost: number }
    >();
    for (const r of settled) {
      const k = key(r);
      const item = out.get(k) ?? {
        wallet: r.wallet,
        name: k === r.wallet ? r.name : k,
        count: 0,
        net: 0,
        cost: 0,
      };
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
  const inWindow = (p: PickRow) =>
    !!cohort && p.signal >= cohort.captured && p.at !== undefined && p.at >= cohort.captured;
  // These are individual accounts. Only inspect new settlements, once per
  // operation even when the same member belongs to both lists.
  const warnings: string[] = [];
  if (kind === 'hourly' && cohort) {
    const members = new Set([...cohort.selected.slice(0, 20), ...cohort.old.slice(0, 20)]);
    let divergent = 0,
      missing = 0;
    for (const p of settled) {
      if (!members.has(p.wallet) || !inWindow(p)) continue;
      const check = reconcileTrialLot(p);
      if (!check) missing++;
      else if (check.divergent) divergent++;
    }
    if (divergent || missing)
      warnings.push(
        '⚠️ Top 20 · confira as liquidações da hora · ' +
          divergent +
          ' com divergência · ' +
          missing +
          ' sem dados suficientes',
      );
  }
  const groupLine = (name: string, wallets: string[]) => {
    const members = new Set(wallets.slice(0, 20));
    const accepts = (p: PickRow) => members.has(p.wallet) && inWindow(p);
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
    'Entradas ' + incoming.length + ' · ' + fmt(stake) + ' em stakes',
    'Tipsters com entradas ' +
      new Set(incoming.map((r) => r.wallet)).size +
      ' · Em aberto no corte ' +
      open,
    ...(context?.bank !== undefined
      ? [
          'Bancas virtuais · capital inicial + líquido acumulado ' +
            fmt(context.bank) +
            ' · sem reavaliar abertas',
        ]
      : []),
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
            ' entradas após espera por liquidez · ' +
            incoming.filter((r) => r.dataRetry?.retries).length +
            ' após reconsulta de dados',
        ]
      : []),
    ...(context
      ? [
          'Fila no envio ' + context.queued + ' · Descartes por hora do sinal ' + context.skipped,
          ...(context.reason ? ['Principal motivo · ' + short(context.reason, 70)] : []),
          ...(context.eventNet !== undefined
            ? [
                (daily ? 'Calendário do dia · ' : 'Eventos da hora · ') +
                  context.eventCount +
                  ' encerradas · ' +
                  fmt(context.eventNet) +
                  ' até o corte',
              ]
            : []),
          ...(context.selectionWarning ? [context.selectionWarning] : []),
          ...(cohort
            ? [
                'Lista fixa de ' +
                  cohort.date.split('-').reverse().join('/') +
                  ' · v' +
                  cohort.version +
                  ' · bancas individuais, neste intervalo',
                groupLine('Top 20 novo', cohort.selected),
                groupLine('Top 20 anterior', cohort.old),
                ...warnings,
                'Comparar bancas compartilhadas ' + cohort.url,
              ]
            : []),
          ...(daily && context.rulesText ? [context.rulesText] : []),
          (daily ? 'Laboratório · entradas do dia ' : 'Laboratório · últimas 24 h ') + context.url,
        ]
      : []),
    'Taxas das novas entradas e saídas concluídas ' + fmt(fees) + ' · já descontadas',
    ...(context?.degraded !== undefined
      ? ['Ciclos com falha ou coleta parcial no período · ' + context.degraded]
      : []),
    ...(context?.strategy ?? []),
    ...(gaps ? ['Coleta · ' + gaps + ' janelas inicialmente incompletas desde o início'] : []),
    ...(context?.collection ? [context.collection] : []),
    ...(settled.length
      ? [
          '',
          'Tipster · encerradas · líquido · ROI',
          ...traders.slice(0, daily ? 10 : 3).map(line),
          ...(traders.length > (daily ? 10 : 3)
            ? [
                '',
                'Menores resultados',
                ...traders
                  .slice(daily ? 10 : 3)
                  .slice(daily ? -5 : -2)
                  .reverse()
                  .map(line),
              ]
            : []),
          ...(context?.profile
            ? [
                'Fichas · maior e menor resultado',
                ...[...new Set([traders[0], traders.at(-1)])].flatMap((t) =>
                  t && /^0x[a-f0-9]{40}$/i.test(t.wallet)
                    ? [short(t.name) + ' ' + context.profile!(t.wallet)]
                    : [],
                ),
              ]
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
export function collectionNotice(sample: {
  failed: number;
  partial: number;
  repaired: number;
  unresolved: number;
  retries: number;
  resumed: number;
  coverage?: number;
}) {
  const items = [
    sample.coverage && 'Descartes por histórico incompleto ou tardio · ' + sample.coverage,
    sample.failed && 'Falhas de ciclo · ' + sample.failed,
    sample.partial && 'Leituras parciais · ' + sample.partial,
    sample.retries && 'Falhas de releitura · ' + sample.retries,
    sample.unresolved && 'Janelas sem recuperação · ' + sample.unresolved,
    sample.resumed && 'coleta retomada',
    sample.repaired && 'Janelas relidas por completo · ' + sample.repaired,
  ].filter(Boolean);
  return items.length
    ? (sample.coverage || sample.failed || sample.partial || sample.retries || sample.unresolved
        ? '⚠️ '
        : '✅ ') +
        'Coleta · ' +
        items.join(' | ')
    : '';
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
  const client = await db.pool.connect();
  const notifications = [];
  try {
    await client.query('begin isolation level repeatable read read only');
    const rows = await client.query<{ data: PickRow }>(
      `select (data - array['auditMarket','fee','lab','exitQuote','fingerprint']) ||
       jsonb_build_object('lab', (data->'lab')-array['quotes','leader','target','follow','snapshot'] -
         case when $4 and settled_at>=to_timestamp(($3::bigint-3600000)::float8/1000)
           and settled_at<to_timestamp($3::float8/1000) then array[]::text[] else array['credits'] end) as data
       from integration.polymarket_trial_pick where user_id=$1 and
 ((opened_at>=to_timestamp($2::float8/1000) and opened_at<to_timestamp($3::float8/1000)) or
  ($4 and settled_at>=to_timestamp($2::float8/1000) and settled_at<to_timestamp($3::float8/1000))) order by opened_at,wallet,token`,
      [uid, start, end, onHour],
    );
    const summary = await client.query<{ open: number; missed_windows: number; total: number }>(
      `select missed_windows, (select count(*)::int from integration.polymarket_trial_pick
    where user_id=$1 and opened_at<to_timestamp($2::float8/1000) and (settled_at is null or settled_at>=to_timestamp($2::float8/1000))) as open,
    case when $3 then (select coalesce(sum((data->>'pnl')::numeric),0)::float8 from integration.polymarket_trial_pick
    where user_id=$1 and settled_at<to_timestamp($2::float8/1000)) else 0 end total
    from integration.polymarket_trial where user_id=$1`,
      [uid, end, onHour],
    );
    const { open, missed_windows, total } = summary.rows[0]!;
    const picks = rows.rows.map((r) => r.data);
    // Evaluate the closed report window, even when replaying a backlog.
    const lastCapture = onHour
      ? (
          await client.query<{ captured: number }>(
            `select (snapshot->>'captured')::float8 captured from integration.polymarket_trial_cohort
       where user_id=$1 and cutoff=(to_timestamp(($2::bigint-1)::float8/1000) at time zone 'America/Sao_Paulo')::date
       and (snapshot->>'captured')::bigint<$2::bigint`,
            [uid, end],
          )
        ).rows[0]?.captured
      : undefined;
    // Follow the planned cohort when available, otherwise the oldest active list. The eligibility
    // window includes only signals observed after the original capture.
    const cohort = onHour
      ? (
          await client.query<{
            date: string;
            captured: number;
            version: number;
            selected: string[];
            old: string[];
          }>(
            `select cutoff::text date,(snapshot->>'captured')::float8 captured,(snapshot->>'version')::int version,
   snapshot->'selected' as selected,snapshot->'old' as old from integration.polymarket_trial_cohort
   where user_id=$1 and (snapshot->>'captured')::bigint >=$2 and (snapshot->>'captured')::bigint<$3
   and jsonb_array_length(snapshot->'selected')>0 order by (cutoff=$4::date) desc, cutoff limit 1`,
            [uid, end - 11 * day, end, TRIAL_COMPARISON_CUT],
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
      await client.query<{ n: number }>(
        `select count(*)::int n from integration.polymarket_trial_pick where user_id=$1 and stage='queue'`,
        [uid],
      )
    ).rows[0]!.n;
    for (const [kind, span] of [
      ['entry', step],
      ['hourly', hour],
      ['daily', day],
    ] as const) {
      if ((kind === 'hourly' && !onHour) || (kind === 'daily' && !midnight)) continue;
      const from = Math.max(end - span, created);
      const eventDay =
        kind === 'entry'
          ? undefined
          : (
              await client.query<{ n: number; net: number; degraded: number }>(
                `select count(*)::int n,coalesce(sum((data->>'pnl')::numeric),0)::float8 net,
      (select count(*)::int from integration.polymarket_trial_cycle where user_id=$1 and sampled_at>=to_timestamp($2::float8/1000) and sampled_at<to_timestamp($3::float8/1000)
       and (outcome<>'ok' or book_failures>0 or metadata_failures>0)) degraded
      from integration.polymarket_trial_pick where user_id=$1 and stage='closed' and settled_at<to_timestamp($3::float8/1000)
       and coalesce((data->>'start')::timestamptz,opened_at)>=to_timestamp($2::float8/1000)
       and coalesce((data->>'start')::timestamptz,opened_at)<to_timestamp($3::float8/1000)`,
                [uid, end - span, end],
              )
            ).rows[0];
      const declines = (
        await client.query<{ total: number; reason: string; coverage: number }>(
          `select (sum(count(*))over())::int total,detail->>'reason' reason,
          coalesce(sum(count(*))filter(where detail->>'reason' in ('Cobertura posterior ainda incompleta','Prazo encerrado antes da recuperação',$4))over(),0)::int coverage
      from integration.polymarket_trial_signal where user_id=$1 and stage='skipped' and signal_at>=$2 and signal_at<$3
      group by 2 order by count(*)desc,reason limit 1`,
          [
            uid,
            Math.max(end - span, created),
            end,
            'Fila de entradas cheia · ' + trialCoverageWait,
          ],
        )
      ).rows[0];
      // Only transitions and incidents in this Telegram window. The preceding
      // cycle disambiguates recovery on the other side of a five-minute boundary.
      const collection = collectionNotice({
        coverage: declines?.coverage,
        ...(
          await client.query(
            `with cycles as (
          (select sampled_at,outcome,repaired,unresolved,recovery_failed from integration.polymarket_trial_cycle where user_id=$1 and sampled_at<to_timestamp($2::float8/1000) order by sampled_at desc limit 1)
          union all select sampled_at,outcome,repaired,unresolved,recovery_failed from integration.polymarket_trial_cycle where user_id=$1 and sampled_at>=to_timestamp($2::float8/1000) and sampled_at<to_timestamp($3::float8/1000)
        ), changes as (
          select *,lag(outcome)over(order by sampled_at) prior,lag(sampled_at)over(order by sampled_at) previous_at from cycles
        ) select count(*)filter(where outcome in ('feed','timeout','processing'))::int failed,
          count(*)filter(where outcome in ('pagination','cursor','both'))::int partial,
          count(*)filter(where recovery_failed)::int retries,coalesce(sum(repaired),0)::int repaired,
          coalesce(sum(unresolved),0)::int unresolved,
          count(*)filter(where outcome='ok' and (prior in ('feed','timeout','processing','pagination','cursor','both') or sampled_at-previous_at>interval '90 seconds'))::int resumed
         from changes where sampled_at>=to_timestamp($2::float8/1000)`,
            [uid, from, end],
          )
        ).rows[0],
      });
      const messages = trialDigest(picks, from, end, kind, size, capital, open, missed_windows, {
        collection,
        queued,
        ...(kind === 'hourly'
          ? { selectionWarning: selectionAlert(created, from, end, lastCapture) }
          : {}),
        bank: capital * size + total,
        profile: (wallet) => new URL('/#pm-bot-results?tipster=' + wallet, config.siteUrl).href,
        ...(kind === 'daily' ? { strategy: strategyLines(picks, from, end) } : {}),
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
                    '&strategy=1' +
                    (end > cohort.captured + 7 * day ? '&extend=1' : ''),
                  config.siteUrl,
                ).href,
              },
            }
          : {}),
        ...(ruleSnapshot && kind === 'daily' ? { rulesText: ruleSnapshot } : {}),
        ...(declines?.reason ? { reason: declines.reason } : {}),
        ...(eventDay
          ? { eventNet: eventDay.net, eventCount: eventDay.n, degraded: eventDay.degraded }
          : {}),
      });
      if (!messages.length && !picks.length) continue;
      const { amounts } = reportFigures(picks, from, end, kind === 'entry');
      const differences = await checkTrialFigures(
        client,
        uid,
        from,
        end,
        kind === 'entry',
        amounts,
      );
      if (!messages.length) {
        if (!differences.length) continue;
        messages.push(
          '🧪 SIMULAÇÃO · Entradas entre ' +
            clock.format(from) +
            ' e ' +
            clock.format(end) +
            ' BRT com horário inconsistente.',
        );
      }
      const audit: TrialAudit = {
        id: createHash('sha256')
          .update([uid, created, end, kind].join(':'))
          .digest('hex')
          .slice(0, 12)
          .toUpperCase(),
        from,
        parts: messages.length,
        ...amounts,
        open,
        eventNet: eventDay?.net ?? null,
        eventCount: eventDay?.n ?? null,
        differences,
      };
      for (const [index, body] of messages.entries())
        notifications.push({
          kind,
          part: index + 1,
          audit,
          body:
            'Teste · Lote ' +
            audit.id +
            ' · Parte ' +
            (index + 1) +
            ' de ' +
            messages.length +
            '\nFonte · StakeFrame · Simulação Polymarket' +
            (audit.differences.length
              ? '\n⚠️ Conferir divergência no painel · ' + audit.differences.join(', ')
              : '') +
            '\n' +
            body,
          key: createHash('sha256')
            .update(['trial', created, end, kind, index].join(':'))
            .digest('hex'),
        });
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  await db.pool.query(
    `with advanced as (
 update integration.polymarket_trial set last_report=$3 where user_id=$1 and last_report=$2 and
 floor(extract(epoch from created_at)*1000)::bigint=$6 returning user_id)
 insert into integration.polymarket_paper_telegram_delivery(user_id,event_key,event_kind,chat_id,message_text,delivery_state,trial_created,trial_window,trial_part,trial_audit)
 select user_id,m.key,m.kind,$4,m.body,'pending',$6,$3,m.part,m.audit from advanced cross join jsonb_to_recordset($5::jsonb) m(key text,kind text,body text,part int,audit jsonb)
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
