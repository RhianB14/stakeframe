import { z } from 'zod';

const strategy = z.enum(['ai', 'smart', 'both']);
const stamp = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const clutchAlertSchema = z.strictObject({
  id: stamp,
  sent: stamp,
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,155}$/),
  side: z.string().trim().min(1).max(110),
  price: z.number().positive().lt(1),
  probability: z.number().positive().lte(1),
  confidence: z.number().int().min(1).max(5),
});
export const clutchBatchSchema = z.strictObject({
  sampled: stamp,
  wallets: z
    .array(z.string().regex(/^0x[0-9a-f]{40}$/))
    .min(1)
    .max(256)
    .optional(),
  alerts: z.array(clutchAlertSchema).max(8),
});
export type ClutchBatch = z.infer<typeof clutchBatchSchema>;
export type ClutchAlert = z.infer<typeof clutchAlertSchema>;
export type ClutchSession = {
  since: number;
  wallets: string[];
  inbox: ClutchAlert[];
  resumedAt?: number;
  sampled: number;
  cycle: number;
  head: number;
  gaps: number;
  recentIds: number[];
};
export const clutchReportSchema = z.object({
  since: stamp,
  cycle: z.number(),
  sampled: stamp,
  gaps: z.number(),
  wallets: z.number(),
  totals: z.array(
    z.object({
      strategy,
      open: z.number(),
      closed: z.number(),
      queued: z.number(),
      skipped: z.number(),
      wins: z.number(),
      net: z.number(),
      cash: z.number(),
      cost: z.number(),
      fees: z.number(),
    }),
  ),
  comparison: z
    .object({
      paired: z.number(),
      ai: z.number(),
      smart: z.number(),
      both: z.number(),
      forecasts: z.number(),
      brier: z.number().nullable(),
      market: z.number().nullable(),
      execution: z.number().nullable().optional(),
      bins: z.array(z.object({ n: z.number(), forecast: z.number(), observed: z.number() })),
    })
    .optional(),
  matched: z.number(),
  rows: z.array(
    z.object({
      strategy,
      signal: stamp,
      market: z.string(),
      side: z.string(),
      category: z.string(),
      token: z.string(),
      stage: z.enum(['queue', 'open', 'closed', 'skipped']),
      price: z.number(),
      at: stamp.optional(),
      settled: stamp.optional(),
      odd: z.number().optional(),
      pnl: z.number().optional(),
      stake: z.number().optional(),
      fees: z.number().optional(),
      reason: z.string().optional(),
      probability: z.number().optional(),
      confidence: z.number().optional(),
      edge: z.number().optional(),
      source: z.string().optional(),
      smartAt: stamp.optional(),
      aiAt: stamp.optional(),
    }),
  ),
});
export type ClutchReport = z.infer<typeof clutchReportSchema>;
