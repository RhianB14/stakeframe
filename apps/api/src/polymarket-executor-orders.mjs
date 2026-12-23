import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { OrderSide, OrderType } from '@polymarket/client';
import { fetchTickSize, postOrder, waitForOrderFillSettlement } from '@polymarket/client/actions';

const tokenPattern = /^(?:[0-9]{1,78}|0x[0-9a-f]{1,64})$/i;

export function marketOrderRequest(intent, tickSize) {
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
  const tick = Number(tickSize);
  if (![0.1, 0.01, 0.001, 0.0001].includes(tick)) throw new Error('Incremento de preço inválido');
  const scale = Math.round(1 / tick);
  const units = intent.price * scale;
  const nearest = Math.round(units);
  const exactUnits = Math.abs(units - nearest) < 1e-9 ? nearest : units;
  const priceUnits = intent.side === 'buy' ? Math.floor(exactUnits) : Math.ceil(exactUnits);
  if (priceUnits < 1 || priceUnits >= scale)
    throw new Error('Preço fora da faixa válida do mercado');
  const price = (priceUnits / scale).toFixed(Math.round(Math.log10(scale)));
  const common = { assetId: intent.assetId, orderType: OrderType.FOK };
  return intent.side === 'buy'
    ? {
        ...common,
        side: OrderSide.BUY,
        amount: intent.amount,
        maxSpend: intent.amount,
        maxPrice: price,
      }
    : { ...common, side: OrderSide.SELL, shares: intent.amount, minPrice: price };
}

async function append(file, record) {
  await file.writeFile(JSON.stringify(record) + '\n');
  await file.sync();
}

export function readOrderTick(client, intent) {
  return fetchTickSize(
    client,
    { assetId: intent.assetId },
    {
      signal: AbortSignal.timeout(5000),
    },
  );
}
export async function executeMarketOrder(client, journal, intent, preparedTick) {
  const tickSize = preparedTick ?? (await readOrderTick(client, intent));
  const request = marketOrderRequest(intent, tickSize);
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

export async function recordSaleRecovery(client, journal, intent, attempt, recovery) {
  const id = createHash('sha256')
    .update(JSON.stringify([client.account.wallet.toLowerCase(), intent.id]))
    .digest('hex');
  const file = await open(join(journal, id + '.jsonl'), 'a');
  try {
    await append(file, { ...attempt, ...recovery });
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
    if (file !== expected + '.jsonl') continue;
    if (first.intent.side === 'sell' && !Number.isFinite(first.intent.attemptedAt)) {
      const info = await stat(join(journal, file));
      first.intent.attemptedAt = Math.floor(info.birthtimeMs || info.mtimeMs);
    }
    attempts.push({ intent: first.intent, attempt: records.at(-1) });
  }
  return attempts;
}

export async function confirmMarketOrderFill(client, response) {
  return waitForOrderFillSettlement(client, response, { timeoutMs: 5000 });
}
