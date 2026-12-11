import { z } from 'zod';
import {
  betSchema,
  catalogSchema,
  oddsSchema,
  positiveMoneySchema,
  selectionInputSchema,
} from './finance.js';

export const dotAccessStatusSchema = z.object({
  expiresAt: z.iso.datetime().nullable(),
  activated: z.boolean(),
});
export const dotAccessCodeSchema = z.strictObject({ code: z.string().regex(/^[0-9a-f]{64}$/) });
export const dotAccessCreatedSchema = dotAccessStatusSchema.extend(dotAccessCodeSchema.shape);
export const dotAccessSavedSchema = z.object({ saved: z.boolean() });
export const dotBetsSchema = z.object({
  manual: z.array(betSchema),
  total: z.number().int().nonnegative(),
  catalog: z.array(catalogSchema.pick({ id: true, kind: true, name: true, active: true })),
  version: z.number().int().nonnegative(),
});
export const dotManualEditSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  id: z.uuid(),
  bookmakerId: z.uuid().optional(),
  tipsterId: z.uuid().nullable(),
  reference: z.string().trim().max(150),
  stake: positiveMoneySchema.optional(),
  odds: oddsSchema.optional(),
  placedAt: z.iso.datetime({ offset: true }).optional(),
  selections: z.array(selectionInputSchema).min(1).max(40),
});
export const dotBotEditSchema = z.strictObject({
  orderId: z.string().min(1).max(160),
  label: z.string().trim().max(240),
  sport: z.string().trim().max(80).optional(),
  note: z.string().trim().max(1000),
  startsAt: z.iso.datetime().nullable().optional(),
});
export const dotBotBetsSchema = z.object({
  items: z.array(
    dotBotEditSchema.required({ startsAt: true, sport: true }).extend({
      eventStartsAt: z.iso.datetime().nullable(),
      eventDate: z.iso.date().nullable(),
      recordedSport: z.string(),
      market: z.string(),
      side: z.string(),
      placedAt: z.number(),
    }),
  ),
  total: z.number().int().nonnegative(),
});
