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

const n = z.number();
const count = n.int().nonnegative();
const wallet = z.string().regex(/^0x[a-f0-9]{40}$/i);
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
