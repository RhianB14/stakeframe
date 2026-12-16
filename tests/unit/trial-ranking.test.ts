import { describe, expect, it, vi } from 'vitest';
import { trialReportSchema, type TrialReport } from '../../packages/shared/src/index.js';
import { TrialRankings, isRanking } from '../../packages/db/src/trial-ranking.js';
import { completeRanking } from '../../apps/web/src/product/trial-transfer.js';
import { ranked } from '../../apps/web/src/product/trial-model.js';

function fixture(count = 80): TrialReport {
  const members = Array.from({ length: count }, (_, i) => ({
    wallet: String(i),
    name: 'Perfil ' + i,
    groups: ['global'],
  }));
  return {
    total: count,
    results: members.map(({ name, wallet }, i) => ({
      name,
      wallet,
      open: i % 3,
      closed: i % 7,
      wins: 0,
      btc: 0,
      net: i % 7 === 0 ? 0 : (i % 5) - 2,
      fees: i * 0.1,
      cost: 5,
      cash: 999 + i,
    })),
    members,
    seen: null,
    latest: [],
    queued: 2,
    gaps: 1,
  };
}

describe('bounded incremental rankings', () => {
  it('previews exactly the first 25 from the full browser ordering, without exporting partial totals', () => {
    const versions = new TrialRankings();
    const report = fixture();
    const preview = trialReportSchema.parse(versions.send('org1', { ranking: 'start' }, report));
    expect(preview.transfer?.preview).toBe(80);
    expect(preview.results.map((r) => r.wallet)).toEqual(
      ranked(
        report.results.map((r) => ({ ...r, groups: [] })),
        'net',
        false,
      )
        .slice(0, 25)
        .map((r) => r.wallet),
    );
    expect(preview.members).toBeUndefined();
    expect(() => completeRanking(preview)).toThrow();
    expect(versions.finish('org2', preview.transfer!.revision)).toBeUndefined();
    expect(versions.finish('org1', preview.transfer!.revision)?.results).toEqual(report.results);
    expect(isRanking({ wallet: '0x' + '1'.repeat(40), ranking: 'refresh' })).toBe(false);
    expect(isRanking({ ranking: 'start', calendar: '1', category: 'Futebol' })).toBe(true);
  });
  it('reconstructs exact order, additions, edits and deletions without retransmitting unchanged rows', () => {
    const versions = new TrialRankings();
    const prev = versions.send('a', { ranking: 'refresh' }, fixture(2412));
    const current = fixture(2413);
    current.members![20]!.recovery = {
      cash: 1010,
      signals: 1,
      entered: 1,
      queued: 0,
      repeated: 0,
      skipped: 0,
    };
    current.results[0]!.net = -5.5476438;
    current.results.splice(2, 1);
    current.results.reverse();
    const delta = trialReportSchema.parse(
      versions.send('a', { ranking: 'refresh', revision: prev.transfer!.revision }, current),
    );
    expect(delta.results.length).toBe(2);
    expect(delta.members?.length).toBe(2);
    expect(JSON.stringify(delta).length).toBeLessThan(JSON.stringify(prev).length / 10);
    const next = completeRanking(delta, prev);
    expect(next).toEqual({ ...current, transfer: next.transfer });
    expect(next.results[1]).toBe(prev.results.at(-1));
    expect(() => completeRanking(delta)).toThrow();
    expect(() => completeRanking(delta, { ...prev, started: '2026-01-01T00:00:00Z' })).toThrow();
    delta.transfer!.patch!.results[0] = 99999;
    expect(() => completeRanking(delta, prev)).toThrow();
  });
  it('falls back to a fresh complete response on eviction, different scope and expiration', () => {
    vi.useFakeTimers();
    try {
      const versions = new TrialRankings();
      const report = fixture();
      const { revision } = versions.send('a', { ranking: 'start' }, report).transfer!;
      expect(
        versions.send('b', { ranking: 'refresh', revision }, report).transfer?.patch,
      ).toBeUndefined();
      for (let i = 0; i < 4; i++) versions.send('a', { ranking: 'start' }, report);
      expect(versions.finish('a', revision)).toBeUndefined();
      const last = versions.send('a', { ranking: 'start' }, report).transfer!;
      vi.advanceTimersByTime(90001);
      expect(versions.finish('a', last.revision)).toBeUndefined();
      expect(versions.send('a', { ranking: 'finish', revision }, report).results).toHaveLength(80);
    } finally {
      vi.useRealTimers();
    }
  });
});
