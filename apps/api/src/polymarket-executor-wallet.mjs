import { readFile } from 'node:fs/promises';
import { AssetType, createSecureClient, OrderSide, WalletType } from '@polymarket/client';
import {
  fetchBalanceAllowance,
  fetchClosedOnlyMode,
  fetchPortfolioValue,
  listOpenOrders,
  listWalletOpenOrders,
} from '@polymarket/client/actions';
import { privateKey } from '@polymarket/client/viem';

export async function connectTradingWallet(credentialFile, apiKey) {
  const { wallet, key } = JSON.parse(await readFile(credentialFile, 'utf8'));
  if (
    typeof wallet !== 'string' ||
    !/^0x[0-9a-f]{40}$/i.test(wallet) ||
    typeof key !== 'string' ||
    !/^0x[0-9a-f]{64}$/i.test(key)
  ) {
    throw new Error('Credencial inválida');
  }
  const client = await createSecureClient({ wallet, signer: privateKey(key), apiKey });
  if (client.account.wallet.toLowerCase() !== wallet.toLowerCase()) {
    throw new Error('Carteira divergente');
  }
  return client;
}

export async function checkTradingWallet(client) {
  const signal = AbortSignal.timeout(7000);
  const [collateral, restriction] = await Promise.all([
    fetchBalanceAllowance(client, { assetType: AssetType.COLLATERAL }, { signal }),
    fetchClosedOnlyMode(client, { signal }),
  ]);
  return { collateral, restriction };
}

export function collateralValues(collateral) {
  return {
    balance: Number(collateral.balance) / 1e6,
    allowance: Math.max(
      0,
      ...Object.values(collateral.allowances).map((value) => Number(value) / 1e6),
    ),
  };
}

async function reservedCash(client, orders, signal) {
  let reserved = 0;
  const seen = new Set();
  for await (const { items } of orders(client, {}, { signal })) {
    for (const order of items) {
      if (order.side !== OrderSide.BUY || seen.has(order.id)) continue;
      seen.add(order.id);
      reserved +=
        Math.max(0, Number(order.originalSize) - Number(order.sizeMatched)) * Number(order.price);
    }
  }
  return reserved;
}

export async function readTradingBalances(
  client,
  {
    readCollateral = fetchBalanceAllowance,
    readPositions = fetchPortfolioValue,
    readOpenOrders = client.account.walletType === WalletType.DEPOSIT_WALLET
      ? listWalletOpenOrders
      : listOpenOrders,
    checkedAt = Date.now(),
  } = {},
) {
  const wallet = client.account.wallet.toLowerCase();
  const signal = AbortSignal.timeout(5000);
  const [collateral, positions, orders] = await Promise.allSettled([
    (async () => {
      const data = await readCollateral(client, { assetType: AssetType.COLLATERAL }, { signal });
      return collateralValues(data);
    })(),
    (async () => {
      const result = await readPositions(client, { user: wallet }, { signal });
      if (result.wallet.toLowerCase() !== wallet) throw new Error('Carteira divergente');
      return result.value == null || String(result.value).trim() === ''
        ? NaN
        : Number(result.value);
    })(),
    reservedCash(client, readOpenOrders, signal),
  ]);
  const balance = collateral.status === 'fulfilled' ? collateral.value.balance : NaN;
  const allowance = collateral.status === 'fulfilled' ? collateral.value.allowance : NaN;
  const reserved = orders.status === 'fulfilled' ? orders.value : NaN;
  const positionsValue = positions.status === 'fulfilled' ? positions.value : NaN;
  const available = Math.max(0, Math.min(balance, allowance) - reserved);
  const portfolio = balance + positionsValue;
  return {
    checkedAt,
    available: balance >= 0 && Number.isFinite(available) ? available : null,
    positionsValue: positionsValue >= 0 && Number.isFinite(positionsValue) ? positionsValue : null,
    portfolio: balance >= 0 && positionsValue >= 0 && Number.isFinite(portfolio) ? portfolio : null,
  };
}
