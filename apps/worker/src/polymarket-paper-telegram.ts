import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '@stakeframe/db';
import { polymarketPaperStateSchema } from '@stakeframe/shared';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';
import { createTelegramClient } from './telegram.js';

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
type Position = Snapshot['entries'][number];

function total(rows: Position[]) {
  return rows.reduce((sum, row) => sum + (row.pnl ?? 0), 0);
}

function positionText(row: Position) {
  return [
    row.market.slice(0, 400) + ' · ' + row.side.slice(0, 120),
    'Tipster ' + row.trader.slice(0, 100),
    'Entrada às ' + clock.format(row.at) + ' · Odd ' + odd.format(row.odd),
    'Valor apostado ' + usd.format(row.stake + (row.entryFees ?? 0)),
  ];
}

export function paperTelegramMessages(state: Snapshot, now: number) {
  const positions = state.entries.filter((row) => !row.reason);
  const closed = positions.filter((row) => row.pnl !== undefined && row.settledAt !== undefined);
  const recent = (at: number) => at <= now && at > now - 300000;
  const messages: { key: string; text: string }[] = [];
  for (const row of positions) {
    if (state.settings.telegramEntry !== 0 && recent(row.at)) {
      messages.push({
        key: 'entry:' + row.id,
        text: ['🎯 Aposta aberta · Modo teste', ...positionText(row)].join('\n'),
      });
    }
    if (
      state.settings.telegramClose !== 0 &&
      row.pnl !== undefined &&
      row.settledAt !== undefined &&
      recent(row.settlementLoggedAt ?? row.settledAt)
    ) {
      messages.push({
        key: 'close:' + row.id,
        text: [
          '🏁 Aposta encerrada · Modo teste',
          ...positionText(row),
          'Encerrada às ' + clock.format(row.settledAt),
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
  const entered = positions.filter((row) => row.at >= start && row.at < boundary).length;
  if (
    (midnight ? state.settings.telegramMidnight : state.settings.telegramHourly) !== 0 &&
    (state.startedAt !== null || entered || periodPositions.length)
  ) {
    const title = midnight
      ? '📊 Resumo do dia · ' + date
      : '📊 Resumo da hora · ' + clock.format(start) + '–' + clock.format(boundary);
    const report = [
      title + ' · Modo teste',
      'Apostas feitas ' + entered + ' · Encerradas ' + periodPositions.length,
      'Ganhos ' + usd.format(total(periodPositions.filter((row) => row.pnl! > 0))),
      'Perdas ' + usd.format(-total(periodPositions.filter((row) => row.pnl! < 0))),
      'Resultado do período ' + usd.format(total(periodPositions)),
      'Saldo acumulado simulado ' +
        usd.format(total(closed.filter((row) => row.settledAt! < boundary))),
    ];
    const parts = [report.join('\n')];
    if (midnight) {
      const byTrader = new Map<string, { name: string; pnl: number; settled: number }>();
      for (const row of periodPositions) {
        const key = row.wallet.toLowerCase();
        const item = byTrader.get(key) ?? { name: row.trader.slice(0, 100), pnl: 0, settled: 0 };
        item.pnl += row.pnl ?? 0;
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
        messages.push({ key: 'report:' + boundary + ':' + index, text });
    }
  }
  return messages;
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
          const requested = state.settings.telegramTestAt;
          const messages = paperTelegramMessages(state, now);
          if (
            requested &&
            Number.isSafeInteger(requested) &&
            requested <= now &&
            now - requested < 60000
          ) {
            messages.unshift({
              key: 'test:' + requested,
              text: 'Teste de entrega do bot Polymarket · StakeFrame',
            });
          }
          for (const message of messages) {
            if (controller.signal.aborted) break;
            const key = createHash('sha256').update(message.key).digest('hex');
            const claim = await database.pool.query(
              'insert into integration.polymarket_paper_telegram_delivery (user_id,event_key) values ($1,$2) on conflict do nothing',
              [config.recipientUserId, key],
            );
            if (claim.rowCount !== 1) continue;
            try {
              await client.sendMessage(chatId, message.text, { stop: controller.signal });
            } catch {
              console.warn('POLYMARKET_PAPER_TELEGRAM_SEND_UNCONFIRMED');
            }
          }
        }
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
