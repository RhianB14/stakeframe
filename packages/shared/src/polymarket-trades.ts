import { z } from 'zod';
import { copySportSchema } from './polymarket-copy-sports.js';
import { scheduleSource } from './market-schedule.js';
import { capitalReportSchema, efficiencySchema } from './trial-capital.js';
import { auditCauses, auditStates, auditLimits, opportunitySchema } from './trial-opportunities.js';

const eventDateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});
export function formatPolymarketEventTime(startsAt?: string, eventDate?: string) {
  if (startsAt) return eventDateTime.format(new Date(startsAt));
  if (eventDate) return eventDate.split('-').reverse().join('/') + ' · Hora a definir';
  return 'Horário do jogo indisponível';
}

const amount = z.number().finite().nonnegative();
export const signalSourceSchema = z.enum([
  'Bot automatizado',
  'BOT DO FM',
  'Pomet Chasing',
  'Pomet Consensus',
]);
export type SignalSource = z.infer<typeof signalSourceSchema>;
export const polymarketTradeSchema = z.object({
  observedAt: z.number().int().nonnegative().optional(),
  signalSource: signalSourceSchema.optional(),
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
const tradeWithMarketData = polymarketTradeSchema.extend({
  copySport: copySportSchema.optional(),
  fee: z.object({ rate: amount.max(1), exponent: amount.max(10) }).optional(),
  eventDate: z.iso.date().optional(),
  timing: z
    .object({ startsAt: z.iso.datetime(), phase: z.enum(['pregame', 'live', 'unknown']) })
    .optional(),
  tags: z.array(z.object({ slug: z.string(), label: z.string() })),
  exposure: z.object({ multiple: amount, sample: z.number().int().positive() }).nullable(),
});
const liquidityWait = z.object({
  account: z.string().regex(/^0x[\da-f]{40}$/i),
  trade: tradeWithMarketData.extend({ side: z.literal('BUY') }),
  queuedAt: amount,
  expiresAt: amount,
});
export type PolymarketLiquidityWait = z.infer<typeof liquidityWait>;
const paperEntry = z.object({
  observedAt: amount.optional(),
  signalSource: signalSourceSchema.optional(),
  id: z.string(),
  token: z.string(),
  wallet: z.string(),
  market: z.string(),
  sport: z.string().optional(),
  side: z.string(),
  trader: z.string(),
  at: z.number(),
  odd: z.number(),
  stake: z.number(),
  reason: z.string().optional(),
  executionAttempts: z.number().int().nonnegative().optional(),
  decisionAt: amount.optional(),
  ruleAtDecision: z
    .object({
      stake: amount,
      minOdd: amount,
      maxOdd: amount,
      maxOpen: amount,
      maxExposure: amount,
      maxOddDrop: amount,
    })
    .optional(),
  pnl: z.number().optional(),
  settledAt: z.number().optional(),
  settlementLoggedAt: z.number().optional(),
  exitPending: z.boolean().optional(),
  exit: z.object({ filled: z.number(), proceeds: z.number(), fingerprint: z.string() }).optional(),
  lastEntryAt: z.number().optional(),
  entryFees: z.number().optional(),
  feeSchedule: z.object({ rate: amount.max(1), exponent: amount.max(10) }).optional(),
  eventDate: z.iso.date().optional(),
  timing: z
    .object({ startsAt: z.iso.datetime(), phase: z.enum(['pregame', 'live', 'unknown']) })
    .optional(),
});
const paperSnapshot = z.object({
  settings: z.record(z.string(), z.number().finite()),
  startedAt: z.number().int().nullable(),
  entries: z.array(paperEntry),
  bankroll: z
    .object({
      initial: amount.optional(),
      sync: z
        .object({
          wallet: z.string().regex(/^0x[\da-f]{40}$/i),
          from: z.number().int().nonnegative(),
          checkedAt: z.number().int().nonnegative().optional(),
          issue: z.enum(['unavailable', 'wallet-changed']).optional(),
        })
        .optional(),
      movements: z.array(
        z.object({
          id: z.uuid(),
          kind: z.enum(['deposit', 'withdrawal']),
          amount: amount.positive(),
          at: z.number().int().nonnegative(),
          transactionHash: z
            .string()
            .regex(/^0x[\da-f]{64}$/i)
            .optional(),
        }),
      ),
    })
    .optional(),
  real: z
    .object({
      checkedAt: z.number().optional(),
      buyingPower: amount.optional(),
      dailyEquity: z
        .object({
          wallet: z.string().regex(/^0x[\da-f]{40}$/i),
          samples: z
            .array(
              z.object({
                day: z.iso.date(),
                checkedAt: z.number().int().nonnegative(),
                available: amount,
                portfolio: amount,
              }),
            )
            .max(366),
        })
        .optional(),
      balances: z
        .object({
          checkedAt: z.number().int().nonnegative(),
          available: amount.nullable(),
          portfolio: amount.nullable(),
          positionsValue: amount.nullable().optional(),
        })
        .optional(),
      rejected: z.array(paperEntry).optional(),
      blockedSignals: z.array(paperEntry).optional(),
      liquidityQueue: z.array(liquidityWait).max(250).optional(),
      annotations: z
        .record(
          z.string().min(1).max(160),
          z.object({
            label: z.string().trim().max(240),
            sport: z.string().trim().max(80),
            note: z.string().trim().max(1000),
            startsAt: z.iso.datetime().nullable().optional(),
            archived: z.boolean().optional(),
            signalSource: signalSourceSchema.nullish(),
          }),
        )
        .optional(),
      closedOnly: z.boolean().optional(),
      requestedAt: z.number().nullable(),
      issue: z.string().optional(),
      entries: z.array(
        paperEntry.extend({
          shares: amount,
          orderId: z.string(),
          signalOdd: amount.optional(),
          signalAt: amount.optional(),
          executedAt: amount.optional(),
          confirmedAt: amount.optional(),
          entryTransactions: z.array(z.string().regex(/^0x[\da-f]{64}$/i)).optional(),
          received: amount.optional(),
          marketResolvedAt: z.number().optional(),
          resolvedLoss: z.literal(true).optional(),
          closeReason: z.literal('auto-sell-999').optional(),
          sales: z
            .array(
              z.object({
                orderId: z.string(),
                at: amount,
                shares: amount.positive(),
                received: amount,
                target: z.boolean(),
                fee: amount.optional(),
                transactions: z.array(z.string().regex(/^0x[\da-f]{64}$/i)).optional(),
              }),
            )
            .optional(),
          saleChecks: z
            .array(
              z.object({
                intentId: z.string(),
                orderId: z.string().optional(),
                sentAt: amount.optional(),
                checkedAt: amount,
                status: z.enum(['pending', 'missing', 'rejected', 'confirmed']),
              }),
            )
            .optional(),
          targetSale: z
            .object({
              at: z.number(),
              orderId: z.string(),
              shares: amount.positive(),
              received: amount.positive(),
            })
            .optional(),
          closeOrderId: z.string().optional(),
          manualSales: z
            .array(
              z.object({
                shares: amount.optional(),
                received: amount.optional(),
                fee: amount.optional(),
                transactionHash: z.string().regex(/^0x[\da-f]{64}$/i),
                at: z.number().int().nonnegative(),
              }),
            )
            .optional(),
          redemptionTx: z
            .string()
            .regex(/^0x[\da-f]{64}$/i)
            .optional(),
        }),
      ),
    })
    .optional(),
  log: z
    .array(
      z.object({
        at: z.number(),
        title: z.string(),
        detail: z.string().optional(),
        lines: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  reinforcementSeen: z.array(z.string()).optional(),
  reinforcementPending: z.record(z.string(), z.number()).optional(),
});
export type RealPosition = NonNullable<z.infer<typeof paperSnapshot>['real']>['entries'][number];
export type RealBankroll = NonNullable<z.infer<typeof paperSnapshot>['bankroll']>;

export function positionEntryTime(row: Pick<RealPosition, 'executedAt' | 'confirmedAt' | 'at'>) {
  return row.executedAt ?? row.confirmedAt ?? row.at;
}

export function positionCost(row: Pick<RealPosition, 'stake' | 'entryFees'>) {
  return row.stake + (row.entryFees ?? 0);
}

type PositionBalance = Pick<RealPosition, 'odd' | 'stake' | 'entryFees' | 'exit' | 'pnl'> & {
  shares?: number;
};

export function positionBalance(row: PositionBalance) {
  const shares = row.shares ?? row.stake * row.odd;
  const remaining = row.pnl !== undefined ? 0 : Math.max(0, shares - (row.exit?.filled ?? 0));
  return {
    remaining,
    cost: shares > 0 ? positionCost(row) * (remaining / shares) : 0,
    // The executor can only submit sells in multiples of 0.01 shares.
    residual: Boolean(row.exit?.filled && remaining > 0 && remaining < 0.01 - 1e-9),
  };
}

export function positionState(row: PositionBalance) {
  const { remaining, residual } = positionBalance(row);
  return !remaining ? 'settled' : residual ? 'residual' : 'open';
}

export function displayedGameTime(timing: RealPosition['timing'], startsAt?: string | null) {
  return startsAt && startsAt !== timing?.startsAt
    ? { startsAt, phase: 'unknown' as const }
    : timing;
}

export function botPositionHref(orderId: string) {
  return '#bets?position=' + encodeURIComponent(orderId);
}

const trialAuditSchema = z.object({
  id: z.string(),
  parts: z.number().int().positive(),
  from: z.number(),
  entries: z.number(),
  stake: z.number(),
  fees: z.number(),
  closed: z.number(),
  net: z.number(),
  cost: z.number(),
  open: z.number(),
  eventNet: z.number().nullable(),
  eventCount: z.number().nullable(),
  differences: z.array(z.string()),
});
export type TrialAudit = z.infer<typeof trialAuditSchema>;
const trialPartSchema = z.object({
  part: z.number().int(),
  at: z.number(),
  reviewed: z.number().nullable(),
  audit: trialAuditSchema.nullable(),
});
export const telegramReceiptSchema = z.object({
  key: z.string(),
  kind: z.enum(['entry', 'close', 'sale', 'hourly', 'daily', 'test', 'trial-delay']).nullable(),
  orderId: z.string().nullable(),
  state: z.enum(['pending', 'sending', 'sent', 'failed', 'unconfirmed']),
  attempts: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime().nullable(),
  nextAttemptAt: z.iso.datetime().nullable(),
  messageId: z.number().int().positive().nullable(),
  issue: z.string().nullable(),
  destination: z.string().nullable(),
  canRetry: z.boolean(),
  trial: trialPartSchema.nullish(),
});
export const telegramReceiptReviewSchema = z.object({ reviewed: z.boolean() });
export const telegramReceiptRetrySchema = z.object({ queued: z.boolean() });
export const telegramReceiptPageSchema = z.object({
  items: z.array(telegramReceiptSchema),
  more: z.boolean(),
});
export type TelegramReceipt = z.infer<typeof telegramReceiptSchema>;

export const polymarketProfitPeriodSchema = z.enum(['1d', '1w', '1m', 'max']);
export type PolymarketProfitPeriod = z.infer<typeof polymarketProfitPeriodSchema>;
export const polymarketProfitQuerySchema = z.strictObject({ period: polymarketProfitPeriodSchema });
export const polymarketProfitSchema = z.object({
  wallet: z.string().regex(/^0x[0-9a-f]{40}$/),
  period: polymarketProfitPeriodSchema,
  asOf: z.number().int().positive(),
  tradePnl: z.number().finite().nullable(),
  economicPnl: z.number().finite().nullable(),
  feesPaid: z.number().finite().nullable(),
});
export type PolymarketProfit = z.infer<typeof polymarketProfitSchema>;

export const polymarketBotUptimeSchema = z.object({
  status: z.enum(['online', 'offline', 'paused', 'waiting', 'unconfigured']),
  minutes: z.number().int().nonnegative().nullable(),
});

import { trialLabSchema, entryAuditSchema } from './trial-lab.js';
import { clutchReportSchema } from './clutch-trial.js';
import {
  trialSelectionSchema,
  trialValidationSchema,
  validationLimitSchema,
} from './trial-validation.js';
import { specialtyFamilies, trialSpecialtiesSchema } from './trial-specialties.js';
export const trialScheduleEditSchema = z.strictObject({
  wallet: z.string().regex(/^0x[0-9a-f]{40}$/i),
  token: z.string().regex(/^\d{1,78}$/),
  at: z.number().int().positive(),
  started: z.iso.datetime(),
  // Either queue a fresh lookup or supply the owner's explicit BRT time.
  correction: z.union([
    z.literal('refresh'),
    z.iso.datetime({ offset: true }).regex(/^20\d\d-.*-03:00$/),
  ]),
});
export type TrialScheduleEdit = z.infer<typeof trialScheduleEditSchema>;
export const trialScheduleResultSchema = z.object({
  result: z.enum(['saved', 'queued', 'stale', 'paused']),
});
export const trialQuerySchema = z.strictObject({
  pairing: z.literal('1').optional(),
  pairFrom: z.iso.date().optional(),
  pairTo: z.iso.date().optional(),
  review: z.enum(['pending', 'conflict', 'unavailable', 'flexible']).optional(),
  ranking: z.enum(['start', 'finish', 'refresh']).optional(),
  revision: z.uuid().optional(),
  specialties: z.literal('1').optional(),
  family: z.enum(specialtyFamilies).optional(),
  league: z.string().trim().min(1).max(100).optional(),
  marketKind: z.string().trim().min(1).max(100).optional(),
  health: z.literal('1').optional(),
  capital: z.enum(['1', 'efficiency', 'opportunities']).optional(),
  auditCause: z.enum(auditCauses).optional(),
  auditState: z.enum(auditStates).optional(),
  auditLimits: auditLimits.optional(),
  validation: z.literal('1').optional(),
  freeze: z.iso.date().optional(),
  extend: z.literal('1').optional(),
  revised: z.literal('1').optional(),
  verified: z.literal('1').optional(),
  caps: validationLimitSchema.optional(),
  lab: z.enum(['day', 'week', 'run']).optional(),
  compare: z
    .string()
    .regex(/^0x[0-9a-f]{40}$/i)
    .optional(),
  clutch: z.enum(['all', 'ai', 'smart', 'both']).optional(),
  wallet: z
    .string()
    .regex(/^0x[0-9a-f]{40}$/i)
    .optional(),
  category: z.string().trim().min(1).max(100).optional(),
  stage: z.enum(['open', 'closed', 'queue', 'signals', 'skipped', 'repeat', 'entered']).optional(),
  day: z.iso.date().optional(),
  calendar: z.literal('1').optional(),
  month: z
    .string()
    .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
    .optional(),
  search: z.string().trim().min(1).max(120).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
});
export type TrialQuery = z.infer<typeof trialQuerySchema>;
const trialTotals = z.object({
  net: z.number(),
  cost: z.number(),
  fees: z.number(),
  open: z.number(),
  closed: z.number(),
  wins: z.number(),
  losses: z.number().optional(),
  invested: z.number().optional(),
  exposure: z.number().optional(),
  queued: z.number().optional(),
  oddsSum: z.number().optional(),
  btc: z.number(),
  last: z.number().nullable().optional(),
});
const pulseSchema = z.object({
  at: z.number(),
  outcome: z.enum(['ok', 'cursor', 'both', 'pagination', 'timeout', 'processing', 'feed']),
  ms: z.number(),
  pages: z.number(),
  books: z.number(),
  metadata: z.number(),
  report: z.boolean(),
  repaired: z.number().optional(),
  unresolved: z.number().optional(),
  recoveryFailed: z.boolean().optional(),
});
export const trialCoverageWait = 'Aguardando a conferência das vendas do tipster';
const trialHealthSchema = z.object({
  now: z.number(),
  active: z.boolean(),
  feed: z.number().nullable(),
  observedSince: z.number().nullable(),
  diagnostics: z
    .object({
      from: z.number(),
      skipped: z.number(),
      data: z.number(),
      failedReads: z.number(),
      unmatched: z.number(),
      coverage: z.number(),
      conflict: z.number(),
      impacted: z.number(),
      profiles: z
        .array(
          z.object({
            wallet: z.string(),
            name: z.string(),
            decided: z.number(),
            coverage: z.number(),
            data: z.number(),
            conflict: z.number(),
            waiting: z.number(),
            recovered: z.number(),
          }),
        )
        .optional(),
      recovered: z.number(),
      waiting: z.number(),
      clutchSample: z.number().nullable(),
      clutchCycle: z.number().nullable(),
      examples: z.array(
        z.object({
          at: z.number(),
          wallet: z.string(),
          name: z.string(),
          market: z.string(),
          side: z.string(),
          reason: z.string(),
          attempts: z.number().nullable(),
          marketRead: z.enum(['failed', 'unmatched']).nullable(),
        }),
      ),
    })
    .optional(),
  recoveryDay: z
    .object({
      from: z.number(),
      cycles: z.number(),
      incomplete: z.number(),
      repaired: z.number(),
      unresolved: z.number(),
      retries: z.number(),
      failed: z.number(),
    })
    .optional(),
  last: pulseSchema.nullable(),
  incidents: z.array(pulseSchema),
  infrastructure: z.object({
    cpu: z.number().nullable(),
    ram: z.number().nullable(),
    disk: z.number().nullable(),
    backup: z.enum(['ready', 'running', 'failed', 'overdue']).nullable(),
  }),
  hour: z.object({
    cycles: z.number(),
    partial: z.number(),
    failed: z.number(),
    feeds: z.number(),
    cursors: z.number(),
    pagination: z.number(),
    books: z.number(),
    metadata: z.number(),
    reports: z.number(),
    median: z.number().nullable(),
    p95: z.number().nullable(),
    normal: z.number().nullable(),
    during: z.number().nullable(),
    normalCount: z.number(),
    duringCount: z.number(),
    normalFailures: z.number().optional(),
    duringFailures: z.number().optional(),
    slow: z.number().optional(),
    peakCpu: z.number().nullable().optional(),
    peakRam: z.number().nullable().optional(),
  }),
  recent: z.object({
    signals: z.number(),
    entered: z.number(),
    skipped: z.number(),
    waiting: z.number(),
    repeated: z.number(),
    entries: z.number(),
    queue: z.number(),
    oldest: z.number().nullable(),
    open: z.number(),
    priced: z.number(),
    median: z.number().nullable(),
    p95: z.number().nullable(),
  }),
  delivery: trialValidationSchema.shape.health,
  windows: trialValidationSchema.shape.windows,
  batches: z
    .array(
      z.object({
        at: z.number(),
        kind: z.enum(['entry', 'hourly', 'daily']),
        audit: trialAuditSchema.nullable(),
        incomplete: z.boolean(),
        items: z.array(
          z.object({
            part: z.number(),
            state: telegramReceiptSchema.shape.state,
            reviewed: z.number().nullable(),
            key: z.string(),
          }),
        ),
      }),
    )
    .optional(),
});
const dataRetrySchema = z.object({
  reason: z.string(),
  firstAt: z.number(),
  retries: z.number().int().nonnegative(),
  nextAt: z.number().optional(),
});
export type TrialDataRetry = z.infer<typeof dataRetrySchema>;
const trialCycle = {
  cycle: z.number().int().positive().optional(),
  previousSettled: z.number().optional(),
};

export const trialReportSchema = z.object({
  // A single profile, independent of the regular ledger's page and status.
  // If limited, no partial rows are returned or used for comparisons.
  pairing: z
    .object({
      wallet: z.string(),
      category: z.string().nullable(),
      from: z.iso.date().nullable(),
      to: z.iso.date().nullable(),
      asOf: z.iso.datetime(),
      limited: z.boolean(),
    })
    .optional(),
  // Only opt-in ranking reads can carry a preview or a patch. A negative
  // reference points into this response (-1 = first new row), others into base.
  transfer: z
    .object({
      revision: z.uuid(),
      preview: z.number().int().nonnegative().optional(),
      patch: z
        .object({
          base: z.uuid(),
          results: z.array(z.number().int()),
          members: z.array(z.number().int()),
        })
        .optional(),
    })
    .optional(),
  health: trialHealthSchema.optional(),
  capital: capitalReportSchema.optional(),
  efficiency: efficiencySchema.optional(),
  opportunities: opportunitySchema.optional(),
  coverage: z
    .object({
      since: z.number(),
      repaired: z.number(),
      unresolved: z.number(),
      pending: z.number(),
      oldest: z.number().nullable(),
      lastRepair: z.number().nullable(),
      lastLoss: z.number().nullable(),
      lastFailure: z.number().nullable(),
    })
    .optional(),
  clutch: clutchReportSchema.optional(),
  experiment: trialLabSchema.optional(),
  selection: trialSelectionSchema.optional(),
  validation: trialValidationSchema.optional(),
  specialties: trialSpecialtiesSchema.optional(),
  seen: z.string().nullable(),
  started: z.string().optional(),
  gaps: z.number(),
  queued: z.number(),
  total: z.number(),
  members: z
    .array(
      z.object({
        wallet: z.string(),
        name: z.string(),
        groups: z.array(z.string()),
        recovery: z
          .object({
            cash: z.number().optional(),
            signals: z.number(),
            entered: z.number(),
            skipped: z.number(),
            queued: z.number(),
            repeated: z.number(),
          })
          .optional(),
      }),
    )
    .optional(),
  categories: z.array(trialTotals.extend({ category: z.string() })).optional(),
  reentries: z
    .object({
      open: z.number().int().nonnegative(),
      closed: z.number().int().nonnegative(),
      cost: z.number().nonnegative(),
      net: z.number(),
    })
    .optional(),
  curve: z.array(z.object({ at: z.number(), net: z.number(), closed: z.number() })).optional(),
  // Filtered by profile and category. The bank below always covers the whole wallet.
  valuation: z
    .object({
      asOf: z.iso.datetime(),
      priced: z.number().int().nonnegative(),
      openNet: z.number(),
      closedFees: z.number().nonnegative(),
    })
    .optional(),
  results: z.array(
    trialTotals.extend({
      wallet: z.string(),
      name: z.string(),
      cash: z.number(),
      copyCost: z.number().optional(),
      copyCount: z.number().optional(),
      delaySum: z.number().optional(),
    }),
  ),
  bank: z
    .object({
      free: z.number(),
      min: z.number(),
      priced: z.number().optional(),
      open: z.number().optional(),
      proceeds: z.number().optional(),
    })
    .optional(),
  signalCategories: z.array(z.string()).optional(),
  scheduleCounts: z
    .object({
      period: z.string(),
      confirmed: z.number().int().nonnegative(),
      flexible: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      conflict: z.number().int().nonnegative(),
      unavailable: z.number().int().nonnegative(),
    })
    .optional(),
  days: z
    .array(
      z.object({
        day: z.string(),
        entries: z.number(),
        closed: z.number(),
        net: z.number(),
        fees: z.number(),
        fallback: z.number(),
        otherMonths: z
          .array(
            z.object({
              month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
              entries: z.number().int().positive(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  matched: z.number().optional(),
  decisions: z
    .object({ entered: z.number(), skipped: z.number(), queued: z.number(), repeat: z.number() })
    .optional(),
  signals: z
    .array(
      z.object({
        wallet: z.string(),
        token: z.string(),
        signal: z.number(),
        id: z.string(),
        market: z.string(),
        side: z.string(),
        category: z.string(),
        price: z.number(),
        stage: z.enum(['entered', 'queued', 'skipped', 'repeat']),
        reason: z.string().nullish(),
        at: z.number().nullish(),
        odd: z.number().nullish(),
        legacy: z.boolean().optional(),
        recovered: z.boolean().optional(),
        seen: z.number().optional(),
        attempts: z.number().optional(),
        queuedAt: z.number().optional(),
        dataRetry: dataRetrySchema.optional(),
        ...trialCycle,
      }),
    )
    .optional(),
  latest: z.array(
    z.object({
      repeatedSignal: z.boolean().optional(),
      name: z.string(),
      market: z.string(),
      side: z.string(),
      category: z.string(),
      at: z.number(),
      odd: z.number(),
      stake: z.number(),
      entryFee: z.number(),
      lab: entryAuditSchema.optional(),
      dataRetry: dataRetrySchema.optional(),
      ...trialCycle,
      pnl: z.number().optional(),
      wallet: z.string().optional(),
      token: z.string().optional(),
      signal: z.number().optional(),
      price: z.number().optional(),
      fees: z.number().optional(),
      received: z.number().optional(),
      settled: z.number().optional(),
      start: z.string().optional(),
      schedule: scheduleSource.optional(),
      scheduleRequested: z.number().optional(),
      scheduleChecked: z.number().optional(),
      reason: z.string().optional(),
      filled: z.number().optional(),
      exitQuote: z.object({ at: z.number(), price: z.number(), proceeds: z.number() }).optional(),
    }),
  ),
  pending: z
    .array(
      z.object({
        wallet: z.string(),
        token: z.string(),
        name: z.string(),
        market: z.string(),
        side: z.string(),
        category: z.string(),
        signal: z.number(),
        price: z.number(),
        start: z.string().optional(),
        lab: z.object({ round: z.number().optional() }).optional(),
        waitReason: z.string().optional(),
        dataRetry: dataRetrySchema.optional(),
        ...trialCycle,
      }),
    )
    .optional(),
});
export type TrialReport = z.infer<typeof trialReportSchema>;
export const TRIAL_PAGE_SIZE = 50;
export const TRIAL_PAIR_LIMIT = 5000;
export const polymarketPaperStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  saved: z.boolean().optional(),
  executor: z.object({ lastSeenAt: z.iso.datetime().nullable() }).nullable().optional(),
  state: paperSnapshot.nullable(),
});
export const polymarketPaperStateUpdateSchema = polymarketPaperStateSchema
  .omit({ saved: true, executor: true })
  .extend({
    state: paperSnapshot,
  });
export type PolymarketPaperStateUpdate = z.infer<typeof polymarketPaperStateUpdateSchema>;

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
  trades: z.array(tradeWithMarketData).max(250),
});

export function polymarketExposureStake(multiple: number): 0.5 | 1 | 1.5 {
  return multiple < 0.75 ? 0.5 : multiple > 1.25 ? 1.5 : 1;
}

export const polymarketRecentVolumeSchema = z.object({ volume: amount, complete: z.boolean() });

export const polymarketRegionCheckSchema = z.object({
  status: z.enum(['allowed', 'blocked', 'unavailable']),
  country: z.string().length(2).nullable(),
});

export const polymarketWalletVerificationSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('verified'),
    wallet: z.string().regex(/^0x[0-9a-f]{40}$/i),
    signer: z.string().regex(/^0x[0-9a-f]{40}$/i),
    walletType: z.number().int(),
  }),
  z.object({ status: z.enum(['invalid', 'unverified']) }),
]);

export const polymarketWalletBalanceSchema = z.object({
  asset: z.enum(['pUSD', 'USDC']).optional(),
  balance: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/)
    .nullable(),
});

export const polymarketPaperTokenPattern = /^(?:\d{1,78}|0x[0-9a-f]{1,64})$/i;

export const polymarketPaperBooksInputSchema = z.object({
  tokens: z.array(z.string().regex(polymarketPaperTokenPattern)).min(1).max(250),
});

export const polymarketPaperResolutionsSchema = z.array(
  z.object({
    token: z.string().regex(polymarketPaperTokenPattern),
    payout: amount.max(1),
    resolvedAt: z.iso.datetime().nullable(),
  }),
);

const bookLevelValue = z
  .string()
  .regex(/^\d+(?:\.\d+)?$/)
  .max(30);
export const polymarketPaperBooksSchema = z
  .array(
    z.object({
      asset_id: z.string().regex(polymarketPaperTokenPattern),
      asks: z.array(z.object({ price: bookLevelValue, size: bookLevelValue })).max(10000),
      bids: z
        .array(z.object({ price: bookLevelValue, size: bookLevelValue }))
        .max(10000)
        .optional(),
      min_order_size: bookLevelValue,
    }),
  )
  .max(250);
