import { z } from 'zod';

export const polymarketPositionTabs = ['OPEN', 'CLOSED'] as const;
export const polymarketProfileQuerySchema = z.object({
  status: z.enum(polymarketPositionTabs).default('OPEN'),
  cursor: z.string().min(1).max(4096).optional(),
  start: z.coerce.number().int().positive().optional(),
});

const nullableAmount = z.number().finite().nullable();

const profilePosition = z.object({
  tokenId: z.string(),
  title: z.string(),
  outcome: z.string(),
  eventSlug: z.string(),
  activityAt: z.number().int().nonnegative().nullable(),
  entryPrice: nullableAmount,
  currentPrice: nullableAmount,
  entryCost: nullableAmount,
  pnl: nullableAmount,
});

export const polymarketProfileSchema = z.object({
  name: z.string(),
  positions: z.array(profilePosition),
  resolvedPositions: z.array(profilePosition).optional(),
  nextCursor: z.string().nullable(),
  snapshot: z
    .object({
      refreshedAt: z.iso.datetime(),
      complete: z.boolean(),
      roi: z.number().finite().nullable(),
    })
    .optional(),
});
export type PolymarketProfile = z.infer<typeof polymarketProfileSchema>;

const sourcePosition = z.object({
  proxy_wallet: z.string(),
  status: z.string().nullish(),
  redeemable: z.boolean().nullish(),
  token_id: z.string(),
  title: z.string().nullish(),
  outcome: z.string().nullish(),
  event_slug: z.string().nullish(),
  last_event_at: z.number().int().nonnegative().nullish(),
  name: z.string().nullish(),
  total_size: z.number().finite().nonnegative().nullish(),
  avg_price: z.number().finite().nullish(),
  current_price: z.number().finite().nullish(),
  entry_cost_usdc: z.number().finite().nullish(),
  realized_pnl: z.number().finite().nullish(),
  total_pnl: z.number().finite().nullish(),
});
export const polymarketSourcePositionPageSchema = z.object({
  data: z.array(sourcePosition).max(50).nullable(),
  pagination: z.object({ next_cursor: z.string().min(1).max(4096).nullable() }),
});
