import { randomUUID } from 'node:crypto';
import type { TrialQuery, TrialReport } from '@stakeframe/shared';

export function isRanking(query: TrialQuery) {
  return (
    !!query.ranking &&
    Object.keys(query).every((key) => ['category', 'calendar', 'ranking', 'revision'].includes(key))
  );
}

function changes<T extends { wallet: string }>(previous: T[], current: T[]) {
  const indexes = new Map(previous.map((row, i) => [row.wallet, i]));
  const changed: T[] = [];
  const refs = current.map((row) => {
    const i = indexes.get(row.wallet);
    return i !== undefined && JSON.stringify(previous[i]) === JSON.stringify(row)
      ? i
      : -changed.push(row);
  });
  return { changed, refs };
}

// Per service, never global. The transaction has already authenticated the
// owner and read the current session before a continuation can see any rows.
// Only the continuation reuses a snapshot. Refresh always reads live facts.
export class TrialRankings {
  private readonly snapshots = new Map<
    string,
    { at: number; scope: string; report: TrialReport }
  >();

  private lookup(scope: string, revision?: string) {
    const item = revision ? this.snapshots.get(revision) : undefined;
    return item?.scope === scope && Date.now() - item.at < 90000 ? item.report : undefined;
  }

  finish(scope: string, revision?: string) {
    return this.lookup(scope, revision);
  }

  send(scope: string, query: TrialQuery, report: TrialReport): TrialReport {
    if (
      !report.members ||
      report.members.length > 8000 ||
      report.results.length > 8000 ||
      Buffer.byteLength(JSON.stringify(report)) > 2_000_000
    )
      return report;
    const previous = query.ranking === 'refresh' ? this.lookup(scope, query.revision) : undefined;
    const revision = randomUUID();
    const complete = { ...report, transfer: { revision } };
    // Four bounded snapshots cover alternating tabs. Eviction, process changes
    // and stale IDs all degrade to a single full response.
    while (this.snapshots.size >= 4) this.snapshots.delete(this.snapshots.keys().next().value!);
    this.snapshots.set(revision, { at: Date.now(), scope, report: complete });
    setTimeout(() => this.snapshots.delete(revision), 90000).unref();
    if (previous?.members && query.revision) {
      const results = changes(previous.results, report.results);
      const members = changes(previous.members, report.members);
      return {
        ...report,
        results: results.changed,
        members: members.changed,
        transfer: {
          revision,
          patch: { base: query.revision, results: results.refs, members: members.refs },
        },
      };
    }
    if (query.ranking !== 'start' || report.results.length <= 50) return complete;
    // Match the browser's default net ranking, including its tie breakers.
    const results = [...report.results]
      .sort(
        (a, b) =>
          Number(b.closed > 0) - Number(a.closed > 0) ||
          (a.closed && b.closed ? b.net - a.net : 0) ||
          b.closed - a.closed ||
          b.open - a.open ||
          a.wallet.localeCompare(b.wallet),
      )
      .slice(0, 25);
    // Never expose partial rows as a complete statement or an export.
    return {
      seen: report.seen,
      gaps: report.gaps,
      queued: report.queued,
      total: report.total,
      latest: [],
      results,
      transfer: { revision, preview: report.results.length },
    };
  }
}
