import { randomUUID } from 'node:crypto';
import { listActivity } from '@polymarket/client/actions';

const transactionHashPattern = /^0x[\da-f]{64}$/i;
const movementKinds = new Map([
  ['DEPOSIT', 'deposit'],
  ['WITHDRAWAL', 'withdrawal'],
]);

export async function syncBankrollMovements(
  client,
  bankroll,
  { now, from = now },
  readActivity = listActivity,
) {
  const wallet = client.account.wallet.toLowerCase();
  const cutoff = Number.isSafeInteger(from) && from > 0 && from <= now ? from : now;
  const lastManualAt = bankroll.movements.reduce(
    (last, row) => (row.transactionHash ? last : Math.max(last, row.at)),
    0,
  );
  const currentSync = bankroll.sync ?? { wallet, from: Math.max(cutoff, lastManualAt + 1) };
  if (currentSync.wallet.toLowerCase() !== wallet)
    return { ...bankroll, sync: { ...currentSync, issue: 'wallet-changed' } };

  const sync = { ...currentSync };
  delete sync.issue;
  const known = new Set(
    bankroll.movements
      .filter((row) => row.transactionHash)
      .map((row) => row.kind + ':' + row.transactionHash.toLowerCase()),
  );
  const added = [];
  try {
    const history = readActivity(
      client,
      {
        user: wallet,
        type: ['DEPOSIT', 'WITHDRAWAL'],
        window: { start: new Date(sync.from) },
        pageSize: 100,
      },
      { signal: AbortSignal.timeout(7000) },
    );
    for await (const page of history) {
      for (const activity of page.items) {
        const kind = movementKinds.get(activity.type);
        if (!kind || activity.timestamp < sync.from) continue;
        const amount = Number(activity.amount);
        if (
          !transactionHashPattern.test(activity.transactionHash) ||
          !Number.isSafeInteger(activity.timestamp) ||
          !Number.isFinite(amount) ||
          amount <= 0
        )
          throw new Error('Movimentação inválida na atividade da carteira');
        const transactionHash = activity.transactionHash.toLowerCase();
        const key = kind + ':' + transactionHash;
        if (known.has(key)) continue;
        known.add(key);
        added.push({ id: randomUUID(), kind, amount, at: activity.timestamp, transactionHash });
      }
    }
  } catch {
    return { ...bankroll, sync: { ...sync, issue: 'unavailable' } };
  }

  return {
    ...bankroll,
    sync: { ...sync, checkedAt: now },
    movements: [...bankroll.movements, ...added.sort((left, right) => left.at - right.at)],
  };
}
