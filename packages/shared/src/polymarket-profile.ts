import { z } from 'zod';

export const polymarketPositionTabs = ['OPEN', 'CLOSED'] as const;
export const polymarketProfileQuerySchema = z.object({
  status: z.enum(polymarketPositionTabs).default('OPEN'),
  cursor: z.string().min(1).max(4096).optional(),
});

const nullableAmount = z.number().finite().nullable();

export const polymarketProfileSchema = z.object({
  name: z.string(),
  positions: z.array(
    z.object({
      tokenId: z.string(),
      title: z.string(),
      outcome: z.string(),
      eventSlug: z.string(),
      activityAt: z.number().int().nonnegative().nullable(),
      entryPrice: nullableAmount,
      currentPrice: nullableAmount,
      entryCost: nullableAmount,
      pnl: nullableAmount,
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type PolymarketProfile = z.infer<typeof polymarketProfileSchema>;
