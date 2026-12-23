import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  createNotificationService,
  createPolymarketAlertsService,
  createPolymarketTradeStore,
  createPolymarketRankingStore,
  createTenantContext,
  systemOrganizationContext,
  type Database,
} from '@stakeframe/db';
import {
  polymarketTradeSchema,
  polymarketExposureStake,
  type PolymarketTrade,
} from '@stakeframe/shared';

import {
  favoriteTradeIntervalMs,
  pollWallets,
  remainingDelay,
  tradeRetryDelay,
} from './polymarket-cadence.js';
import { snapshotRefresh } from './polymarket-snapshots.js';
import { createTelegramClient } from './telegram.js';
import { createPolymarketTipCategoryResolver } from './polymarket-tip-category.js';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';

const tradePage = z.object({
  data: z
    .array(
      z.object({
        proxy_wallet: z.string(),
        timestamp: z.number().int(),
        title: z.string().nullish(),
        event_slug: z.string().nullish(),
        token_id: z.string(),
        outcome: z.string().nullish(),
        side: z.enum(['BUY', 'SELL']),
        price: z.number(),
        size: z.number(),
        transaction_hash: z.string().min(1),
      }),
    )
    .max(250)
    .nullable(),
  pagination: z.object({ next_cursor: z.string().min(1).max(4096).nullable() }),
});

const OVERLAP_SECONDS = 120;

export function startPolymarketTradeFeed(
  database: Database,
  telegram: PolymarketTelegramConfig | null,
  deferHistory = () => false,
) {
  const store = createPolymarketTradeStore(database);
  const rankings = createPolymarketRankingStore(database);
  let favoriteWallets: string[] = [];
  const alerts = createPolymarketAlertsService(database);
  const notifications = createNotificationService(database);
  const tenants = createTenantContext(database);
  const controller = new AbortController();
  const resolveTipCategory = createPolymarketTipCategoryResolver(controller.signal);
  let resumeAt = 0;

  async function sync(wallet: string, cappedEnd?: number) {
    const now = Math.floor(Date.now() / 1000);
    const checkpoint = await store.cursor(wallet);
    const start = checkpoint === null ? now - 86400 : Math.max(1, checkpoint - OVERLAP_SECONDS);
    const end = cappedEnd ?? Math.min(now, checkpoint === null ? now : checkpoint + 3600);
    const trades: PolymarketTrade[] = [];
    const occurrences = new Map<string, number>();
    const cursors = new Set<string>();
    const url = new URL('https://data-api.polymarket.com/v2/trades');
    url.search = new URLSearchParams({
      user: wallet,
      limit: '250',
      start: String(start),
      end: String(end),
      taker_only: 'false',
    }).toString();
    for (let page = 0; page < 20; page += 1) {
      if (controller.signal.aborted || Date.now() < resumeAt) return;
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      });
      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          const now = Date.now();
          resumeAt = Math.max(
            resumeAt,
            now + tradeRetryDelay(response.headers.get('Retry-After'), now),
          );
        }
        await response.body?.cancel();
        throw new Error('POLYMARKET_TRADE_FETCH_FAILED');
      }
      const result = tradePage.parse(await response.json());
      for (const row of result.data ?? []) {
        if (row.proxy_wallet.toLowerCase() !== wallet)
          throw new Error('POLYMARKET_TRADE_WALLET_MISMATCH');
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify([
              wallet,
              row.transaction_hash.toLowerCase(),
              row.token_id,
              row.side,
              row.timestamp,
              row.price,
              row.size,
            ]),
          )
          .digest('hex');
        // A transaction can contain multiple otherwise identical fills.
        const occurrence = (occurrences.get(fingerprint) ?? 0) + 1;
        occurrences.set(fingerprint, occurrence);
        const id = fingerprint + '-' + occurrence;
        trades.push(
          polymarketTradeSchema.parse({
            id,
            wallet,
            timestamp: row.timestamp,
            observedAt: Date.now(),
            market: row.title || 'Mercado sem título',
            eventSlug: row.event_slug ?? '',
            tokenId: row.token_id,
            outcome: row.outcome || '—',
            side: row.side,
            price: row.price,
            quantity: row.size,
          }),
        );
      }
      const cursor = result.pagination.next_cursor;
      if (cursor === null) {
        await store.record(wallet, end, trades);
        return;
      }
      if (cursors.has(cursor)) throw new Error('POLYMARKET_TRADE_CURSOR_LOOP');
      cursors.add(cursor);
      url.searchParams.set('cursor', cursor);
    }
    const midpoint = Math.floor((start + end) / 2);
    if (midpoint <= (checkpoint ?? start)) throw new Error('POLYMARKET_TRADE_WINDOW_INCOMPLETE');
    if (!controller.signal.aborted && Date.now() >= resumeAt) await sync(wallet, midpoint);
  }

  let resumeWallet: string | undefined;
  async function tick() {
    const copying = new Set<string>();
    const wallets = new Set<string>();
    for (const org of await tenants.listOrganizations()) {
      const context = systemOrganizationContext(org.organizationId);
      const user = await notifications.recipientOf(context);
      for (const favorite of (await alerts.listFavorites(context, user)).favorites) {
        const wallet = favorite.proxyWallet.toLowerCase();
        if (!favorite.tipsPaused) copying.add(wallet);
        wallets.add(wallet);
      }
    }
    favoriteWallets = [...wallets];
    const pending = [...copying, ...favoriteWallets.filter((wallet) => !copying.has(wallet))];
    const offset = resumeWallet ? pending.indexOf(resumeWallet) : 0;
    if (offset > 0) pending.push(...pending.splice(0, offset));
    const count = await pollWallets(
      pending,
      () => !controller.signal.aborted && Date.now() >= resumeAt,
      async (wallet) => {
        try {
          await sync(wallet);
        } catch {
          if (!controller.signal.aborted) console.warn('POLYMARKET_TRADE_SYNC_FAILED');
        }
      },
    );
    resumeWallet = pending[count];
  }

  const task = (async () => {
    while (!controller.signal.aborted) {
      const started = Date.now();
      if (started >= resumeAt) {
        try {
          await tick();
        } catch {
          console.warn('POLYMARKET_TRADE_TICK_FAILED');
        }
      }
      await delay(
        remainingDelay(Date.now(), started, favoriteTradeIntervalMs, resumeAt),
        undefined,
        {
          signal: controller.signal,
        },
      ).catch(() => undefined);
    }
  })();
  async function notify(config: PolymarketTelegramConfig) {
    const client = createTelegramClient(config);

    const now = new Date();
    const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
    const decimal = new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const confidence = { 0.5: '▮ Baixa', 1: '▮▮ Média', 1.5: '▮▮▮ Alta' } as const;
    const escapeHtml = (text: string) =>
      text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
    for (const org of await tenants.listOrganizations()) {
      const context = systemOrganizationContext(org.organizationId);
      const userId = await notifications.recipientOf(context);
      const { organizationId } = context;
      const pref = await store.alertPreference(organizationId, userId);
      if (!pref || pref.mode === 'off') continue;
      if (userId !== config.recipientUserId) continue;
      const { favorites } = await alerts.listFavorites(context, userId);
      const byWallet = new Map(
        favorites.map((favorite) => [favorite.proxyWallet.toLowerCase(), favorite]),
      );
      const { trades } = await store.recent([...byWallet.keys()]);
      for (const trade of trades.reverse()) {
        if (controller.signal.aborted) return;
        const favorite = byWallet.get(trade.wallet);
        if (
          !favorite ||
          (favorite.alertsPaused ?? favorite.tipsPaused) ||
          trade.side !== 'BUY' ||
          trade.timestamp * 1000 <
            Math.max(
              now.getTime() - 120_000,
              pref.updated_at.getTime(),
              Date.parse(favorite.createdAt),
            )
        )
          continue;
        const allowInitial = pref.mode !== 'above-average' || (trade.exposure?.multiple ?? 0) > 1;
        const category = favorite.tipCategory ?? 'ALL';
        if (category !== 'ALL') {
          const marketCategory = resolveTipCategory(trade.eventSlug);
          const matches =
            category === 'SPORTS_AND_ESPORTS'
              ? marketCategory === 'SPORTS' || marketCategory === 'ESPORTS'
              : marketCategory === category;
          if (!matches) continue;
        }
        const delivery = await store.claimDelivery({
          organizationId,
          userId,
          trade,
          mode: pref.mode,
          since: new Date(favorite.createdAt),
          allowInitial,
        });
        if (!delivery) {
          if (!allowInitial)
            await store.recordTipDecision(organizationId, userId, trade.id, 'exposure');
          continue;
        }
        const price = delivery.average_price;
        const exposureUnits =
          trade.exposure && trade.exposure.sample >= 10
            ? polymarketExposureStake(trade.exposure.multiple)
            : null;
        const suggestedUnits = `<b>${decimal.format(exposureUnits ?? 0.5)} U</b>`;
        const confidenceLabel =
          exposureUnits === null ? 'Sem base histórica' : confidence[exposureUnits];
        const stakeLine = delivery.reinforcement
          ? `<b>Unidade adicional sugerida:</b> ${suggestedUnits} · ${confidenceLabel}`
          : `<b>Confiança:</b> ${confidenceLabel} · ${suggestedUnits}`;
        const marketLink = trade.eventSlug
          ? `https://polymarket.com/event/${encodeURIComponent(trade.eventSlug)}`
          : null;
        let delivered = false;
        try {
          await client.sendMessage(
            config.chatId,
            [
              `🎯 <b>${escapeHtml(favorite.userName.trim().replace(/^@+\s*/, '') || trade.wallet)}</b>`,
              ...(delivery.reinforcement ? ['<b>Reforço</b>'] : []),
              escapeHtml(trade.market.slice(0, 500)),
              '',
              `<b>Lado:</b> ${escapeHtml(trade.outcome.slice(0, 150))}`,
              `<b>${delivery.reinforcement ? 'Cotação média' : 'Cotação'}:</b> ${percent.format(price)}${price > 0 ? ` (Odd ${decimal.format(1 / price)})` : ''}`,
              `<b>${delivery.reinforcement ? 'Investido acumulado' : 'Investido'}:</b> ${usd.format(delivery.total)}`,
              stakeLine,
              ...(marketLink ? ['', `🔗 <a href="${escapeHtml(marketLink)}">Ver mercado</a>`] : []),
            ].join('\n'),
            { html: true, stop: controller.signal },
          );
          delivered = true;
        } catch {
          // A transport failure can occur after Bot API acceptance.
          console.warn('POLYMARKET_TRADE_DELIVERY_UNCONFIRMED');
        }
        await store.completeDelivery(organizationId, userId, trade.id, delivered);
        if (delivered) {
          console.info(
            'POLYMARKET_TIP_DELIVERY_LATENCY_MS',
            Math.max(0, Date.now() - trade.timestamp * 1000),
          );
        }
      }
    }
  }

  const snapshots = (async () => {
    const refresh = snapshotRefresh(rankings, controller.signal, deferHistory);
    while (!controller.signal.aborted) {
      await delay(60_000, undefined, { signal: controller.signal }).catch(() => undefined);
      if (controller.signal.aborted) break;
      try {
        await refresh(favoriteWallets);
      } catch {
        if (!controller.signal.aborted) console.warn('POLYMARKET_POSITION_SNAPSHOT_TICK_FAILED');
      }
    }
  })();
  const deliveries = telegram
    ? (async () => {
        while (!controller.signal.aborted) {
          try {
            await notify(telegram);
          } catch {
            if (!controller.signal.aborted) console.warn('POLYMARKET_TRADE_DELIVERY_TICK_FAILED');
          }
          await delay(favoriteTradeIntervalMs, undefined, { signal: controller.signal }).catch(
            () => undefined,
          );
        }
      })()
    : undefined;

  return {
    async stop() {
      controller.abort();
      await Promise.all([task, deliveries, snapshots]);
    },
  };
}
