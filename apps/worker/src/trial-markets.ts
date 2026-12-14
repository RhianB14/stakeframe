import type { Database } from '@stakeframe/db';
import { z } from 'zod';

export type TrialMarket = {
  observed: number;
  event?: string;
  condition?: string;
  other?: string;
};
const tokenId = z.string().regex(/^\d{1,78}$/);
const market = z.object({
  clobTokenIds: z.string(),
  conditionId: z.string().nullish(),
  events: z.array(z.object({ slug: z.string().nullish() })).nullish(),
});

// A game can have many two-outcome markets. Neither its name nor a shared
// event slug proves that two outcome tokens are complementary.
export function trialMarkets(rows: unknown, tokens: string[], observed: number) {
  const found = new Map<string, TrialMarket>();
  const ambiguous = new Set<string>();
  if (!Array.isArray(rows)) return found;
  for (const raw of rows) {
    const m = market.safeParse(raw).data;
    if (!m) continue;
    let ids: string[];
    try {
      ids = z.array(tokenId).min(2).parse(JSON.parse(m.clobTokenIds));
    } catch {
      continue;
    }
    if (new Set(ids).size !== ids.length) continue;
    const slug = m.events?.length === 1 ? m.events[0]?.slug?.trim().toLowerCase() : '';
    const condition = m.conditionId?.toLowerCase();
    for (const [i, token] of ids.entries()) {
      if (!tokens.includes(token)) continue;
      if (found.has(token)) ambiguous.add(token);
      const meta: TrialMarket = { observed };
      if (slug && /^[a-z0-9][a-z0-9._-]{0,299}$/.test(slug))
        meta.event = slug.replace(/-more-markets$/, '');
      if (ids.length === 2 && condition && /^0x[0-9a-f]{64}$/.test(condition)) {
        meta.condition = condition;
        meta.other = ids[1 - i]!;
      }
      found.set(token, meta);
    }
  }
  for (const token of ambiguous) found.delete(token);
  return found;
}

export function gammaMarketsUrl(tokens: string[]) {
  const params = new URLSearchParams({ closed: 'any', limit: String(tokens.length) });
  for (const token of tokens) params.append('clob_token_ids', token);
  return 'https://gamma-api.polymarket.com/markets?' + params;
}

// Run outside the execution loop. One small public read per minute, cycling
// past unknown tokens. Attach evidence only, never replace original trades.
export async function recoverTrialMarkets(
  db: Database,
  user: string,
  cursor: { after?: string },
  signal: AbortSignal,
  read: (url: string, signal: AbortSignal) => Promise<unknown>,
) {
  const active = `select t.user_id,t.created_at from integration.polymarket_trial t
  join core.onboarding_state c using(user_id)
  where t.user_id=$1 and c.polymarket_paper_state#>>'{state,startedAt}' is not null
  and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
  and (c.polymarket_paper_state#>>'{state,settings,paperUniverse}')::int>0`;
  const { rows } = await db.pool.query<{ token: string; session: string }>(
    `select token, a.created_at::text as session from integration.polymarket_trial_pick p
    join (${active}) a using(user_id)
    where p.stage in ('closed','open') and token > $2
    group by token,a.created_at having bool_and(stage='closed')
    and count(nullif(trim(data->>'slug'),''))=0 and count(data#>>'{auditMarket,event}')=0
    order by token limit 24`,
    [user, cursor.after ?? ''],
  );
  if (!rows.length) {
    delete cursor.after;
    return;
  }
  if (signal.aborted) return;
  const tokens = rows.map((r) => r.token);
  const response = await read(gammaMarketsUrl(tokens), signal);
  if (signal.aborted) return;
  const evidence = [...trialMarkets(response, tokens, Date.now())].filter(([, m]) => m.event);
  if (evidence.length) {
    await db.pool.query(
      `update integration.polymarket_trial_pick p set data=jsonb_set(p.data,'{auditMarket}',e.value)
       from (${active}) a, jsonb_each($2::jsonb) e
       where p.user_id=a.user_id and a.created_at=$3::timestamptz and p.token=e.key
       and p.stage='closed' and nullif(trim(p.data->>'slug'),'') is null
       and p.data#>>'{auditMarket,event}' is null`,
      [user, JSON.stringify(Object.fromEntries(evidence)), rows[0]!.session],
    );
  }
  cursor.after = tokens.at(-1)!;
}
