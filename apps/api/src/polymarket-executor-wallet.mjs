import { readFile } from 'node:fs/promises';
import { AssetType, createSecureClient } from '@polymarket/client';
import { fetchBalanceAllowance, fetchClosedOnlyMode } from '@polymarket/client/actions';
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
