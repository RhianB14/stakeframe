import { afterEach, describe, it, expect, vi } from 'vitest';
import { snapshotRefresh } from '../../apps/worker/src/polymarket-snapshots.js';

const page = (cursor: string | null = null) =>
  Response.json({ data: [], pagination: { next_cursor: cursor } });
const controller = new AbortController();
function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const store = {
    positionSnapshotCandidates: vi.fn(
      async (wallets: string[], limit: number, cooling: string[] = []) =>
        wallets.filter((w) => !cooling.includes(w)).slice(0, limit),
    ),
    saveClosedPositionSnapshot: vi.fn(async () => undefined),
  };
  const fetcher = vi.fn<typeof fetch>(async () => page());
  const defer = vi.fn(() => false);
  return {
    warn,
    store,
    fetcher,
    defer,
    refresh: snapshotRefresh(store, controller.signal, defer, fetcher),
  };
}

describe('profile refresh scheduling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it('yields before reading or claiming another profile, then resumes', async () => {
    const { defer, refresh, store } = fixture();
    defer.mockReturnValueOnce(true);
    await refresh(['a']);
    expect(store.positionSnapshotCandidates).not.toHaveBeenCalled();
    defer.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValueOnce(true);
    await refresh(['a', 'b']);
    expect(store.saveClosedPositionSnapshot).toHaveBeenCalledTimes(1);
    await refresh(['b']);
    expect(store.saveClosedPositionSnapshot).toHaveBeenCalledTimes(2);
  });
  it('keeps previous history on a broken page and rotates past the failing profile', async () => {
    const { fetcher, refresh, store, warn } = fixture();
    fetcher.mockResolvedValueOnce(page('cursor')).mockResolvedValueOnce(page('cursor'));
    await refresh(['a', 'b', 'c']);
    expect(warn).toHaveBeenCalledWith(
      'POLYMARKET_POSITION_SNAPSHOT_FAILED',
      'POLYMARKET_POSITION_CURSOR_LOOP',
      2,
      5,
    );
    expect(store.saveClosedPositionSnapshot).toHaveBeenCalledTimes(1);
    expect(store.saveClosedPositionSnapshot).toHaveBeenCalledWith('b', expect.any(Array), true);
    await refresh(['a', 'c']);
    expect(store.positionSnapshotCandidates).toHaveBeenLastCalledWith(['a', 'c'], 2, ['a']);
    expect(store.saveClosedPositionSnapshot).toHaveBeenLastCalledWith('c', expect.any(Array), true);
    vi.setSystemTime(Date.now() + 300000);
    fetcher.mockResolvedValueOnce(Response.json({ invalid: 'private payload' }));
    await refresh(['a']);
    expect(warn).toHaveBeenLastCalledWith('POLYMARKET_POSITION_SNAPSHOT_FAILED', 'schema', 0, 10);
    vi.setSystemTime(Date.now() + 600000);
    await refresh(['a']);
    expect(store.saveClosedPositionSnapshot).toHaveBeenLastCalledWith('a', expect.any(Array), true);
  });
  it('respects Retry-After for the whole cache and does not try a second wallet', async () => {
    const { fetcher, refresh, store } = fixture();
    fetcher.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '130' } }),
    );
    await refresh(['a', 'b']);
    vi.setSystemTime(Date.now() + 129999);
    await refresh(['a', 'b']);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(store.saveClosedPositionSnapshot).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 1);
    await refresh(['a', 'b']);
    expect(store.saveClosedPositionSnapshot).toHaveBeenCalledTimes(2);
  });
});
