import { z } from 'zod';

/**
 * Onboarding contract (STK-F1-09).
 *
 * The server is the authority for every rule here: the shared schema backs the API validation
 * and the OpenAPI document, and the browser uses the same helpers only as guidance. A
 * client-side pass never replaces the server-side check.
 */

/**
 * IANA time-zone validation. `Intl.DateTimeFormat` exercises the runtime's own IANA database,
 * so the accepted set matches exactly the names the platform can format with (`UTC` included).
 * The shape check keeps obviously invalid input away from the platform parser.
 */
export function isValidTimeZone(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const name = value.trim();
  if (name.length === 0 || name.length > 64) return false;
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => isValidTimeZone(value), { message: 'INVALID_TIMEZONE' })
  .meta({ id: 'TimeZone' });

export const onboardingStepIdSchema = z.enum(['profile', 'bankroll', 'first_bet']);
export const accountWebSettingsSchema = z.strictObject({
  language: z.enum(['pt-BR', 'en']),
  currency: z.enum(['USD', 'BRL', 'EUR', 'MXN']),
  odds: z.enum(['decimal', 'fractional', 'american']),
  timezone: timeZoneSchema,
  selectedBooks: z.array(z.uuid()).max(1000),
});
export type AccountWebSettings = z.infer<typeof accountWebSettingsSchema>;
export const centralColumnSchema = z.enum([
  'event',
  'date',
  'tipster',
  'house',
  'stake',
  'odd',
  'net',
  'status',
]);
export const centralWidgetSchema = z.enum([
  'wealth',
  'performance',
  'calendar',
  'activity',
  'positions',
]);
const centralFiltersSchema = z.strictObject({
  status: z.enum(['all', 'open', 'closed', 'residual', 'archived']).optional(),
  house: z.string().max(120).optional(),
  sport: z.string().max(120).optional(),
  tipster: z.string().max(160).optional(),
  from: z.union([z.iso.date(), z.literal('')]).optional(),
  to: z.union([z.iso.date(), z.literal('')]).optional(),
});
const filterOdd = z
  .string()
  .max(24)
  .refine((x) => x === '' || (Number.isFinite(Number(x)) && Number(x) >= 1));
const filterFields = {
  rules: centralFiltersSchema.required().refine(({ from, to }) => !from || !to || from <= to),
  search: z.string().max(320),
  extra: z
    .strictObject({
      source: z.string().max(120),
      min: filterOdd,
      max: filterOdd,
    })
    .refine(({ min, max }) => !min || !max || Number(min) <= Number(max)),
};
export const centralSavedFilterSchema = z.strictObject({
  ...filterFields,
  name: z.string().trim().min(1).max(32),
});
export const centralFilterLimit = 50;
export const centralFilterSetSchema = z.strictObject({
  // USD without an address is a separate, unlinked workspace.
  scope: z.string().regex(/^(?:BRL|USD(?::0x[0-9a-f]{40})?)$/),
  revision: z.number().int().nonnegative().max(2147483647),
  defaults: z.strictObject(filterFields).optional(),
  views: z
    .array(centralSavedFilterSchema)
    .max(centralFilterLimit)
    .refine((rows) => new Set(rows.map((row) => row.name.toLowerCase())).size === rows.length),
});
export type CentralSavedFilter = z.infer<typeof centralSavedFilterSchema>;
export type CentralFilterSet = z.infer<typeof centralFilterSetSchema>;
export const centralPreferencesSchema = z.strictObject({
  enabled: z.boolean().optional(),
  dense: z.boolean().optional(),
  hidden: z.boolean().optional(),
  widgets: z
    .array(centralWidgetSchema)
    .min(1)
    .max(5)
    .refine((a) => new Set(a).size === a.length)
    .optional(),
  columns: z
    .array(centralColumnSchema)
    .min(1)
    .max(8)
    .refine((a) => a.includes('event') && new Set(a).size === a.length)
    .optional(),
  currency: z.enum(['USD', 'BRL']).optional(),
  filtersBRL: centralFiltersSchema.optional(),
  filtersUSD: centralFiltersSchema.optional(),
  filterSets: z.array(centralFilterSetSchema).max(32).optional(),
  readAt: z.number().int().nonnegative().optional(),
  trash: z.array(z.uuid()).max(1000).optional(),
});
// A single write only addresses one wallet. Other settings retain patch semantics.
export const centralPreferencesPatchSchema = centralPreferencesSchema.extend({
  filterSets: z.array(centralFilterSetSchema).length(1).optional(),
});
export type CentralPreferences = z.infer<typeof centralPreferencesSchema>;
export const trackedBotRules = [
  'stake',
  'minOdd',
  'maxOdd',
  'maxOpen',
  'maxExposure',
  'maxOddDrop',
  'reinforcementMin',
  'maxPositionStake',
  'minExitPrice',
  'autoSell999',
] as const;
export const botRuleChangeSchema = z.object({
  at: z.number().int(),
  rule: z.enum(trackedBotRules),
  before: z.number().nullable(),
  after: z.number().nullable(),
});
export type BotRuleChange = z.infer<typeof botRuleChangeSchema>;
export const accountWebSettingsResponseSchema = z.object({
  central: centralPreferencesSchema.optional(),
  changes: z.array(botRuleChangeSchema).max(100).optional(),
  settings: accountWebSettingsSchema.nullable(),
});
export type OnboardingStepId = z.infer<typeof onboardingStepIdSchema>;

/**
 * Progress read model. `profile` and the overall completion are the persisted state; `bankroll`
 * and `firstBet` come from the financial core (single source of truth). `firstBet.resolution`
 * records which explicit path resolved the step — a registered bet or the user's explicit
 * choice to continue without one — and is null while the step is pending.
 */
export const onboardingStatusSchema = z
  .object({
    displayName: z.string(),
    timezone: z.string().nullable(),
    steps: z.object({
      profile: z.object({
        completed: z.boolean(),
        completedAt: z.iso.datetime().nullable(),
      }),
      bankroll: z.object({ completed: z.boolean() }),
      firstBet: z.object({
        completed: z.boolean(),
        resolution: z.enum(['registered', 'deferred']).nullable(),
      }),
    }),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'OnboardingStatus' });
export type OnboardingStatus = z.infer<typeof onboardingStatusSchema>;

export const onboardingProfileUpdateSchema = z
  .strictObject({
    step: z.literal('profile'),
    displayName: z.string().trim().min(1).max(120),
    timezone: timeZoneSchema,
  })
  .meta({ id: 'OnboardingProfileUpdate' });

/**
 * Explicit conclusion of the first-bet step. The payload must declare the path: `registered`
 * requires a registered bet (checked on the server) and `deferred` records the user's explicit
 * choice to continue without one ("connect Telegram later"). The server also requires the
 * profile and the bankroll step before accepting either path.
 */
export const onboardingFinishSchema = z
  .strictObject({
    step: z.literal('finish'),
    firstBet: z.enum(['registered', 'deferred']),
  })
  .meta({ id: 'OnboardingFinish' });

export const onboardingUpdateSchema = z
  .discriminatedUnion('step', [onboardingProfileUpdateSchema, onboardingFinishSchema])
  .meta({ id: 'OnboardingUpdate' });
export type OnboardingUpdate = z.infer<typeof onboardingUpdateSchema>;
