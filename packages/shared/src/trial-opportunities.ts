import { z } from 'zod';

export const auditCauses = [
  'liquidity',
  'odds',
  'cash',
  'time',
  'data',
  'limits',
  'other',
] as const;
export const auditStates = [
  'win',
  'loss',
  'flat',
  'pending',
  'unknown',
  'copied',
  'duplicate',
] as const;
export const auditLimits = z
  .string()
  .regex(/^\d{1,4}(?:\.\d{1,4})?(,\d{1,4}(?:\.\d{1,4})?){2}$/)
  .refine((value) => {
    const [min = 0, max = 0, drop = -1] = value.split(',').map(Number);
    return min >= 1 && max >= min && max <= 1000 && drop >= 0 && drop <= 1000;
  });
const n = z.number(),
  count = n.int().nonnegative();
const limits = z.object({ min: n, max: n, drop: n });
const totals = z.object({
  win: count,
  loss: count,
  flat: count,
  pending: count,
  cost: n,
  fees: n,
  net: n,
});
const fill = z.object({ at: n, stake: n, odd: n, fees: n });
export const opportunitySchema = z.object({
  asOf: n,
  since: n,
  categories: z.array(z.string()),
  count,
  page: count,
  size: count,
  skipped: count,
  entered: count,
  paired: count,
  meanDrop: n.nullable(),
  worse: count,
  seenCount: count,
  seenP95: n.nullable(),
  copyCount: count,
  copyP95: n.nullable(),
  cycles: z.array(
    z.object({
      backup: z.enum(['ready', 'running', 'failed', 'overdue', 'unknown']),
      count,
      slow: count,
      p95: n,
    }),
  ),
  breakdown: z.array(z.object({ cause: z.enum(auditCauses), count })),
  base: limits.nullable(),
  limits: limits.nullable(),
  sample: totals.extend({ unknown: count, copied: count, duplicate: count }),
  scenario: totals.extend({ eligible: count, observed: count }),
  items: z
    .array(
      z.object({
        wallet: z.string(),
        name: z.string(),
        market: z.string(),
        side: z.string(),
        category: z.string(),
        signal: n,
        seen: n.nullable(),
        attempts: count.nullable(),
        reason: z.string(),
        cause: z.enum(auditCauses),
        leader: n.nullable(),
        quote: fill.nullable(),
        kind: z.enum(['capital', 'smaller', 'price']).nullable(),
        payout: n.nullable(),
        resolved: n.nullable(),
        net: n.nullable(),
        state: z.enum(auditStates),
        test: fill.extend({ floor: n, allowed: z.boolean() }).nullable(),
      }),
    )
    .max(20),
});
export type OpportunityReport = z.infer<typeof opportunitySchema>;
export type AuditFill = { at: number; stake: number; odd: number; fees: number; floor: number };
