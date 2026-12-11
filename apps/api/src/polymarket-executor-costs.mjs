import { listActivity } from '@polymarket/client/actions';

const hashPattern = /^0x[\da-f]{64}$/i;
const minute = 60_000;
const day = 86_400_000;
const time = (entry) => entry.executedAt ?? entry.confirmedAt ?? entry.at;
const key = (token, hash) => token + ':' + hash.toLowerCase();
const sameSize = (a, b) => Math.abs(a - b) <= 1.000001e-6;
const micros = (value) => Math.round(value * 1e6) / 1e6;
// The wallet settles in microdollars. A sub-micro fee comes from subtracting
// the executor's reconstructed fill price, not a settled fee.
const needsEntryCost = (row) =>
  row.entryFees == null || Math.abs(row.entryFees - micros(row.entryFees)) > 1e-9;
const legacyTarget = (row) =>
  row.exit && row.targetSale && !row.sales?.some((s) => s.orderId === row.targetSale.orderId)
    ? row.targetSale
    : undefined;

function grossCost(fill) {
  const price = Number(fill.price);
  if (fill.price == null) return undefined;
  return price > 0 && price <= 1 ? micros(Number(fill.shares) * price) : NaN;
}

export function hasPendingFees(row) {
  return (
    needsEntryCost(row) ||
    Boolean(legacyTarget(row)) ||
    row.sales?.some((sale) => sale.fee === undefined) ||
    row.manualSales?.some((sale) => sale.shares && sale.fee === undefined)
  );
}

function recordCost(entry, paid, gross) {
  if (!Number.isFinite(paid) || paid > entry.shares + 1e-6) return;
  if (entry.entryFees != null && !sameSize(entry.stake + entry.entryFees, paid)) return;
  const principal = gross ?? micros(entry.stake);
  if (!Number.isFinite(principal) || principal <= 0 || principal > micros(paid)) return;
  if (entry.pnl !== undefined && !Number.isFinite(entry.received)) return;
  // A delayed fill can use a rounded order price. Only the wallet's executed
  // price times the confirmed quantity separates principal from the debit.
  if (gross != null) entry.odd = entry.shares / principal;
  entry.stake = principal;
  entry.entryFees = micros(paid - principal);
  if (entry.pnl !== undefined) entry.pnl = entry.received - entry.stake - entry.entryFees;
}

// Compare wallet debits with the fee-exclusive fill. Never infer a cost from a
// current position's average price: a token can span many buys and partial exits.
export async function reconcileEntryCosts(client, entries, read = listActivity, cycle = 0) {
  const missing = entries.filter((row) => needsEntryCost(row) && !row.reason);
  if (!missing.length) return;
  // Rotate bounded windows so an ambiguous old fill cannot starve newer ones.
  const days = [...new Set(missing.map((row) => Math.floor(time(row) / day)))].sort(
    (a, b) => b - a,
  );
  const start = days[cycle % days.length] * day;
  const wallet = client.account.wallet.toLowerCase();
  const activity = read(
    client,
    {
      user: wallet,
      type: ['TRADE'],
      side: 'BUY',
      pageSize: 1000,
      window: {
        start: new Date(start - minute),
        end: new Date(Math.min(Date.now(), start + day + minute)),
      },
    },
    { signal: AbortSignal.timeout(5000) },
  );
  const buys = new Map();
  for await (const { items, limitReached } of activity) {
    if (limitReached) throw new Error('Histórico de compras incompleto');
    for (const row of items) {
      if (
        row.type !== 'TRADE' ||
        row.side !== 'BUY' ||
        row.isCombo ||
        row.wallet?.toLowerCase() !== wallet ||
        !hashPattern.test(row.transactionHash) ||
        !row.assetId ||
        !Number.isSafeInteger(row.timestamp) ||
        !(Number(row.shares) > 0) ||
        !(Number(row.amount) > 0)
      )
        continue;
      const id = key(row.assetId, row.transactionHash);
      const prior = buys.get(id);
      // Repeated pages must not double the debit. An inconsistent hash is unsafe.
      if (!prior) buys.set(id, row);
      else if (
        prior.shares !== row.shares ||
        prior.amount !== row.amount ||
        prior.price !== row.price
      )
        buys.set(id, { conflict: true });
    }
  }
  const owners = new Map();
  for (const entry of entries) {
    for (const hash of entry.entryTransactions ?? []) {
      const id = key(entry.token, hash);
      owners.set(id, owners.has(id) ? null : entry);
    }
  }
  const legacy = new Map();
  for (const entry of entries) {
    if (entry.reason || time(entry) < start - 2 * minute || time(entry) >= start + day + 2 * minute)
      continue;
    if (entry.entryTransactions?.length) {
      if (!needsEntryCost(entry)) continue;
      const fills = entry.entryTransactions.map((hash) => {
        const id = key(entry.token, hash);
        return owners.get(id) === entry ? buys.get(id) : undefined;
      });
      if (
        fills.every((row) => row && !row.conflict) &&
        sameSize(
          fills.reduce((n, row) => n + Number(row.shares), 0),
          entry.shares,
        )
      )
        recordCost(
          entry,
          fills.reduce((n, row) => n + Number(row.amount), 0),
          fills.every((row) => row.price != null)
            ? micros(fills.reduce((n, row) => n + grossCost(row), 0))
            : undefined,
        );
      continue;
    }
    if (!legacy.has(entry.token)) legacy.set(entry.token, []);
    legacy.get(entry.token).push(entry);
  }
  // Older snapshots have no transaction hashes. Require an unambiguous match
  // in both directions, including already accounted orders in the same window.
  const candidates = new Map();
  for (const [id, row] of buys) {
    if (owners.has(id) || row.conflict) continue;
    const matches = legacy
      .get(row.assetId)
      ?.filter(
        (entry) =>
          sameSize(entry.shares, Number(row.shares)) &&
          Math.abs(time(entry) - row.timestamp) <= minute,
      );
    if (!matches?.length) continue;
    for (const entry of matches) {
      if (!candidates.has(entry)) candidates.set(entry, []);
      candidates.get(entry).push({ matches, paid: Number(row.amount), gross: grossCost(row) });
    }
  }
  const matched = [];
  for (const [entry, fills] of candidates) {
    if (!needsEntryCost(entry) || time(entry) < start || time(entry) >= start + day) continue;
    const { matches, paid, gross } = fills[0];
    // Simultaneous identical buys can be costed as a set without assigning a
    // speculative transaction to an individual order.
    if (
      fills.length === matches.length &&
      matches.every(
        (other) => candidates.get(other)?.length === fills.length && other.stake === entry.stake,
      ) &&
      fills.every(
        (fill) =>
          fill.paid === paid &&
          fill.gross === gross &&
          fill.matches.length === matches.length &&
          fill.matches.every((other, index) => other === matches[index]),
      )
    )
      matched.push({ entry, paid, gross });
  }
  // Snapshot all matches before updating any principal in an identical group.
  for (const { entry, paid, gross } of matched) recordCost(entry, paid, gross);
}

// Match actual credits to recorded fills, never to a quote. Historical orders
// without hashes require a unique asset, size, amount and time match both ways.
export async function reconcileSaleCosts(client, entries, read = listActivity, cycle = 0) {
  for (const entry of entries) {
    const target = legacyTarget(entry);
    if (!entry.reason && target)
      entry.sales = [...(entry.sales ?? []), { ...target, target: true }];
  }
  const sales = entries
    .filter((entry) => !entry.reason && entry.exit)
    .flatMap((entry) => [
      ...(entry.sales ?? []).map((sale) => ({ entry, sale, hashes: sale.transactions })),
      ...(entry.manualSales ?? [])
        .filter((sale) => sale.shares && sale.received != null)
        .map((sale) => ({ entry, sale, hashes: [sale.transactionHash], manual: true })),
    ]);
  const days = [
    ...new Set(
      sales.filter((x) => x.sale.fee === undefined).map((x) => Math.floor(x.sale.at / day)),
    ),
  ].sort((a, b) => b - a);
  if (!days.length) return;
  const start = days[cycle % days.length] * day;
  const wallet = client.account.wallet.toLowerCase();
  const activity = read(
    client,
    {
      user: wallet,
      type: ['TRADE'],
      side: 'SELL',
      pageSize: 1000,
      window: {
        start: new Date(start - minute),
        end: new Date(Math.min(Date.now(), start + day + minute)),
      },
    },
    { signal: AbortSignal.timeout(5000) },
  );
  const credits = new Map();
  for await (const { items, limitReached } of activity) {
    if (limitReached) throw new Error('Histórico de vendas incompleto');
    for (const row of items) {
      if (
        row.type !== 'TRADE' ||
        row.side !== 'SELL' ||
        row.isCombo ||
        row.wallet?.toLowerCase() !== wallet ||
        !hashPattern.test(row.transactionHash) ||
        !row.assetId ||
        !Number.isSafeInteger(row.timestamp)
      )
        continue;
      const id = key(row.assetId, row.transactionHash);
      const shares = Number(row.shares),
        net = Number(row.amount),
        price = Number(row.price);
      const gross = Math.round(shares * price * 1e6) / 1e6;
      const prev = credits.get(id);
      if (
        !(
          shares > 0 &&
          Number.isFinite(shares) &&
          price > 0 &&
          price <= 1 &&
          net > 0 &&
          net <= gross + 1e-6
        ) ||
        (credits.has(id) &&
          (!prev || prev.shares !== shares || prev.net !== net || prev.gross !== gross))
      ) {
        credits.set(id, null);
        continue;
      }
      credits.set(id, { shares, net, gross, at: row.timestamp, token: row.assetId });
    }
  }
  const assigned = new Map();
  for (const item of sales)
    for (const hash of item.hashes ?? []) {
      const id = key(item.entry.token, hash);
      if (!assigned.has(id)) assigned.set(id, []);
      assigned.get(id).push(item);
    }
  const possible = new Map();
  const uses = new Map();
  for (const item of sales) {
    const { entry, sale, hashes } = item;
    if (hashes?.length) continue;
    const matches = [];
    for (const [id, credit] of credits) {
      if (
        !credit ||
        assigned.has(id) ||
        entry.token !== credit.token ||
        Math.abs(sale.at - credit.at) > minute ||
        !sameSize(sale.shares, credit.shares) ||
        !(sameSize(sale.received, credit.net) || sameSize(sale.received, credit.gross))
      )
        continue;
      matches.push(credit);
      if (!uses.has(credit)) uses.set(credit, []);
      uses.get(credit).push(item);
    }
    if (matches.length) possible.set(item, matches);
  }
  for (const item of sales) {
    const { entry, sale, hashes, manual } = item;
    if (sale.fee !== undefined || sale.at < start || sale.at >= start + day) continue;
    let fills;
    if (hashes?.length) {
      const ids = hashes.map((hash) => key(entry.token, hash));
      if (
        new Set(ids).size !== ids.length ||
        ids.some(
          (id) =>
            !credits.get(id) ||
            (assigned.get(id).length > 1 &&
              (!assigned.get(id).every((x) => x.manual) ||
                assigned.get(id).reduce((n, x) => n + x.sale.shares, 0) >
                  credits.get(id).shares + 1e-6)),
        )
      )
        continue;
      fills = ids.map((id) => credits.get(id));
    } else {
      const matches = possible.get(item);
      if (!matches) continue;
      // An indistinguishable set is safe only when both sides have the same
      // cardinality and every possible pairing produces the exact same fee.
      const first = matches[0];
      const owners = uses.get(first);
      if (
        matches.length !== owners.length ||
        !matches.every(
          (x) =>
            x.shares === first.shares &&
            x.net === first.net &&
            x.gross === first.gross &&
            uses.get(x).length === owners.length &&
            uses.get(x).every((owner, i) => owner === owners[i]),
        ) ||
        !owners.every((owner) => possible.get(owner)?.length === matches.length)
      )
        continue;
      fills = [first];
    }
    const shares = fills.reduce((n, x) => n + x.shares, 0);
    const ratio = manual ? sale.shares / shares : 1;
    if (manual ? !(ratio > 0 && ratio <= 1.000001) : !sameSize(shares, sale.shares)) continue;
    const received = fills.reduce((n, x) => n + x.net, 0) * ratio;
    const gross = fills.reduce((n, x) => n + x.gross, 0) * ratio;
    if (!sameSize(received, sale.received) && !sameSize(gross, sale.received)) continue;
    const delta = received - sale.received;
    if (entry.pnl !== undefined && !Number.isFinite(entry.received)) continue;
    const field = manual ? 'manualSales' : 'sales';
    entry[field] = entry[field].map((s) =>
      s === sale ? { ...s, received, fee: Math.max(0, gross - received) } : s,
    );
    if (!manual && entry.targetSale?.orderId === sale.orderId)
      entry.targetSale = { ...entry.targetSale, received };
    if (delta !== 0) {
      entry.exit = { ...entry.exit, proceeds: entry.exit.proceeds + delta };
      if (entry.pnl !== undefined) {
        entry.received += delta;
        entry.pnl = entry.received - entry.stake - (entry.entryFees ?? 0);
      }
    }
  }
}
