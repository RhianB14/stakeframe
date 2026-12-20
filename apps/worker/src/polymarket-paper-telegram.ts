import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '@stakeframe/db';
import {
  botPositionHref,
  positionCost,
  positionEntryTime,
  positionRealizations,
  displayedGameTime,
  formatPolymarketEventTime,
  polymarketPaperStateSchema,
  type TelegramReceipt,
} from '@stakeframe/shared';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';
import { createTelegramClient, TelegramOperationError } from './telegram.js';

const timezone = 'America/Sao_Paulo';
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: timezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const localHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: timezone,
  hour: '2-digit',
  hourCycle: 'h23',
});
const clock = new Intl.DateTimeFormat('pt-BR', {
  timeZone: timezone,
  hour: '2-digit',
  minute: '2-digit',
});
const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const odd = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const hourMs = 3600000;
type Snapshot = NonNullable<ReturnType<typeof polymarketPaperStateSchema.parse>['state']>;
type Position = NonNullable<Snapshot['real']>['entries'][number];

function total(rows: { pnl: number }[]) {
  return rows.reduce((sum, row) => sum + row.pnl, 0);
}

function positionText(row: Position) {
  return [
    row.market.slice(0, 400) + ' · ' + row.side.slice(0, 120),
    'Tipster ' + row.trader.slice(0, 100),
    row.timing
      ? 'Data e hora do evento · ' + formatPolymarketEventTime(row.timing.startsAt) + ' (Brasília)'
      : 'Data e hora do evento · ' + formatPolymarketEventTime(undefined, row.eventDate),
    'Entrada às ' + clock.format(positionEntryTime(row)) + ' · Odd ' + odd.format(row.odd),
    'Valor apostado ' +
      usd.format(positionCost(row)) +
      (row.entryFees === undefined ? ' (taxa pendente)' : ''),
  ];
}

export function paperTelegramMessages(state: Snapshot, now: number) {
  if (!state.real) return [];
  const { annotations, entries, requestedAt } = state.real;
  const positions = entries.map((row) => {
    const startsAt = annotations?.[row.orderId]?.startsAt;
    return startsAt ? { ...row, timing: displayedGameTime(row.timing, startsAt) } : row;
  });
  return telegramMessages(positions, state.settings, requestedAt, now);
}

function telegramMessages(
  entries: Position[],
  settings: Snapshot['settings'],
  startedAt: number | null,
  now: number,
) {
  const positions = entries.filter((row) => !row.reason);
  const mode = 'Dinheiro real';
  const scope = 'real:';
  const closed = positions.filter((row) => row.pnl !== undefined && row.settledAt !== undefined);
  const eventWindow = 24 * hourMs;
  const recent = (at: number) => at <= now && at > now - eventWindow;
  const messages: {
    key: string;
    text: string;
    kind: NonNullable<TelegramReceipt['kind']>;
    orderId?: string;
  }[] = [];
  for (const row of positions) {
    if (settings.telegramEntry !== 0 && recent(row.confirmedAt ?? row.executedAt ?? row.at)) {
      messages.push({
        kind: 'entry',
        orderId: row.orderId,
        key: scope + 'entry:' + row.id,
        text: ['🎯 Aposta aberta · ' + mode, ...positionText(row)].join('\n'),
      });
    }
    if (
      settings.telegramClose !== 0 &&
      row.targetSale &&
      row.pnl === undefined &&
      recent(row.targetSale.at)
    ) {
      messages.push({
        kind: 'sale',
        orderId: row.orderId,
        key: scope + 'target-sale:' + row.targetSale.orderId,
        text: [
          '🏁 Venda automática a 99,9¢ · ' + mode,
          ...positionText(row),
          'Valor recebido ' + usd.format(row.targetSale.received),
          'Restante ' +
            Math.max(0, row.shares - (row.exit?.filled ?? 0)).toLocaleString('pt-BR', {
              maximumFractionDigits: 6,
            }) +
            ' cotas',
        ].join('\n'),
      });
    }
    if (
      settings.telegramClose !== 0 &&
      row.pnl !== undefined &&
      row.settledAt !== undefined &&
      recent(row.settlementLoggedAt ?? row.settledAt)
    ) {
      const title = row.resolvedLoss
        ? '🔴 Aposta perdida'
        : row.redemptionTx
          ? '🏁 Prêmio resgatado'
          : row.closeReason === 'auto-sell-999'
            ? '🏁 Venda automática a 99,9¢ confirmada'
            : row.manualSales?.length && !row.closeOrderId
              ? '🏁 Cashout manual'
              : '🏁 Cashout confirmado';
      messages.push({
        kind: 'close',
        orderId: row.orderId,
        key: scope + 'close:' + row.id,
        text: [
          title + ' · ' + mode,
          ...positionText(row),
          'Encerrada às ' + clock.format(row.settledAt),
          ...((row.closeReason === 'auto-sell-999' || row.redemptionTx) &&
          row.received !== undefined
            ? ['Valor recebido ' + usd.format(row.received)]
            : []),
          'Resultado ' + usd.format(row.pnl),
        ].join('\n'),
      });
    }
  }

  const boundary = Math.floor(now / hourMs) * hourMs;
  const midnight = localHour.format(boundary) === '00';
  const date = day.format(boundary - 1);
  const start = midnight ? boundary - 24 * hourMs : boundary - hourMs;
  const periodPositions = closed.filter(
    (row) => row.settledAt! >= start && row.settledAt! < boundary,
  );
  const realized = positions
    .flatMap((row) =>
      positionRealizations(row).map((event) => ({
        ...event,
        wallet: row.wallet,
        trader: row.trader,
      })),
    )
    .filter((event) => event.at !== undefined && event.at < boundary);
  const period = realized.filter((event) => event.at! >= start);
  const entered = positions.filter((row) => {
    const at = positionEntryTime(row);
    return at >= start && at < boundary;
  }).length;
  if (
    (midnight ? settings.telegramMidnight : settings.telegramHourly) !== 0 &&
    (startedAt !== null || entered || periodPositions.length || period.length)
  ) {
    const title = midnight
      ? '📊 Resumo do dia · ' + date
      : '📊 Resumo da hora · ' + clock.format(start) + '–' + clock.format(boundary);
    const report = [
      title + ' · ' + mode,
      'Apostas feitas ' + entered + ' · Encerradas ' + periodPositions.length,
      'Ganhos ' + usd.format(total(period.filter((row) => row.pnl > 0))),
      'Perdas ' + usd.format(-total(period.filter((row) => row.pnl < 0))),
      'Resultado do período ' + usd.format(total(period)),
      'Resultado acumulado ' + usd.format(total(realized)),
    ];
    const parts = [report.join('\n')];
    if (midnight) {
      const byTrader = new Map<string, { name: string; pnl: number; settled: number }>();
      for (const row of period) {
        const key = row.wallet.toLowerCase();
        const item = byTrader.get(key) ?? { name: row.trader.slice(0, 100), pnl: 0, settled: 0 };
        item.pnl += row.pnl;
        byTrader.set(key, item);
      }
      for (const row of periodPositions) {
        const key = row.wallet.toLowerCase();
        const item = byTrader.get(key) ?? { name: row.trader.slice(0, 100), pnl: 0, settled: 0 };
        item.settled++;
        byTrader.set(key, item);
      }
      for (const item of [...byTrader.values()].sort((a, b) => b.pnl - a.pnl)) {
        const line = item.name + ' · ' + item.settled + ' encerradas · ' + usd.format(item.pnl);
        const last = parts.length - 1;
        if (parts[last]!.length + line.length > 3500) parts.push(title + '\n' + line);
        else parts[last] += '\n' + line;
      }
    }
    if (now - boundary < 5 * 60000) {
      for (const [index, text] of parts.entries())
        messages.push({
          kind: midnight ? 'daily' : 'hourly',
          key: scope + 'report:' + boundary + ':' + index,
          text,
        });
    }
  }
  return messages;
}

export async function drainPaperTelegram(
  database: Database,
  recipientUserId: string,
  client: Pick<ReturnType<typeof createTelegramClient>, 'sendMessage'>,
  signal: AbortSignal,
) {
  await database.pool.query(
    `update integration.polymarket_paper_telegram_delivery
            set delivery_state='unconfirmed',message_text=null,updated_at=now(),issue_code='confirmation-timeout'
            where user_id=$1 and delivery_state='sending' and next_attempt_at<now()`,
    [recipientUserId],
  );
  const due = await database.pool.query<{
    event_key: string;
    chat_id: string;
    message_text: string;
  }>(
    `select event_key,chat_id,message_text
            from integration.polymarket_paper_telegram_delivery d
            where user_id=$1 and delivery_state='pending' and next_attempt_at<=now()
              and split_part(message_text, chr(10), 1) not like '% · Modo teste'
              and not exists(select 1 from integration.polymarket_paper_telegram_delivery wait
                 where wait.user_id=d.user_id and wait.chat_id=d.chat_id and wait.issue_code='rate-limit'
                   and wait.next_attempt_at>now() and wait.delivery_state in ('pending','failed'))
              and (trial_created is null or exists(select 1 from integration.polymarket_trial t
                where t.user_id=$1 and floor(extract(epoch from t.created_at)*1000)::bigint=d.trial_created))
            order by claimed_at,trial_window,event_kind,trial_part,event_key limit 30`,
    [recipientUserId],
  );
  const paused = new Set<string>();
  for (const row of due.rows) {
    if (paused.has(row.chat_id)) continue;
    if (signal.aborted) break;
    const key = [recipientUserId, row.event_key];
    const claim = await database.pool.query<{ attempts: number }>(
      `update integration.polymarket_paper_telegram_delivery
              set delivery_state='sending',attempts=attempts+1,updated_at=now(),issue_code=null,next_attempt_at=now()+interval '5 minutes'
              where user_id=$1 and event_key=$2 and delivery_state='pending' and next_attempt_at<=now()
                and (trial_created is null or exists(select 1 from integration.polymarket_trial t
                where t.user_id=$1 and floor(extract(epoch from t.created_at)*1000)::bigint=trial_created))
              returning attempts`,
      key,
    );
    if (claim.rowCount !== 1) continue;
    let delivery = 'sent';
    let retry = 0;
    let messageId: number | null = null;
    let issue: string | null = null;
    try {
      const accepted = await client.sendMessage(Number(row.chat_id), row.message_text, {
        stop: signal,
      });
      messageId = accepted.messageId;
    } catch (error) {
      const info = error instanceof TelegramOperationError ? error.info : {};
      retry = info.retryAfterSeconds ?? 0;
      if (retry) paused.add(row.chat_id);
      issue = retry ? 'rate-limit' : info.permanent ? 'destination-rejected' : 'response-unknown';
      delivery =
        retry && claim.rows[0]!.attempts < 3
          ? 'pending'
          : info.permanent || retry
            ? 'failed'
            : 'unconfirmed';
      console.warn('POLYMARKET_PAPER_TELEGRAM_' + delivery.toUpperCase());
    }
    await database.pool.query(
      `update integration.polymarket_paper_telegram_delivery
              set delivery_state=$3,next_attempt_at=now()+($4::integer*interval '1 second'),
                  updated_at=now(), telegram_message_id=$5,issue_code=$6,
                  message_text=case when $3 in ('pending','failed') then message_text else null end
              where user_id=$1 and event_key=$2 and delivery_state='sending'`,
      [...key, delivery, Math.ceil(retry), messageId, issue],
    );
  }
}

// This loop runs independently of trialTick, even when the collector cannot
// advance its cursor. A single receipt per stalled heartbeat survives restarts.
export async function queueTrialDelay(
  database: Database,
  config: PolymarketTelegramConfig,
  chatId: number,
) {
  const url = new URL('/#pm-bot-results?lab=health', config.siteUrl).href;
  await database.pool.query(
    `with active as (
    select t.user_id, floor(extract(epoch from t.created_at)*1000)::bigint created,
      greatest(t.heartbeat,t.created_at,to_timestamp((s->>'startedAt')::float8/1000)) last_ok
    from integration.polymarket_trial t join core.onboarding_state c using(user_id)
    cross join lateral (select c.polymarket_paper_state->'state' s) v
    where t.user_id=$1 and s->>'startedAt' is not null and s#>>'{real,requestedAt}' is null
      and (s#>>'{settings,paperUniverse}')::int>0
  )
  insert into integration.polymarket_paper_telegram_delivery
    (user_id,event_key,delivery_state,chat_id,message_text,trial_created)
    select user_id,encode(sha256(convert_to('trial-delay:'||created||':'||extract(epoch from last_ok),'UTF8')),'hex'),
    'pending',$2,'⚠️ Teste · Atraso na coleta' || chr(10) ||
    'Às '||to_char(now() at time zone 'America/Sao_Paulo','HH24:MI:SS')||
    ' de Brasília, o bot estava há mais de 90 segundos sem confirmar um ciclo. Confira a recuperação em Saúde do bot.' || chr(10) || $3::text,
    created from active where last_ok<now()-interval '90 seconds'
    on conflict(user_id,event_key) do nothing`,
    [config.recipientUserId, chatId, url],
  );
}

export function startPaperTelegram(database: Database, config: PolymarketTelegramConfig) {
  const controller = new AbortController();
  const client = createTelegramClient(config);
  const task = (async () => {
    while (!controller.signal.aborted) {
      try {
        const result = await database.pool.query<{ snapshot: unknown }>(
          'select polymarket_paper_state as snapshot from core.onboarding_state where user_id=$1',
          [config.recipientUserId],
        );
        const snapshot = polymarketPaperStateSchema.safeParse(result.rows[0]?.snapshot);
        if (snapshot.success && snapshot.data.state) {
          const state = snapshot.data.state;
          const now = Date.now();
          const selected = state.settings.telegramChatId;
          const chatId = selected && Number.isSafeInteger(selected) ? selected : config.chatId;
          if (state.startedAt && state.settings.paperUniverse && !state.real?.requestedAt)
            await queueTrialDelay(database, config, chatId).catch(() =>
              console.warn('TRIAL_DELAY_CHECK_RETRY'),
            );
          const requested = state.settings.telegramTestAt;
          const messages = paperTelegramMessages(state, now);
          if (
            requested &&
            Number.isSafeInteger(requested) &&
            requested <= now &&
            now - requested < 60000
          ) {
            messages.unshift({
              kind: 'test',
              key: 'test:' + requested,
              text: 'Teste de entrega do bot Polymarket · StakeFrame',
            });
          }
          for (const message of messages) {
            if (controller.signal.aborted) break;
            const key = createHash('sha256').update(message.key).digest('hex');
            await database.pool.query(
              `insert into integration.polymarket_paper_telegram_delivery
                (user_id,event_key,delivery_state,chat_id,message_text,event_kind,position_order_id)
                values ($1,$2,'pending',$3,$4,$5,$6) on conflict (user_id,event_key) do update
                  set event_kind=excluded.event_kind,position_order_id=excluded.position_order_id
                  where integration.polymarket_paper_telegram_delivery.event_kind is null`,
              [
                config.recipientUserId,
                key,
                chatId,
                message.orderId
                  ? message.text +
                    '\n' +
                    new URL('/' + botPositionHref(message.orderId), config.siteUrl).href
                  : message.text,
                message.kind,
                message.orderId ?? null,
              ],
            );
          }
        }
        await drainPaperTelegram(database, config.recipientUserId, client, controller.signal);
      } catch {
        console.warn('POLYMARKET_PAPER_TELEGRAM_TICK_FAILED');
      }
      await delay(10000 - (Date.now() % 10000), undefined, { signal: controller.signal }).catch(
        () => undefined,
      );
    }
  })();
  return {
    async stop() {
      controller.abort();
      await task;
    },
  };
}
