import { statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import type { Database } from '@stakeframe/db';

export type Pulse = {
  created?: number;
  outcome: 'ok' | 'cursor' | 'pagination' | 'both' | 'feed' | 'timeout' | 'processing';
  pages: number;
  metadata: number;
  books: number;
  reportFailed: boolean;
  repaired?: number;
  unresolved?: number;
  recoveryFailed?: boolean;
};

type Load = {
  cpu: number | null;
  ram: number | null;
  disk: number | null;
  backup: string | null;
  restoring?: boolean;
};
export function prioritizeCollection(load: Load | undefined, collectingSince: number, now: number) {
  return (
    load?.backup === 'running' ||
    load?.restoring === true ||
    (collectingSince > 0 && now - collectingSince >= 5000)
  );
}
function times() {
  const counts = cpus().map((c) => c.times);
  return {
    idle: counts.reduce((n, t) => n + t.idle, 0),
    total: counts.reduce((n, t) => n + t.idle + t.user + t.sys + t.nice + t.irq, 0),
  };
}
function usage(free: number, total: number) {
  return total > 0 && free >= 0 && free <= total
    ? Math.round(1000 * (1 - free / total)) / 10
    : null;
}

// One internal probe at a time, independent of feed reads. Never forward the
// response, database credentials, addresses or raw errors to the browser.
export function systemProbe(signal: AbortSignal): () => Load | undefined {
  if (signal.aborted || process.env.MONITORING_ENABLED !== 'true') return () => undefined;
  let last: ReturnType<typeof times> | undefined;
  let reading: Load | undefined,
    sampled = 0,
    busy = false;
  const refresh = () => {
    if (busy || signal.aborted) return;
    busy = true;
    void (async () => {
      const current = times(),
        before = last;
      last = current;
      const load: Load = {
        cpu: before ? usage(current.idle - before.idle, current.total - before.total) : null,
        ram: usage(freemem(), totalmem()),
        disk: null,
        backup: null,
      };
      const fs = await statfs('/').catch(() => null);
      if (signal.aborted) return;
      if (fs) load.disk = usage(fs.bavail, fs.blocks);
      try {
        const res = await fetch('http://operations:9092/status', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
          redirect: 'error',
        });
        if (res.ok) {
          const status = (await res.json()) as {
            lastRun: string;
            backup: string;
            restoring?: boolean;
          };
          load.restoring = status.restoring === true;
          if (status.lastRun === 'failed' || status.lastRun === 'running')
            load.backup = status.lastRun;
          else if (status.lastRun === 'ready' && ['ready', 'overdue'].includes(status.backup))
            load.backup = status.backup;
        } else await res.body?.cancel();
      } catch {
        /* Unknown is distinct from a successful backup. */
      }
      if (signal.aborted) return;
      reading = load;
      sampled = Date.now();
    })()
      .catch(() => {
        reading = undefined;
      })
      .finally(() => {
        busy = false;
      });
  };
  // Keep readings fresh even when the collection loop takes longer than the TTL.
  refresh();
  const timer = setInterval(refresh, 10000);
  timer.unref();
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  return () => (!signal.aborted && Date.now() - sampled < 30000 ? reading : undefined);
}

export async function savePulse(db: Database, uid: string, p: Pulse, elapsed: number, load?: Load) {
  if (p.created === undefined) return;
  // Bound storage and cleanup work. A delayed writer cannot attach to a new session.
  await db.pool.query(
    `with expired as (
    select sampled_at from integration.polymarket_trial_cycle
    where user_id=$1 and sampled_at<now()-interval '48 hours' order by sampled_at limit 64
  ), pruned as (
    delete from integration.polymarket_trial_cycle where user_id=$1 and sampled_at in (select sampled_at from expired)
  )
  insert into integration.polymarket_trial_cycle
  (user_id,outcome,elapsed_ms,pages,metadata_failures,book_failures,report_failed,repaired,unresolved,recovery_failed,backup,cpu_pct,ram_pct,disk_pct)
  select t.user_id,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15 from integration.polymarket_trial t
  where t.user_id=$1 and floor(extract(epoch from t.created_at)*1000)::bigint=$2`,
    [
      uid,
      p.created,
      p.outcome,
      Math.max(0, Math.round(elapsed)),
      p.pages,
      p.metadata,
      p.books,
      p.reportFailed,
      p.repaired ?? 0,
      p.unresolved ?? 0,
      p.recoveryFailed ?? false,
      load?.backup,
      load?.cpu,
      load?.ram,
      load?.disk,
    ],
  );
}
