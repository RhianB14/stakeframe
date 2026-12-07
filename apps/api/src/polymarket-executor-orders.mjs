import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { OrderSide, OrderType } from '@polymarket/client';
import { postOrder, waitForOrderFillSettlement } from '@polymarket/client/actions';

const tokenPattern = /^(?:[0-9]{1,78}|0x[0-9a-f]{1,64})$/i;

function orderRequest(intent) {
  if (
    !intent.id ||
    !tokenPattern.test(intent.assetId) ||
    !Number.isFinite(intent.amount) ||
    intent.amount <= 0 ||
    !Number.isFinite(intent.price) ||
    intent.price <= 0 ||
    intent.price >= 1 ||
    !['buy', 'sell'].includes(intent.side)
  ) {
    throw new Error('Ordem inválida');
  }
  const common = { assetId: intent.assetId, orderType: OrderType.FOK };
  return intent.side === 'buy'
    ? {
        ...common,
        side: OrderSide.BUY,
        amount: intent.amount,
        maxSpend: intent.amount,
        maxPrice: intent.price,
      }
    : { ...common, side: OrderSide.SELL, shares: intent.amount, minPrice: intent.price };
}

async function append(file, record) {
  await file.writeFile(JSON.stringify(record) + '\n');
  await file.sync();
}

export async function executeMarketOrder(client, journal, intent) {
  const request = orderRequest(intent);
  await mkdir(journal, { recursive: true, mode: 0o700 });
  const id = createHash('sha256')
    .update(JSON.stringify([client.account.wallet.toLowerCase(), intent.id]))
    .digest('hex');
  const filename = join(journal, id + '.jsonl');
  const signedOrder = await client.createMarketOrder(request);
  let file;
  try {
    file = await open(filename, 'ax', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { status: 'already-attempted' };
  }

  try {
    // Persist the intent before submitting. Any ambiguous result requires
    // reconciliation and must never generate a replacement order automatically.
    await append(file, {
      status: 'submitting',
      wallet: client.account.wallet.toLowerCase(),
      intent,
    });
    const response = await postOrder(client)(signedOrder);
    await append(file, { status: 'responded', response });
    return { status: 'responded', response };
  } finally {
    await file.close();
  }
}

export async function readMarketOrderAttempt(client, journal, intentId) {
  const id = createHash('sha256')
    .update(JSON.stringify([client.account.wallet.toLowerCase(), intentId]))
    .digest('hex');
  const filename = join(journal, id + '.jsonl');
  const records = (await readFile(filename, 'utf8')).trim().split('\n').map(JSON.parse);
  return records.at(-1);
}

export async function listMarketOrderAttempts(client, journal) {
  const wallet = client.account.wallet.toLowerCase();
  const files = await readdir(journal).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const attempts = [];
  for (const file of files) {
    if (!/^[0-9a-f]{64}\.jsonl$/.test(file)) continue;
    const records = (await readFile(join(journal, file), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    const first = records[0];
    if (!first?.intent || (first.wallet && first.wallet !== wallet)) continue;
    const expected = createHash('sha256')
      .update(JSON.stringify([wallet, first.intent.id]))
      .digest('hex');
    if (file === expected + '.jsonl')
      attempts.push({ intent: first.intent, attempt: records.at(-1) });
  }
  return attempts;
}

export async function confirmMarketOrderFill(client, response) {
  return waitForOrderFillSettlement(client, response, { timeoutMs: 5000 });
}
