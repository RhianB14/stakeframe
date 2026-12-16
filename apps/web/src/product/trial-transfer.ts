import { trialReportSchema, type TrialReport } from '@stakeframe/shared';
import { request } from './api.js';

function apply<T extends { wallet: string }>(old: T[], updates: T[], order: number[]) {
  const wallets = new Set<string>();
  return order.map((index) => {
    const row = index < 0 ? updates[-1 - index] : old[index];
    if (!row || wallets.has(row.wallet)) throw Error('Invalid ranking order');
    wallets.add(row.wallet);
    return row;
  });
}

export function completeRanking(next: TrialReport, previous?: TrialReport): TrialReport {
  const patch = next.transfer?.patch;
  if (next.transfer?.preview !== undefined) throw Error('Incomplete ranking');
  if (!patch) return next;
  if (
    !previous?.members ||
    previous.transfer?.revision !== patch.base ||
    previous.started !== next.started ||
    previous.transfer.preview !== undefined ||
    previous.transfer.patch ||
    !next.members ||
    patch.members.length !== next.total
  )
    throw Error('Incompatible ranking');
  return {
    ...next,
    transfer: { revision: next.transfer!.revision },
    results: apply(previous.results, next.results, patch.results),
    members: apply(previous.members, next.members, patch.members),
  };
}

export async function fetchRanking(
  params: URLSearchParams,
  signal: AbortSignal,
  previous: TrialReport | undefined,
  preview: (report: TrialReport) => () => void,
) {
  const read = (ranking: string, revision?: string) => {
    const query = new URLSearchParams(params);
    query.set('ranking', ranking);
    if (revision) query.set('revision', revision);
    return request('/api/v1/polymarket/paper-trial?' + query, trialReportSchema, { signal });
  };
  const base = previous?.transfer?.revision;
  let report = await read(base ? 'refresh' : 'start', base);
  if (report.transfer?.preview !== undefined) {
    signal.throwIfAborted();
    const dismiss = preview(report);
    try {
      report = await read('finish', report.transfer.revision);
    } finally {
      dismiss();
    }
  }
  try {
    return completeRanking(report, previous);
  } catch {
    // A missing base, cancelled navigation or corrupt order cannot produce a
    // partial ranking. Retry once without a revision, then surface the error.
    signal.throwIfAborted();
    return completeRanking(await read('refresh'));
  }
}
