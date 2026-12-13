import { z } from 'zod';

const n = z.number();
const tally = z.object({ entries: n, closed: n, net: n, cost: n, fees: n });
const scenario = tally.extend({
  name: z.enum(['pool', 'unique', 'confirm', 'instant', 'control']),
  cash: n,
  peak: n,
  eventPeak: n,
  peakEvent: z.string().nullable(),
  drawdown: n,
  rejectedCash: n,
  rejectedBook: n,
  excluded: n,
  missing: n,
});
export const trialLabSchema = z.object({
  from: n,
  until: n,
  capital: n,
  categories: z.array(z.string()),
  gaps: n,
  total: n,
  wallets: n,
  tokens: n,
  monitored: n,
  neighbors: n,
  prior: n,
  crowded: n,
  maxFollowers: n,
  median: n.nullable(),
  p90: n.nullable(),
  drag: n.nullable(),
  fee: n,
  volume: n,
  scenarios: z.array(scenario),
  without: scenario.optional(),
  base: tally,
  concentration: z.array(
    z.object({
      market: z.string(),
      side: z.string(),
      token: z.string(),
      entries: n,
      cost: n,
      net: n,
      closed: n,
      wallet: z.string(),
    }),
  ),
  bitcoin: z.array(tally.extend({ label: z.string(), rounds: n })),
  btcRoundCount: n,
  btcRounds: z.array(tally.extend({ start: n })),
  btcClosed: n,
  btcPositive: n,
  btcNet: n,
  btcMatched: n,
  delays: z.array(
    z.object({ seconds: n, due: n, observed: n, filled: n, drift: n.nullable(), late: n }),
  ),
  exits: z.object({ paired: n, hold: n, follow: n, target: n, actual: n, missing: n }),
  signals: z.object({
    queued: n,
    skipped: n,
    entered: n,
    repeat: n,
    reasons: z.array(z.object({ reason: z.string(), count: n })),
  }),
});
export type TrialLab = z.infer<typeof trialLabSchema>;
export const entryAuditSchema = z.object({
  seen: n,
  firstBook: n.optional(),
  queuedAt: n.optional(),
  attempts: n,
  lastReason: z.string().optional(),
  bookAt: n.optional(),
  capacity: n.optional(),
  minOdd: n,
  maxOdd: n,
  drop: n,
  round: n.optional(),
  payout: n.optional(),
  officialAt: n.optional(),
  quotes: z.array(
    z.object({ seconds: n, at: n, cost: n.optional(), reason: z.string().optional() }),
  ),
  credits: z.array(z.object({ at: n, gross: n, fee: n, shares: n, kind: z.string() })),
  followNet: n.optional(),
  targetNet: n.optional(),
  holdNet: n.optional(),
  incomplete: z.boolean().optional(),
});
export type EntryAudit = z.infer<typeof entryAuditSchema>;
export const btcRound = (slug: string) => {
  const m = /^btc-updown-5m-(\d{10})$/i.exec(slug);
  return m ? Number(m[1]) * 1000 : undefined;
};
