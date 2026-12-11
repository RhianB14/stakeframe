import {
  listAccountTrades,
  listActivity,
  listPositions,
  PositionStatus,
} from '@polymarket/client/actions';

const actions = { listAccountTrades, listActivity, listPositions };
const hashPattern = /^0x[\da-f]{64}$/i;
const sharePrecision = 1e-6;
const saleDust = 0.01;
const readOptions = () => ({ signal: AbortSignal.timeout(5000) });
const entryTime = (entry) => entry.executedAt ?? entry.at;
const remaining = (entry) => Math.max(0, entry.shares - (entry.exit?.filled ?? 0));

function settle(entry, at) {
  entry.received = entry.exit.proceeds;
  entry.pnl = entry.received - entry.stake - (entry.entryFees ?? 0);
  entry.settledAt = at;
  entry.settlementLoggedAt = Date.now();
}

async function readSales(client, api, groups, used, start) {
  const sales = new Map();
  const seen = new Set();
  const activity = api.listActivity(
    client,
    {
      user: client.account.wallet,
      type: ['TRADE'],
      side: 'SELL',
      pageSize: 1000,
      window: { start: new Date(start) },
    },
    readOptions(),
  );
  for await (const { items, limitReached } of activity) {
    if (limitReached) throw new Error('Histórico de vendas incompleto');
    for (const row of items) {
      if (row.wallet && row.wallet.toLowerCase() !== client.account.wallet.toLowerCase())
        throw new Error('Carteira divergente');
      if (
        row.type !== 'TRADE' ||
        row.side !== 'SELL' ||
        row.isCombo ||
        !hashPattern.test(row.transactionHash)
      )
        continue;
      const group = groups.get(row.assetId);
      if (!group || !Number.isSafeInteger(row.timestamp) || row.timestamp < entryTime(group[0]))
        continue;
      const hash = row.transactionHash.toLowerCase();
      const key = row.assetId + ':' + hash;
      if (used.has(key)) continue;
      const shares = Number(row.shares);
      const proceeds = Number(row.amount);
      if (!Number.isFinite(shares) || shares <= 0 || !Number.isFinite(proceeds) || proceeds <= 0)
        continue;
      const event = [key, row.timestamp, shares, proceeds].join(':');
      if (seen.has(event)) continue;
      seen.add(event);
      const previous = sales.get(key);
      sales.set(key, {
        asset: row.assetId,
        hash,
        at: Math.min(previous?.at ?? row.timestamp, row.timestamp),
        shares: (previous?.shares ?? 0) + shares,
        proceeds: (previous?.proceeds ?? 0) + proceeds,
      });
    }
  }
  return [...sales.values()].sort((a, b) => a.at - b.at || a.hash.localeCompare(b.hash));
}

async function readOrderOrigins(client, api, asset, start, knownOrders) {
  const origins = new Map();
  const trades = api.listAccountTrades(
    client,
    { assetId: asset, after: String(Math.max(0, Math.floor(start / 1000) - 1)) },
    readOptions(),
  );
  for await (const { items } of trades) {
    for (const trade of items) {
      if (!hashPattern.test(trade.transactionHash)) continue;
      const hash = trade.transactionHash.toLowerCase();
      const automated =
        knownOrders.has(trade.takerOrderId) ||
        trade.makerOrders?.some((order) => knownOrders.has(order.orderId));
      if (automated) origins.set(hash, 'bot');
      else if (!origins.has(hash) && /^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status))
        origins.set(hash, 'external');
    }
  }
  return origins;
}

function allocateSale(entries, sale) {
  let unallocated = sale.shares;
  for (const entry of entries) {
    if (unallocated <= sharePrecision) break;
    if (entry.pnl !== undefined || sale.at < entryTime(entry)) continue;
    const sold = Math.min(unallocated, remaining(entry));
    if (sold <= sharePrecision) continue;
    entry.exit = {
      filled: (entry.exit?.filled ?? 0) + sold,
      proceeds: (entry.exit?.proceeds ?? 0) + sale.proceeds * (sold / sale.shares),
      fingerprint: entry.exit?.fingerprint ?? sale.hash,
    };
    entry.manualSales = [
      ...(entry.manualSales ?? []),
      {
        transactionHash: sale.hash,
        at: sale.at,
        shares: sold,
        received: sale.proceeds * (sold / sale.shares),
      },
    ];
    unallocated -= sold;
    if (remaining(entry) <= sharePrecision) settle(entry, sale.at);
  }
}

async function settleDust(client, api, groups) {
  const candidates = new Map();
  for (const [asset, group] of groups) {
    const open = group.filter((entry) => entry.pnl === undefined);
    if (
      open.length &&
      open.every((entry) => entry.manualSales?.length) &&
      open.reduce((total, entry) => total + remaining(entry), 0) <= saleDust + sharePrecision
    )
      candidates.set(asset, open);
  }
  if (!candidates.size) return;

  const positions = api.listPositions(
    client,
    {
      user: client.account.wallet,
      status: PositionStatus.Closed,
      includeArchived: true,
      filterType: 'TOKENS',
      filterAmount: 0,
      pageSize: 1000,
    },
    readOptions(),
  );
  const confirmed = new Set();
  for await (const { items, limitReached } of positions) {
    if (limitReached) return;
    for (const position of items) {
      const token = position.assetId ?? position.tokenId;
      const open = candidates.get(token);
      if (!open) continue;
      // A CLOSED row can still own redeemable fractions. Only round off when
      // the last wallet movement was this sale and the wallet explicitly shows zero.
      const lastSale = Math.max(
        ...open.flatMap((entry) => entry.manualSales.map((sale) => sale.at)),
      );
      if (
        position.wallet?.toLowerCase() === client.account.wallet.toLowerCase() &&
        position.status === PositionStatus.Closed &&
        !position.redeemable &&
        position.currentSize != null &&
        Number(position.currentSize) === 0 &&
        position.lastEventAt === lastSale
      )
        confirmed.add(token);
      else candidates.delete(token);
    }
  }
  for (const [token, open] of candidates) {
    if (!confirmed.has(token)) continue;
    for (const entry of open) {
      settle(entry, Math.max(...entry.manualSales.map((sale) => sale.at)));
    }
  }
}

export async function reconcileManualSales(client, entries, pendingSales, attempts, api = actions) {
  const groups = new Map();
  const used = new Set();
  const knownOrders = new Map();
  const rememberOrder = (asset, id) => {
    if (!id) return;
    if (!knownOrders.has(asset)) knownOrders.set(asset, new Set());
    knownOrders.get(asset).add(id);
  };
  for (const entry of entries) {
    for (const sale of entry.manualSales ?? []) {
      used.add(entry.token + ':' + sale.transactionHash.toLowerCase());
    }
    rememberOrder(entry.token, entry.closeOrderId);
    rememberOrder(entry.token, entry.targetSale?.orderId);
    for (const sale of entry.sales ?? []) rememberOrder(entry.token, sale.orderId);
    if (
      entry.exit?.fingerprint &&
      !entry.manualSales?.some((sale) => sale.transactionHash === entry.exit.fingerprint)
    )
      rememberOrder(entry.token, entry.exit.fingerprint);
    if (entry.pnl !== undefined || pendingSales.has(entry.token.toLowerCase())) continue;
    if (!groups.has(entry.token)) groups.set(entry.token, []);
    groups.get(entry.token).push(entry);
  }
  if (!groups.size) return;
  let start = Infinity;
  for (const group of groups.values()) {
    group.sort((a, b) => entryTime(a) - entryTime(b) || a.id.localeCompare(b.id));
    start = Math.min(start, entryTime(group[0]));
  }
  const sales = await readSales(client, api, groups, used, start);
  for (const { intent, attempt } of attempts) {
    if (intent.side === 'sell' && attempt.response?.ok)
      rememberOrder(intent.assetId, attempt.response.orderId);
  }
  const origins = new Map();
  const verifiedAssets = new Set(groups.keys());
  for (const sale of sales) {
    const group = groups.get(sale.asset);
    const orders = knownOrders.get(sale.asset);
    if (orders?.size) {
      if (!origins.has(sale.asset)) {
        const origin = await readOrderOrigins(
          client,
          api,
          sale.asset,
          entryTime(group[0]),
          orders,
        ).catch(() => new Map());
        origins.set(sale.asset, origin);
      }
      const origin = origins.get(sale.asset).get(sale.hash);
      if (!origin) verifiedAssets.delete(sale.asset);
      if (origin !== 'external') continue;
    }
    allocateSale(group, sale);
  }
  await settleDust(client, api, groups);
  return verifiedAssets;
}
