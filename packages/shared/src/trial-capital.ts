import { z } from 'zod';

export const capitalStakes = [1, 2.5, 5] as const;
export const cashDecline = 'Saldo virtual insuficiente';
export type CapitalQuote = {
  at: number;
  sequence: number;
  cash: number;
  stake: number;
  odd: number;
  fees: number;
  otherLimit: boolean;
  maxOpen: number;
  maxExposure: number;
  fills: { stake: number; odd: number; fees: number }[];
};

export const liquidityDecline = 'Liquidez insuficiente dentro da odd permitida.';
export const oddsDecline = 'Odd acima do máximo configurado.';
export const expiredLiquidity = 'Prazo encerrado · ' + liquidityDecline;
export const fullLiquidity = 'Fila de liquidez cheia';
export type AlternativeFill = {
  at: number;
  cause: 'liquidity' | 'odds';
  stake: number;
  odd: number;
  fees: number;
};

const n = z.number();
const count = n.int().nonnegative();
const wallet = z.string().regex(/^0x[a-f0-9]{40}$/i);
const performance = z.object({
  open: count,
  closed: count,
  cost: n,
  fees: n,
  net: n,
  locked: n,
});
const opportunity = performance.extend({
  cause: z.enum(['cash', 'liquidity', 'odds']),
  signals: count,
  unique: count,
  documented: count,
  otherLimit: count,
});
export const efficiencySchema = z.object({
  asOf: n,
  since: n,
  first: n.nullable(),
  observations: count,
  initial: n,
  categories: z.array(z.string()),
  scenarios: z.array(performance.extend({ stake: n, unlimited: z.boolean(), unpriced: count })),
  paired: z.array(performance.extend({ stake: n })),
  discarded: z.array(opportunity),
  firstEntries: performance,
  reentries: performance,
  profiles: z.array(opportunity.extend({ wallet, name: z.string() })),
});
export type EfficiencyReport = z.infer<typeof efficiencySchema>;
const scenario = z.object({
  stake: n,
  unlimited: z.boolean(),
  open: count,
  closed: count,
  fees: n,
  cost: n,
  net: n,
  locked: n,
  missing: count,
  limits: count,
  insufficient: count,
  duplicates: count,
  fromDeclines: count,
  declinedClosed: count,
  declinedNet: n,
  peakFunding: n,
});
export const capitalReportSchema = z.object({
  asOf: n,
  initial: n,
  stake: n,
  accounts: z.array(
    z.object({
      wallet,
      name: z.string(),
      cash: n,
      committed: n,
      net: n,
      open: count,
      missed: count,
      unique: count,
      documented: count,
      eligible: count,
    }),
  ),
  detail: z
    .object({
      wallet,
      first: n.nullable(),
      observations: count,
      scenarios: z.array(scenario),
      declined: z.array(
        z.object({
          at: n,
          market: z.string(),
          side: z.string(),
          category: z.string(),
          quote: z
            .object({ at: n, cash: n, stake: n, odd: n, fees: n, otherLimit: z.boolean() })
            .optional(),
        }),
      ),
    })
    .optional(),
});
export type CapitalReport = z.infer<typeof capitalReportSchema>;
