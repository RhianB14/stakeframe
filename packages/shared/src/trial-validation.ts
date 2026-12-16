import { z } from 'zod';
import { trialReconciliationSchema } from './trial-reconciliation.js';

const n = z.number();
export const TRIAL_COMPARISON_CUT = '2026-12-21';
const latestSelection = z.object({
  date: z.iso.date(),
  captured: n,
  current: n.int().min(0).max(20),
  previous: n.int().min(0).max(20),
});
export const trialSelectionSchema = z.object({
  expected: z.iso.date(),
  checked: n,
  state: z.enum(['paused', 'first', 'pending', 'overdue', 'late', 'ready']),
  latest: latestSelection.optional(),
});
export type TrialSelection = z.infer<typeof trialSelectionSchema>;

// A trial starts collecting today and first ranks completed days tomorrow.
// A short grace period allows the midnight scan to finish without a false alarm.
export function trialSelectionTiming(
  checked: number,
  created: number,
  active: boolean,
  captured?: number,
): Omit<TrialSelection, 'latest'> {
  const midnight = Math.floor((checked - 10800000) / 86400000) * 86400000 + 10800000;
  const expected = new Date(midnight).toISOString().slice(0, 10);
  const deadline = midnight + 10 * 60000;
  const state = !active
    ? 'paused'
    : created >= midnight
      ? 'first'
      : captured !== undefined && captured >= midnight && captured <= checked
        ? captured > deadline
          ? 'late'
          : 'ready'
        : checked > deadline
          ? 'overdue'
          : 'pending';
  return { expected, checked, state };
}
const openRisk = z.object({
  atRisk: n,
  offset: n,
  pairs: n,
  identified: n,
  incomplete: n,
});
const ledger = z.object({
  entries: n,
  closed: n,
  open: n,
  net: n,
  cost: n,
  gross: n,
  buyFees: n,
  sellFees: n,
  openFees: n,
  exposure: n,
  partial: n,
  marked: n,
  priced: n,
  missing: n,
  mismatch: n,
  unlinked: n,
  inferred: n,
  feeFree: n,
  feeEstimated: n,
});
const event = ledger.extend({
  risk: openRisk,
  key: z.string(),
  label: z.string(),
  wallets: n,
  sides: n,
  top: z.array(
    z.object({ market: z.string(), side: z.string(), entries: n, net: n, open: n, atRisk: n }),
  ),
});
const ranked = ledger.extend({
  wallet: z.string(),
  name: z.string(),
  days: n,
  events: n,
  goodDays: n,
  drawdown: n,
  drawdownRate: n,
  diversity: n,
  drag: n.nullable(),
  withoutBest: n,
  withoutEvent: n,
  score: n.nullable(),
  legacy: n.nullable(),
  points: z.array(n),
});
export const validationRules = z.object({
  stake: n,
  minOdd: n,
  maxOdd: n,
  maxOddDrop: n,
  paperCapital: n,
  minExitPrice: n,
  autoSell999: n,
  maxOpen: n,
  maxExposure: n,
});
const specialistLists = z.array(z.object({ category: z.string(), wallets: z.array(z.string()) }));
export const trialGroupSchema = z.object({
  version: z.literal(1),
  start: n,
  cut: n,
  captured: n,
  gaps: n,
  rules: validationRules,
  roster: n,
  rosterId: z.string(),
  origins: z.array(z.object({ wallet: z.string(), groups: z.array(z.string()) })),
  old: z.array(z.string()),
  selected: z.array(z.string()),
  specialists: specialistLists,
  // Older snapshots only recorded the categories supplied by the worker.
  specialistsByDiscipline: specialistLists.optional(),
  // A saved list must be replayed with the classification used at capture.
  disciplineVersion: z.literal(2).optional(),
});
export type TrialGroup = z.infer<typeof trialGroupSchema>;
export const validationLimits = [
  'event',
  'selection',
  'wallet',
  'category',
  'total',
  'daily',
  'weekly',
  'league',
  'positions',
] as const;
export const validationLimitSchema = z.string().regex(/^(?:\d{1,7}(?:\.\d{1,2})?,){8}\d{1,7}$/);
export const trialValidationSchema = z.object({
  start: n,
  now: n,
  cut: n,
  scope: z.string(),
  categories: z.array(z.string()),
  totals: ledger,
  risk: openRisk,
  queueStake: n.nullable(),
  scopeQueued: n,
  events: z.array(event),
  eventCount: n,
  portfolio: z.array(ranked),
  eligible: n,
  lossByFees: n,
  delay95: n.nullable(),
  median: n.nullable(),
  feed: n.nullable(),
  recent: n,
  windows: z.array(z.object({ kind: z.string(), state: z.string(), part: n, at: n })),
  queued: n,
  oldest: n.nullable(),
  health: z.array(z.object({ state: z.string(), kind: z.string(), count: n, latest: n })),
  dates: z.array(z.string()),
  group: trialGroupSchema.optional(),
  windowGaps: n.int().nonnegative().nullable().optional(),
  drift: z.boolean(),
  excluded: n,
  scenarios: z.array(
    z.object({
      name: z.string(),
      members: n.nullable(),
      entries: n,
      closed: n,
      cost: n,
      fees: n,
      net: n,
      cash: n,
      drawdown: n,
      peak: n,
      rejectedCash: n,
      rejectedBook: n,
      blocked: n,
      missing: n,
      causes: z.array(n),
      membersActive: n,
      reconciliation: trialReconciliationSchema.optional(),
      audit: z
        .object({
          considered: n,
          withoutBook: n,
          unverifiedEntries: n,
          committed: n,
          skippedCost: n,
          skippedClosed: n,
          skippedNet: n,
          withoutBestEvent: n.nullable(),
        })
        .optional(),
    }),
  ),
  forward: z.array(
    z.object({
      wallet: z.string(),
      name: z.string(),
      old: n,
      rank: n,
      entries: n,
      closed: n,
      net: n,
      cost: n,
    }),
  ),
});
export type TrialValidation = z.infer<typeof trialValidationSchema>;
export type ValidationLedger = z.infer<typeof ledger>;
export type ValidationRank = z.infer<typeof ranked>;
