import { executeCopyIntent } from './polymarket-executor-copy.mjs';
import { checkTradingWallet, connectTradingWallet } from './polymarket-executor-wallet.mjs';

export async function createTradingExecutor(credentialFile, journal) {
  const client = await connectTradingWallet(credentialFile);
  return {
    check: async () => {
      const { restriction } = await checkTradingWallet(client);
      return !restriction;
    },
    execute: (intent) => executeCopyIntent(client, journal, intent),
  };
}

export async function copyPositions({
  executor,
  state,
  trades,
  traders,
  books,
  profiles,
  selectEntries,
}) {
  const real = state.real ?? { requestedAt: null, entries: [] };
  const entries = real.entries.map((entry) => ({ ...entry }));
  if (real.requestedAt === null) return state;

  for (const entry of entries) {
    if (entry.pnl !== undefined) continue;
    const profile = profiles.get(entry.wallet.toLowerCase());
    if (!profile?.complete || profile.open.some((position) => position.tokenId === entry.token))
      continue;
    const closed = profile.closed.some(
      (position) => position.tokenId === entry.token && position.activityAt * 1000 >= entry.at,
    );
    if (!closed) continue;
    const minimum = state.settings.minExitPrice;
    const bids = books.get(entry.token)?.bids ?? [];
    const best = Math.max(
      0,
      ...bids.filter((bid) => Number(bid.size) > 0).map((bid) => Number(bid.price)),
    );
    if (best <= 0 || best < minimum) continue;
    const result = await executor.execute({
      id: 'sell:' + entry.id,
      side: 'sell',
      assetId: entry.token,
      amount: entry.shares,
      price: Math.max(minimum, Math.min(best, 0.99)),
    });
    if (result.status === 'confirmed') {
      entry.pnl = result.collateral - entry.stake;
      entry.settledAt = Date.now();
    } else if (result.status === 'pending-reconciliation') {
      return { ...state, real: { ...real, entries, issue: 'Venda aguarda confirmação.' } };
    }
  }

  const copyState = {
    ...state,
    startedAt: real.requestedAt,
    settings: { ...state.settings, reinforcementMin: 0 },
    entries,
    reinforcementSeen: [],
    reinforcementPending: {},
    log: [],
  };
  const candidates = selectEntries(copyState, trades, traders, books);
  const known = new Set(entries.map((entry) => entry.id));
  for (const entry of candidates.entries) {
    if (known.has(entry.id) || entry.reason) continue;
    const signal = trades.find((trade) => trade.id === entry.id);
    if (!signal) continue;
    const price =
      1 /
      Math.max(
        state.settings.minOdd,
        state.settings.maxOddDrop > 0 ? 1 / signal.price - state.settings.maxOddDrop : 0,
      );
    const result = await executor.execute({
      id: 'buy:' + entry.id,
      side: 'buy',
      assetId: entry.token,
      amount: state.settings.stake,
      price,
    });
    if (result.status === 'confirmed') {
      entries.push({
        ...entry,
        shares: result.shares,
        orderId: result.orderId,
        odd: result.shares / result.collateral,
        stake: result.collateral,
        entryFees: 0,
      });
    } else if (result.status === 'pending-reconciliation') {
      return { ...state, real: { ...real, entries, issue: 'Compra aguarda confirmação.' } };
    }
  }
  return { ...state, real: { ...real, entries, issue: '' } };
}
