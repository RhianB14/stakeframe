import { z } from 'zod';

const tag = z.object({ slug: z.string().min(1).max(100), label: z.string().min(1).max(100) });
const event = z.object({
  slug: z.string(),
  tags: z.array(tag).nullish(),
  startTime: z.string().nullish(),
  eventDate: z.iso.date().nullish().catch(undefined),
  finishedTimestamp: z.string().nullish(),
  live: z.boolean().nullish(),
  seriesSlug: z.string().nullish().catch(undefined),
  series: z
    .array(z.object({ slug: z.string(), title: z.string().nullish() }))
    .nullish()
    .catch(undefined),
  markets: z
    .array(
      z.object({
        clobTokenIds: z.string().nullish(),
        gameStartTime: z.string().nullish(),
        feesEnabled: z.boolean().nullish(),
        sportsMarketType: z.string().nullish().catch(undefined),
        feeSchedule: z
          .object({ rate: z.number().min(0).max(1), exponent: z.number().min(0).max(10) })
          .nullish(),
      }),
    )
    .nullish(),
});
export const polymarketEventSourceSchema = z.array(event).max(25);
export type PolymarketSourceEvent = z.infer<typeof event>;
export type PolymarketSourceEventTag = z.infer<typeof tag>;
