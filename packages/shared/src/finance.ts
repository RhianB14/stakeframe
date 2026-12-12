import { z } from 'zod';
import { cents, oddsInteger } from './decimal.js';

export const moneySchema = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/);
export const signedMoneySchema = z.string().regex(/^-?(0|[1-9]\d{0,11})(\.\d{1,2})?$/);
export const positiveMoneySchema = moneySchema.refine((value) => {
  try {
    return cents(value) > 0n;
  } catch {
    return false;
  }
}, 'Informe um valor maior que zero.');
export const oddsSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,5})(\.\d{1,4})?$/)
  .refine((value) => {
    try {
      oddsInteger(value);
      return true;
    } catch {
      return false;
    }
  }, 'Odd fora do intervalo permitido.');
const label = z.string().trim().min(1).max(100);
const note = z.string().trim().min(3).max(500);
const instant = z.iso.datetime({ offset: true });
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const version = z.number().int().positive().max(2_147_483_646);
export const catalogKindSchema = z.enum(['bookmaker', 'tipster']);
export const outcomeSchema = z.enum([
  'win',
  'loss',
  'void',
  'half_win',
  'half_loss',
  'cashout',
  'partial_cashout',
]);

export const selectionInputSchema = z.strictObject({
  id: z.uuid().optional(),
  event: z.string().trim().min(1).max(300),
  sport: label.nullable(),
  market: z.string().trim().min(1).max(300),
  selection: z.string().trim().min(1).max(300),
  odds: oddsSchema.nullable(),
  eventDate: z.iso.date().nullable(),
  eventAt: instant.nullable(),
  dateStatus: z.enum(['confirmed', 'estimated', 'pending']),
});
const command = z.strictObject({ expectedVersion: version });
export const betInputSchema = z.strictObject({
  bookmakerId: z.uuid(),
  tipsterId: z.uuid().nullable(),
  stake: positiveMoneySchema,
  odds: oddsSchema,
  placedAt: instant,
  freebetId: z.uuid().nullable(),
  reference: z.string().trim().max(150),
  selections: z.array(selectionInputSchema).min(1).max(40),
  allowMissingUnit: z.boolean(),
});
export type BetInput = z.infer<typeof betInputSchema>;
export const financeCommandSchema = z
  .discriminatedUnion('type', [
    command.extend({ type: z.literal('bet.unit.resolve'), id: z.uuid(), reason: note }),
    command.extend({
      type: z.literal('event.update'),
      selectionId: z.uuid(),
      eventDate: z.iso.date().nullable(),
      eventAt: instant.nullable(),
      dateStatus: z.enum(['confirmed', 'estimated', 'pending']),
      scheduleStatus: z.enum(['scheduled', 'postponed', 'cancelled']),
      candidateId: z.uuid().nullable(),
      reason: note,
    }),
    command.extend({
      type: z.literal('import.confirm'),
      importId: z.uuid(),
      expectedInboxVersion: version,
      decision: z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('create'),
          bet: betInputSchema,
          duplicateReason: z.string().trim().max(500),
          // STK-G0-19-R5: origem declarada pelo usuário no próprio comando de
          // confirmação (formulário web); o rascunho canônico é sincronizado.
          // STK-G0-20: híbrida (valor real + crédito freebet de valor distinto).
          betOrigin: z.enum(['real', 'freebet', 'hibrida']).optional(),
        }),
        z.strictObject({ kind: z.literal('link'), betId: z.uuid(), reason: note }),
      ]),
    }),
    command.extend({
      type: z.literal('import.discard'),
      importId: z.uuid(),
      expectedInboxVersion: version,
      reason: note,
    }),
    command.extend({
      type: z.literal('import.retry'),
      importId: z.uuid(),
      expectedInboxVersion: version,
    }),
    command.extend({
      type: z.literal('catalog.create'),
      kind: catalogKindSchema,
      name: label,
      aliases: z.array(label).max(20),
    }),
    command.extend({
      type: z.literal('catalog.update'),
      id: z.uuid(),
      name: label,
      aliases: z.array(label).max(20),
      active: z.boolean(),
    }),
    command.extend({
      type: z.literal('bankroll.initialize'),
      reserve: moneySchema,
      balances: z.array(z.strictObject({ bookmakerId: z.uuid(), amount: moneySchema })).max(100),
      unitPercent: positiveMoneySchema,
    }),
    command.extend({
      type: z.literal('money.move'),
      kind: z.enum(['deposit', 'withdrawal', 'transfer', 'reconcile']),
      accountId: z.uuid(),
      targetAccountId: z.uuid().nullable(),
      amount: signedMoneySchema,
      effectiveAt: instant,
      reason: note,
    }),
    command.extend({
      type: z.literal('journal.reverse'),
      id: z.uuid(),
      effectiveAt: instant,
      reason: note,
    }),
    command.extend({
      type: z.literal('unit.set'),
      month: monthSchema,
      amount: positiveMoneySchema,
      reason: note,
    }),
    command.extend({ type: z.literal('settings.update'), unitPercent: positiveMoneySchema }),
    command.extend({
      type: z.literal('freebet.create'),
      bookmakerId: z.uuid(),
      amount: positiveMoneySchema,
      expiresOn: z.iso.date(),
      stakeReturned: z.boolean(),
      note: z.string().max(500),
    }),
    command.extend({
      type: z.literal('bet.create'),
      bookmakerId: z.uuid(),
      tipsterId: z.uuid().nullable(),
      stake: positiveMoneySchema,
      odds: oddsSchema,
      placedAt: instant,
      freebetId: z.uuid().nullable(),
      reference: z.string().trim().max(150),
      selections: z.array(selectionInputSchema).min(1).max(40),
      allowMissingUnit: z.boolean(),
    }),
    command.extend({
      type: z.literal('bet.complete'),
      id: z.uuid(),
      bookmakerId: z.uuid(),
      tipsterId: z.uuid().nullable(),
      stake: positiveMoneySchema,
      odds: oddsSchema,
      placedAt: instant,
      freebetId: z.uuid().nullable(),
      reference: z.string().trim().max(150),
      selections: z.array(selectionInputSchema).min(1).max(40),
      allowMissingUnit: z.boolean(),
    }),
    command.extend({
      type: z.literal('bet.update'),
      id: z.uuid(),
      bookmakerId: z.uuid().optional(),
      tipsterId: z.uuid().nullable(),
      reference: z.string().trim().max(150),
      selections: z.array(selectionInputSchema).min(1).max(40),
      // Financial fields are optional for existing Telegram callers. The web
      // editor sends them together so the command can correct the ledger and
      // the bet snapshot atomically.
      stake: positiveMoneySchema.optional(),
      odds: oddsSchema.optional(),
      placedAt: instant.optional(),
      allowMissingUnit: z.boolean().optional(),
      reason: note,
    }),
    command.extend({
      type: z.literal('bet.cancel'),
      id: z.uuid(),
      effectiveAt: instant,
      reason: note,
    }),
    // STK-G0-19-R8 — troca de casa canônica de aposta aberta: journal de
    // reclassificação entre as contas das casas (dinheiro real) e crédito
    // compatível obrigatório na mesma operação (freebet).
    command.extend({
      type: z.literal('bet.bookmaker'),
      id: z.uuid(),
      bookmakerId: z.uuid(),
      freebetId: z.uuid().nullable(),
      reason: note,
    }),
    // STK-G0-19-R8 — troca de origem canônica de aposta aberta (real ↔ freebet
    // com journals compensatórios e consumo/liberação atômica de crédito).
    command.extend({
      type: z.literal('bet.origin'),
      id: z.uuid(),
      // STK-G0-20: 'hibrida' = valor real + crédito freebet de valor diferente.
      kind: z.enum(['real', 'freebet', 'hibrida']),
      freebetId: z.uuid().nullable(),
      reason: note,
    }),
    command.extend({
      type: z.literal('bet.settle'),
      id: z.uuid(),
      outcome: outcomeSchema,
      closedPrincipal: positiveMoneySchema,
      returnAmount: moneySchema,
      settledAt: instant,
      reason: note,
    }),
    command.extend({
      type: z.literal('settlement.reverse'),
      id: z.uuid(),
      effectiveAt: instant,
      reason: note,
    }),
  ])
  .meta({ id: 'FinanceCommand' });
export type FinanceCommand = z.infer<typeof financeCommandSchema>;
export type SelectionInput = z.infer<typeof selectionInputSchema>;
export const commandHeadersSchema = z.object({ 'idempotency-key': z.uuid() });
export const commandResultSchema = z
  .object({ id: z.string(), version })
  .meta({ id: 'CommandResult' });

export const catalogSchema = z.object({
  id: z.uuid(),
  kind: catalogKindSchema,
  name: z.string(),
  aliases: z.array(z.string()),
  active: z.boolean(),
});
export const accountSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['reserve', 'bookmaker']),
  name: z.string(),
  bookmakerId: z.uuid().nullable(),
  balance: signedMoneySchema,
});
export const unitSchema = z.object({
  month: monthSchema,
  amount: moneySchema,
  base: signedMoneySchema,
  percent: moneySchema,
  source: z.enum(['initial', 'automatic', 'manual']),
});
export const freebetSchema = z.object({
  id: z.uuid(),
  bookmakerId: z.uuid(),
  amount: moneySchema,
  expiresOn: z.iso.date(),
  stakeReturned: z.boolean(),
  usedBy: z.uuid().nullable(),
  note: z.string(),
});
export const workspaceSchema = z
  .object({
    version,
    initialized: z.boolean(),
    unitPercent: moneySchema,
    bankroll: signedMoneySchema,
    available: signedMoneySchema,
    exposure: signedMoneySchema,
    accounts: z.array(accountSchema),
    catalog: z.array(catalogSchema),
    units: z.array(unitSchema),
    freebets: z.array(freebetSchema),
    warnings: z.array(z.enum(['NEGATIVE_BALANCE', 'UNIT_PENDING'])),
  })
  .meta({ id: 'Workspace' });
export type Workspace = z.infer<typeof workspaceSchema>;
export type CatalogItem = z.infer<typeof catalogSchema>;

export const betSchema = z
  .object({
    id: z.uuid(),
    ticketNumber: z.number().int().positive(),
    channel: z.enum(['telegram', 'import', 'web']).optional(),
    bookmakerId: z.uuid().nullable(),
    tipsterId: z.uuid().nullable(),
    stake: moneySchema.nullable(),
    odds: oddsSchema.nullable(),
    placedAt: instant,
    createdAt: instant,
    freebetId: z.uuid().nullable(),
    reference: z.string().nullable(),
    freebetStakeReturned: z.boolean().nullable(),
    state: z.enum(['open', 'settled', 'cancelled']),
    ticketKind: z.enum(['simple', 'multiple', 'betbuild']),
    latestOutcome: outcomeSchema.nullable(),
    remaining: moneySchema.nullable(),
    completionState: z.enum(['incomplete', 'complete']),
    unitMonth: monthSchema.nullable(),
    unitAmount: moneySchema.nullable(),
    stakeUnits: z.string().nullable(),
    returnAmount: moneySchema,
    profit: signedMoneySchema,
    selections: z.array(selectionInputSchema),
  })
  .meta({ id: 'Bet' });
export type Bet = z.infer<typeof betSchema>;
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export const betQuerySchema = pageQuerySchema.extend({
  state: z.enum(['open', 'settled', 'cancelled']).optional(),
  bookmakerId: z.uuid().optional(),
  tipsterId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  search: z.string().trim().min(1).max(120).optional(),
  sport: z.string().trim().min(1).max(80).optional(),
  marketType: z.string().trim().min(1).max(120).optional(),
  ticketKind: z.enum(['simple', 'multiple', 'betbuild']).optional(),
  historyOutcome: z.enum(['open', 'settled', 'won', 'lost', 'void', 'cashout']).optional(),
  historyBefore: z.iso.date().optional(),
  dateBasis: z.enum(['placement', 'event']).optional(),
});
export type BetQuery = z.infer<typeof betQuerySchema>;
export const betPageSchema = z
  .object({
    items: z.array(betSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int(),
    pageSize: z.number().int(),
    summary: z
      .object({
        count: z.number().int().nonnegative(),
        missingUnitBets: z.number().int().nonnegative(),
        stake: moneySchema,
        profit: signedMoneySchema,
        stakeUnits: signedMoneySchema.nullable(),
        profitUnits: signedMoneySchema.nullable(),
      })
      .optional(),
  })
  .meta({ id: 'BetPage' });
export const settlementSchema = z.object({
  id: z.uuid(),
  betId: z.uuid(),
  outcome: outcomeSchema,
  closedPrincipal: moneySchema,
  returnAmount: moneySchema,
  settledAt: instant,
  reversed: z.boolean(),
  reason: z.string(),
});
export const betDetailSchema = z
  .object({ bet: betSchema, settlements: z.array(settlementSchema) })
  .meta({ id: 'BetDetail' });
export const journalSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  effectiveAt: instant,
  createdAt: instant,
  reason: z.string(),
  reversalOf: z.uuid().nullable(),
  reversed: z.boolean(),
  postings: z.array(
    z.object({ accountId: z.uuid(), accountName: z.string(), amount: signedMoneySchema }),
  ),
});
export const journalPageSchema = z
  .object({
    items: z.array(journalSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: 'JournalPage' });
