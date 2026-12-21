import { z } from 'zod';
import { polymarketWalletSchema } from './polymarket-alerts.js';

export const recommendationDays = [14, 30, 60] as const;
export const recommendationMinimumPositions = 20;
export const recommendationCategorySchema = z.enum(['OVERALL', 'SPORTS', 'ESPORTS']);
export const recommendationSortSchema = z.enum([
  'consistency',
  'units',
  'roi',
  'profit',
  'drawdown',
  'concentration',
  'positions',
  'activity',
]);
const dimension = z.string().trim().max(100);
export const recommendationFiltersSchema = z.object({
  category: recommendationCategorySchema.default('OVERALL'),
  days: z.coerce
    .number()
    .pipe(z.union([z.literal(14), z.literal(30), z.literal(60)]))
    .default(30),
  sport: dimension.default(''),
  league: dimension.default(''),
  market: dimension.default(''),
});
export const recommendationListQuerySchema = recommendationFiltersSchema.extend({
  omitOptions: z.literal('1').optional(),
  q: z.string().trim().max(100).default(''),
  view: z.enum(['eligible', 'all', 'following']).default('eligible'),
  sort: recommendationSortSchema.default('consistency'),
  minPositions: z.coerce.number().int().min(0).max(1000).default(recommendationMinimumPositions),
  activeDays: z.coerce.number().int().min(0).max(60).default(0),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const recommendationCompareQuerySchema = recommendationFiltersSchema.extend({
  wallets: z.string().regex(/^0x[0-9a-f]{40}(?:,0x[0-9a-f]{40}){0,2}$/i),
});
export const recommendationLookupSchema = z.strictObject({ wallet: polymarketWalletSchema });
export const recommendationLookupResultSchema = z.object({ queued: z.boolean() });
export const recommendationCopySchema = z.strictObject({ active: z.boolean() });

const choice = z.object({ value: z.string(), label: z.string() });
export const recommendationOptionsSchema = z.object({
  sports: z.array(choice),
  leagues: z.array(choice),
  markets: z.array(choice),
});
export type RecommendationOptions = z.infer<typeof recommendationOptionsSchema>;
export const recommendationCoverageSchema = z.enum(['pending', 'complete', 'partial', 'failed']);
export const recommendationMetricsSchema = z.object({
  positions: z.number().int().nonnegative(),
  profit: z.number(),
  invested: z.number().nonnegative(),
  roi: z.number().nullable(),
  units: z.number(),
  drawdown: z.number().nonnegative(),
  positiveWeeks: z.number().int().nonnegative(),
  activeWeeks: z.number().int().nonnegative(),
  bestShare: z.number().nullable(),
  lastActivity: z.number().int().nonnegative().nullable(),
  curve: z.array(z.object({ at: z.number().int().nonnegative(), units: z.number() })).optional(),
});
export const recommendationItemSchema = z.object({
  wallet: polymarketWalletSchema,
  name: z.string(),
  coverage: recommendationCoverageSchema,
  freshness: z.enum(['current', 'previous', 'stale', 'unknown']).optional(),
  nextCheckAt: z.iso.datetime().nullable().optional(),
  updatedAt: z.iso.datetime().nullable(),
  coveredFrom: z.number().int().nonnegative().nullable(),
  following: z.boolean(),
  copying: z.boolean(),
  metrics: recommendationMetricsSchema.nullable(),
});
export const recommendationListSchema = z.object({
  items: z.array(recommendationItemSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  coverage: z.object({
    candidates: z.number().int().nonnegative(),
    complete: z.number().int().nonnegative(),
    partial: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    lastUpdate: z.iso.datetime().nullable(),
    queue: z
      .object({
        asOf: z.iso.datetime(),
        due: z.number().int().nonnegative(),
        stale: z.number().int().nonnegative(),
        updatedHour: z.number().int().nonnegative(),
        retriesDue: z.number().int().nonnegative(),
        nextRetryAt: z.iso.datetime().nullable(),
        oldestDueAt: z.iso.datetime().nullable(),
      })
      .optional(),
  }),
  options: recommendationOptionsSchema,
});
export const recommendationBotSchema = z.object({
  signals: z.number().int().nonnegative(),
  confirmed: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  reasons: z.array(z.object({ reason: z.string(), count: z.number().int().positive() })),
  oddsSamples: z.number().int().nonnegative(),
  meanSignalOdd: z.number().nullable(),
  meanExecutedOdd: z.number().nullable(),
  meanOddChange: z.number().nullable(),
  latencySamples: z.number().int().nonnegative(),
  meanLatencySeconds: z.number().nullable(),
  realizedCount: z.number().int().nonnegative(),
  realizedPnl: z.number().nullable(),
  realizedRoi: z.number().nullable().optional(),
  blocked: z.number().int().nonnegative().optional(),
  knownEntryFees: z.number().nonnegative().nullable(),
  feeSamples: z.number().int().nonnegative(),
});
export const recommendationComparisonSchema = z.object({
  items: z.array(recommendationItemSchema.extend({ bot: recommendationBotSchema })),
});

export type RecommendationFilters = z.infer<typeof recommendationFiltersSchema>;
export type RecommendationListQuery = z.infer<typeof recommendationListQuerySchema>;
export type RecommendationItem = z.infer<typeof recommendationItemSchema>;
export type RecommendationMetrics = z.infer<typeof recommendationMetricsSchema>;
export type RecommendationBotMetrics = z.infer<typeof recommendationBotSchema>;
export type RecommendationCoverage = z.infer<typeof recommendationCoverageSchema>;

export function recommendationLevel({
  coverage,
  metrics,
  freshness,
}: Pick<RecommendationItem, 'coverage' | 'metrics' | 'freshness'>) {
  if (
    coverage !== 'complete' ||
    (freshness && freshness !== 'current') ||
    !metrics ||
    metrics.positions < recommendationMinimumPositions
  )
    return 'insufficient';
  if (metrics.profit <= 0 || metrics.units <= 0) return 'low';
  const consistency = (1 + metrics.positiveWeeks) / (2 + metrics.activeWeeks);
  return metrics.activeWeeks >= 2 && consistency >= 2 / 3 ? 'high' : 'moderate';
}

export const daySeconds = 86_400;
export function recommendationStart(atMs: number, days: number) {
  return (Math.floor(atMs / (daySeconds * 1000)) - days + 1) * daySeconds;
}
