import { z } from 'zod';

export const specialtyFamilies = ['Esportes', 'E-sports', 'Cripto', 'Futuros', 'Outros'] as const;
export type SpecialtyFamily = (typeof specialtyFamilies)[number];
const n = z.number();
const btc = z.object({
  known: n,
  unknown: n,
  late: n,
  nearEnd: n,
  rounds: n,
  secondsLeft: n.nullable(),
  delay: n.nullable(),
  quoted: n,
  tradable: n,
  recent: z
    .array(
      z.object({
        round: n,
        name: z.string(),
        side: z.string(),
        at: n,
        delay: n.nullable(),
        left: n,
        status: z.enum(['Cotada', 'Sem cotação', 'Rodada encerrada', 'Encerrada', 'Fora do prazo']),
      }),
    )
    .max(5),
});
const stats = z.object({
  closed: n,
  open: n,
  cost: n,
  fees: n,
  net: n,
  exposure: n,
  days: n,
  profitable: n,
  pending: n,
  drawdown: n,
  concentration: n.nullable(),
  unlinked: n,
  events: n,
  bitcoin: btc.optional(),
});
const replay = z.object({
  members: n,
  active: n,
  entries: n,
  closed: n,
  net: n,
  cost: n,
  fees: n,
  cash: n,
  drawdown: n,
  withoutBook: n,
  rejected: n,
});
export const trialSpecialtiesSchema = z.object({
  start: n,
  now: n,
  until: n,
  dates: z.array(z.string()),
  excluded: n,
  capital: n,
  drift: z.boolean(),
  legacyLists: z.boolean().optional(),
  leagues: z.array(z.string()),
  markets: z.array(z.string()),
  total: stats,
  categories: z.array(
    z.object({
      category: z.string(),
      family: z.enum(specialtyFamilies),
      stats,
      duel: z.object({ specialists: replay, general: replay, common: n }).optional(),
    }),
  ),
  rows: z.array(
    z.object({
      wallet: z.string(),
      name: z.string(),
      total: stats,
      cells: z.array(
        z.object({ category: z.string(), stats, original: z.boolean(), specialist: z.boolean() }),
      ),
    }),
  ),
});
export type TrialSpecialties = z.infer<typeof trialSpecialtiesSchema>;
export type SpecialtyStats = z.infer<typeof stats>;
