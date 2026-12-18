import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '@stakeframe/db';
import type { ClutchSession } from '@stakeframe/shared';
import { collect, marketData, read, type Rules } from './polymarket-trial.js';
import {
  agreements,
  evaluate,
  lifetime,
  resolveAlert,
  skip,
  smartDecision,
  type Balance,
  type Decision,
  type Strategy,
} from './clutch-engine.js';

const selectRun = `select t.clutch, t.created_at created,(s->>'startedAt')::float8 started,s->'settings' rules
 from integration.polymarket_trial t join core.onboarding_state c using(user_id)
 cross join lateral(select c.polymarket_paper_state->'state' s) v
 where t.user_id=$1 and t.clutch is not null and s->>'startedAt' is not null
 and s#>>'{real,requestedAt}' is null and (s#>>'{settings,paperUniverse}')::int>0`;
type Run = { clutch: ClutchSession; rules: Rules; created: Date; started: number };
const key = (p: Decision) => p.strategy + ':' + p.signalId;
const position = (p: Decision) => p.strategy + ':' + p.token;
export async function clutchTick(db: Database, uid: string, signal: AbortSignal) {
  const run = (await db.pool.query<Run>(selectRun, [uid])).rows[0];
  if (!run || !(run.rules.paperCapital > 0)) return;
  const { clutch: state, rules, started } = run,
    now = Date.now();
  const online = now - state.sampled < 120000;
  const since = Math.max(started, state.resumedAt ?? state.since);
  const cutoff = Math.max(since, now - lifetime);
  const roster = new Map(
    state.wallets.map((wallet) => [wallet, { wallet, userName: wallet, groups: [] }]),
  );
  const from = Math.max(Math.ceil(cutoff / 1000), state.head - 8);
  // A public feed outage must not suppress resolutions or advance the cursor.
  const feed = !online
    ? { complete: true, head: state.head, rows: [] }
    : await collect(roster, from, now, signal).catch(() => ({
        complete: false,
        head: state.head,
        rows: [],
      }));
  const fresh: Decision[] = [];
  const sales = new Map<string, number>();
  for (const t of feed.rows) {
    if (t.timestamp * 1000 > now || t.timestamp * 1000 < cutoff) continue;
    if (t.side === 'BUY') fresh.push(smartDecision(t));
    else sales.set(t.proxy_wallet.toLowerCase() + ':' + t.token_id, t.timestamp * 1000);
  }
  const ack = new Set<number>();
  await Promise.all(
    state.inbox.slice(0, online ? 6 : 0).map(async (a) => {
      let info: unknown;
      if (a.sent >= cutoff) {
        try {
          info = await read('https://gamma-api.polymarket.com/events/slug/' + a.slug, signal);
        } catch {
          return;
        }
      }
      const p = resolveAlert(a, info);
      if (a.sent < cutoff) skip(p, 'Sinal expirado ou anterior ao início');
      fresh.push(p);
      ack.add(a.id);
    }),
  );
  if (signal.aborted) return;
  const active = await db.pool.query<{ data: Decision }>(
    `select data from integration.polymarket_trial_clutch
   where user_id=$1 and (stage='queue' or signal_at>=$2)
   union (select data from integration.polymarket_trial_clutch where user_id=$1 and stage='open' and signal_at<$2 order by checked_at limit 80)`,
    [uid, now - lifetime],
  );
  const rows = new Map<string, Decision>(),
    updates = new Map<string, Decision>();
  for (const { data: p } of active.rows) {
    rows.set(key(p), p);
    if (p.stage === 'queue' || p.stage === 'open') updates.set(key(p), p);
  }
  const insert = (p: Decision) => {
    if (rows.has(key(p))) return;
    rows.set(key(p), p);
    updates.set(key(p), p);
  };
  fresh.forEach(insert);
  for (const p of rows.values()) {
    const sale = sales.get(p.source + ':' + p.token);
    if (sale && sale >= (p.smartAt ?? Infinity) && !p.sold) {
      p.sold = sale;
      updates.set(key(p), p);
    }
  }
  // A later qualifying purchase may agree even if an earlier wallet sold.
  const paired = new Set(
    [...rows.values()]
      .filter((p) => p.strategy === 'both' && p.stage !== 'skipped')
      .map((p) => p.token),
  );
  const eligible = online ? [...rows.values()].filter((p) => p.signal >= since) : [];
  for (const p of agreements(eligible, now).sort((a, b) => a.signal - b.signal)) {
    if (!paired.has(p.token)) {
      insert(p);
      paired.add(p.token);
    }
  }
  const pending = [...updates.values()].filter((p) => p.stage === 'queue');
  const taken = await db.pool.query<{ strategy: Strategy; token: string; signal_id: string }>(
    `select strategy,token,signal_id
 from integration.polymarket_trial_clutch where user_id=$1 and stage<>'skipped' and token=any($2::text[])`,
    [uid, pending.map((p) => p.token)],
  );
  const owners = new Map(taken.rows.map((r) => [r.strategy + ':' + r.token, r.signal_id]));
  for (const p of pending.sort(
    (a, b) => a.signal - b.signal || a.signalId.localeCompare(b.signalId),
  )) {
    const k = position(p),
      owner = owners.get(k);
    if (owner && owner !== p.signalId) skip(p, 'Seleção já acompanhada nesta estratégia');
    else if (p.sold) skip(p, 'Carteira vendeu antes da entrada');
    else if (!online) skip(p, 'Leitura do Telegram interrompida');
    else if (Math.min(p.aiAt ?? p.signal, p.smartAt ?? p.signal) < since)
      skip(p, 'Anterior à retomada do teste');
    else if (1 / p.price < rules.minOdd - 1e-9 || 1 / p.price > rules.maxOdd + 1e-9)
      skip(p, 'Fora da faixa de odds');
    else owners.set(k, p.signalId);
  }
  const balances = new Map<Strategy, Balance>();
  const amounts = await db.pool.query<Balance & { strategy: Strategy }>(
    `select strategy,
 ($2::numeric+sum(coalesce((data->>'received')::numeric,0)-(data->>'stake')::numeric-(data->>'fees')::numeric))::float8 cash,
 coalesce(sum((data->>'stake')::numeric+(data->>'fees')::numeric)filter(where stage='open'),0)::float8 exposure,
 count(*)filter(where stage='open')::int open from integration.polymarket_trial_clutch
 where user_id=$1 and stage in ('open','closed') group by 1`,
    [uid, rules.paperCapital],
  );
  for (const r of amounts.rows) balances.set(r.strategy, r);
  const batch = [...updates.values()]
    .filter((p) => p.stage === 'queue' || p.stage === 'open')
    .sort((a, b) => a.signal - b.signal);
  const data = await marketData([...new Set(batch.map((p) => p.token))], signal);
  if (signal.aborted) return;
  const at = Date.now();
  for (const p of batch) {
    const balance = balances.get(p.strategy) ?? { cash: rules.paperCapital, open: 0, exposure: 0 };
    balances.set(p.strategy, balance);
    if (p.stage === 'queue' && at - state.sampled >= 120000) {
      skip(p, 'Leitura do Telegram interrompida');
      continue;
    }
    if (p.stage === 'queue' && p.source && !feed.complete && at < p.deadline) {
      p.waitReason = 'Aguardando confirmação do histórico da carteira';
      continue;
    }
    evaluate(p, rules, balance, data, at);
  }
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // Do not queue behind a collector writing the same session. On contention
    // reload the inbox, rules, quotes and balances before deciding again.
    const cur = (await client.query<Run>(selectRun + ' for update of t,c nowait', [uid])).rows[0];
    if (
      !cur ||
      cur.created.getTime() !== run.created.getTime() ||
      cur.started !== started ||
      cur.clutch.since !== state.since ||
      cur.clutch.resumedAt !== state.resumedAt ||
      cur.clutch.cycle !== state.cycle ||
      JSON.stringify(cur.rules) !== JSON.stringify(rules)
    ) {
      await client.query('ROLLBACK');
      return;
    }
    if (updates.size)
      await client.query(
        `insert into integration.polymarket_trial_clutch as history
   (user_id,strategy,signal_id,signal_at,token,stage,data)
   select $1,x->>'strategy',x->>'signalId',(x->>'signal')::bigint,x->>'token',x->>'stage',x
   from jsonb_array_elements($2::jsonb)x
   on conflict(user_id,strategy,signal_id) do update set stage=excluded.stage,data=excluded.data,checked_at=now()
   where history.stage in ('queue','open') or (history.stage='skipped' and excluded.stage='skipped')`,
        [uid, JSON.stringify([...updates.values()])],
      );
    const next = cur.clutch;
    next.inbox = next.inbox.filter((a) => !ack.has(a.id));
    if (!feed.complete || (state.cycle && at - state.cycle >= lifetime)) next.gaps++;
    next.head = Math.max(state.head, feed.head);
    next.cycle = at;
    await client.query('update integration.polymarket_trial set clutch=$2 where user_id=$1', [
      uid,
      JSON.stringify(next),
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof Error && 'code' in error && error.code === '55P03') return 'busy';
    throw error;
  } finally {
    client.release();
  }
}

export function startClutch(db: Database, uid: string) {
  const ac = new AbortController();
  const task = (async () => {
    while (!ac.signal.aborted) {
      let interval = 10000;
      try {
        if ((await clutchTick(db, uid, ac.signal)) === 'busy') interval = 2000;
      } catch {
        if (!ac.signal.aborted) console.warn('CLUTCH_TRIAL_RETRY');
      }
      await delay(interval, undefined, { signal: ac.signal }).catch(() => undefined);
    }
  })();
  return {
    async stop() {
      ac.abort();
      await task;
    },
  };
}
