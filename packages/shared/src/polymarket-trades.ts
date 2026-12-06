import { z } from 'zod';

const amount = z.number().finite().nonnegative();
export const polymarketTradeSchema = z.object({
  id: z.string(),
  wallet: z.string(),
  timestamp: z.number().int().nonnegative(),
  market: z.string(),
  eventSlug: z.string(),
  tokenId: z.string(),
  outcome: z.string(),
  side: z.enum(['BUY', 'SELL']),
  price: amount.max(1),
  quantity: amount,
});
export type PolymarketTrade = z.infer<typeof polymarketTradeSchema>;
export const polymarketTradeAlertModeSchema = z.enum(['off', 'all', 'above-average']);
export type PolymarketTradeAlertMode = z.infer<typeof polymarketTradeAlertModeSchema>;
export const polymarketTradeAlertSchema = z.object({ mode: polymarketTradeAlertModeSchema });

export const polymarketTradeFeedSchema = z.object({
  alertMode: polymarketTradeAlertModeSchema,
  updatedAt: z.iso.datetime().nullable(),
  deliveries: z
    .array(
      z.object({
        id: z.string(),
        market: z.string(),
        at: z.iso.datetime(),
        status: z.enum([
          'sent',
          'unconfirmed',
          'claimed',
          'exposure',
          'quiet_hours',
          'daily_limit',
        ]),
      }),
    )
    .optional(),
  trades: z
    .array(
      polymarketTradeSchema.extend({
        tags: z.array(z.object({ slug: z.string(), label: z.string() })),
        exposure: z.object({ multiple: amount, sample: z.number().int().positive() }).nullable(),
      }),
    )
    .max(250),
});

export function polymarketExposureStake(multiple: number): 0.5 | 1 | 1.5 {
  return multiple < 0.75 ? 0.5 : multiple > 1.25 ? 1.5 : 1;
}

export const polymarketRecentVolumeSchema = z.object({ volume: amount, complete: z.boolean() });

export const polymarketRegionCheckSchema = z.object({
  status: z.enum(['allowed', 'blocked', 'unavailable']),
  country: z.string().length(2).nullable(),
});
