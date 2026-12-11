import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WalletType } from '@polymarket/client';
import {
  fetchTokenReferences,
  fetchTransaction,
  listPositions,
  PositionStatus,
  prepareGaslessTransaction,
} from '@polymarket/client/actions';
import {
  createPublicClient,
  encodeFunctionData,
  encodePacked,
  keccak256,
  fallback,
  http,
  parseAbi,
  zeroHash,
} from 'viem';
import { polygon } from 'viem/chains';

// Polygon mainnet only. No receiver, approval, transfer or sale is accepted.
const ctf = '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045';
const manager = '0x006F54F7f9A22e0000CC2AB60031000000ae9fEF';
const binary = '0x1000008dD9001B968442c1000017eaE6E0dA00Ba';
const router = '0x12121212006e4CD160D18e3f00711DA5c3372600';
const usdce = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const wrapped = '0x3A3BD7bb9528E159577F7C2e685CC81A765002E2';
const abi = parseAbi([
  'function balanceOf(address,uint256) view returns (uint256)',
  'function payoutNumerators(bytes32,uint256) view returns (uint256)',
  'function payoutDenominator(bytes32) view returns (uint256)',
  'function getCollectionId(bytes32,bytes32,uint256) view returns (bytes32)',
  'function getResult(bytes31) view returns (uint256[])',
  'function redeem(bytes31,uint256,uint256)',
  'function redeemPositions(address,bytes32,bytes32,uint256[])',
]);
const api = { listPositions, fetchTokenReferences, fetchTransaction, prepareGaslessTransaction };
const readOptions = () => ({ signal: AbortSignal.timeout(10000) });
const isZero = (value) => /^(?:0|0\.0+)$/.test(String(value));
const isToken = (value) => typeof value === 'string' && /^[1-9]\d{0,77}$/.test(value);

function polygonClient() {
  return createPublicClient({
    chain: polygon,
    transport: fallback(
      ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'].map((url) =>
        http(url, { timeout: 7500, retryCount: 0 }),
      ),
      { retryCount: 0 },
    ),
  });
}

async function positions(client, actions, status) {
  const user = client.account.wallet;
  const rows = [];
  for await (const page of actions.listPositions(
    client,
    { user, status, pageSize: 1000 },
    readOptions(),
  )) {
    if (page.limitReached || page.items.some((p) => p.wallet?.toLowerCase() !== user.toLowerCase()))
      throw Error('Posições incompletas ou divergentes');
    rows.push(...page.items);
  }
  return rows;
}

async function candidates(client, actions, pending) {
  const lost = await positions(client, actions, PositionStatus.RedeemableLost);
  if (!lost.length) return { count: 0, rows: [] };
  const held = await positions(client, actions, PositionStatus.Open);
  const byCondition = new Map();
  for (const p of held) {
    const key = p.conditionId?.toLowerCase();
    const group = byCondition.get(key) ?? [];
    group.push(p);
    byCondition.set(key, group);
  }
  const selected = new Map();
  for (const p of lost) {
    const id = p.conditionId?.toLowerCase();
    const group = byCondition.get(id);
    if (
      !/^0x[a-f0-9]{64}$/.test(id) ||
      group?.length !== 1 ||
      !isToken(p.assetId) ||
      !isToken(p.oppositeAssetId) ||
      p.assetId === p.oppositeAssetId ||
      ![0, 1].includes(p.outcomeIndex) ||
      pending.has(p.assetId)
    )
      continue;
    if (
      ![p, group[0]].every(
        (row) =>
          row.assetId === p.assetId &&
          row.assetId === row.tokenId &&
          row.status === PositionStatus.Redeemable &&
          row.redeemable === true &&
          row.outcomeIndex === p.outcomeIndex &&
          row.oppositeAssetId === p.oppositeAssetId &&
          Number.isFinite(Number(row.currentSize)) &&
          Number(row.currentSize) > 0 &&
          isZero(row.currentValue) &&
          isZero(row.currentPrice),
      )
    )
      continue;
    selected.set(id, p);
  }
  return { count: lost.length, rows: [...selected.values()] };
}

async function verifiedCalls(client, actions, rpc, rows) {
  const refs = await actions.fetchTokenReferences(
    client,
    { assetIds: rows.map((p) => p.assetId) },
    readOptions(),
  );
  const verified = [];
  const reads = [];
  for (const p of rows) {
    const ref = refs.find((r) => r.assetId === p.assetId);
    if (
      ref?.resolved !== true ||
      ref.closed !== true ||
      !isZero(ref.finalPrice) ||
      ref.conditionId?.toLowerCase() !== p.conditionId.toLowerCase() ||
      ref.outcomeIndex !== p.outcomeIndex ||
      ref.oppositeAssetId !== p.oppositeAssetId ||
      typeof p.negativeRisk !== 'boolean' ||
      ref.negRisk !== p.negativeRisk ||
      !['binary', 'v1_ctf'].includes(ref.module)
    )
      continue;
    const v2 = ref.module === 'binary';
    const idx = BigInt(p.outcomeIndex);
    const condition = v2 ? p.conditionId.slice(0, -2) : p.conditionId;
    if (v2 && (!p.conditionId.endsWith('00') || BigInt(p.conditionId) + idx !== BigInt(p.assetId)))
      continue;
    const at = reads.length;
    reads.push({
      address: v2 ? manager : ctf,
      abi,
      functionName: 'balanceOf',
      args: [client.account.wallet, BigInt(p.assetId)],
    });
    if (v2) reads.push({ address: binary, abi, functionName: 'getResult', args: [condition] });
    else
      reads.push(
        { address: ctf, abi, functionName: 'payoutNumerators', args: [condition, idx] },
        { address: ctf, abi, functionName: 'payoutDenominator', args: [condition] },
        {
          address: ctf,
          abi,
          functionName: 'getCollectionId',
          args: [zeroHash, condition, 1n << idx],
        },
      );
    verified.push({ p, idx, at, v2, condition });
  }
  if (!reads.length) return [];
  const result = await rpc.multicall({ allowFailure: true, contracts: reads, batchSize: 8000 });
  const calls = [];
  for (const { p, idx, at, v2, condition } of verified) {
    const amount = result[at].result;
    if (!(amount > 0n)) continue;
    const payout = result[at + 1].result;
    if (v2) {
      if (
        payout?.length !== 2 ||
        payout[p.outcomeIndex] !== 0n ||
        payout[1 - p.outcomeIndex] !== 1000000n
      )
        continue;
      // V2 supports redeeming only the losing side, down to the last base unit.
      calls.push({
        id: p.conditionId,

        to: router,
        data: encodeFunctionData({ abi, functionName: 'redeem', args: [condition, idx, amount] }),
      });
    } else {
      // CTF adapters always redeem BOTH balances, including fractions omitted by the Data API.
      if (payout !== 0n || !(result[at + 2].result > 0n)) continue;

      // Redeem a single index set on CTF itself to preserve the opposite side.
      const currency = p.negativeRisk ? wrapped : usdce;
      const collection = result[at + 3].result;
      if (
        !collection ||
        BigInt(keccak256(encodePacked(['address', 'bytes32'], [currency, collection]))) !==
          BigInt(p.assetId)
      )
        continue;
      calls.push({
        id: p.conditionId,

        to: ctf,
        data: encodeFunctionData({
          abi,
          functionName: 'redeemPositions',
          args: [currency, zeroHash, condition, [1n << idx]],
        }),
      });
    }
  }
  return calls;
}

async function prepare(client, actions, calls) {
  const wallet = client.account.wallet.toLowerCase();
  const workflow = await actions.prepareGaslessTransaction(client, {
    calls: calls.map(({ to, data }) => ({ to, data, value: 0n })),
    metadata: 'Redeem resolved losing positions',
  });
  const first = await workflow.next();
  if (first.done || first.value.kind !== 'requestAddress')
    throw Error('Fluxo de assinatura inesperado');
  const step = await workflow.next(client.account.signer);
  const { kind, payload } = step.value ?? {};
  const batch = payload?.message;
  if (
    step.done ||
    kind !== 'signGaslessTypedData' ||
    payload?.primaryType !== 'Batch' ||
    payload.domain.name !== 'DepositWallet' ||
    payload.domain.version !== '1' ||
    Number(payload.domain.chainId) !== 137 ||
    payload.domain.verifyingContract.toLowerCase() !== wallet ||
    batch.wallet.toLowerCase() !== wallet ||
    batch.calls.length !== calls.length ||
    !batch.calls.every(
      (c, i) =>
        c.target.toLowerCase() === calls[i].to.toLowerCase() &&
        c.data === calls[i].data &&
        BigInt(c.value) === 0n,
    )
  )
    throw Error('Lote de resgate divergente');
  return async () => {
    const signature = await client.signer.signTypedData(payload);
    const submitted = await workflow.next(signature);
    if (
      !submitted.done ||
      typeof submitted.value?.transactionId !== 'string' ||
      !submitted.value.transactionId
    )
      throw Error('Envio sem confirmação');
    return submitted.value.transactionId;
  };
}

async function record(file, data) {
  await file.writeFile(JSON.stringify(data) + '\n');
  await file.sync();
}

async function nextAttempt(client, actions, journal, condition, states) {
  const id = createHash('sha256')
    .update(client.account.wallet.toLowerCase() + ':' + condition.toLowerCase())
    .digest('hex');
  const filename = join(journal, id + '.loss');
  const raw = await readFile(filename, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (raw === null) return { filename };
  const last = JSON.parse(raw.trim().split('\n').at(-1));
  if (!last.transactionId || last.condition !== condition) throw Error('Envio ambíguo');
  if (!states.has(last.transactionId)) {
    const tx = await actions
      .fetchTransaction(client, { transactionId: last.transactionId }, readOptions())
      .catch(() => null);
    states.set(last.transactionId, tx?.state ?? 'UNKNOWN');
  }
  if (/^(?:STATE_)?(?:FAILED|INVALID)$/i.test(states.get(last.transactionId))) {
    const retry = join(journal, id + '-2.loss');
    const exists = await readFile(retry)
      .then(() => true)
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
    if (!exists) return { filename: retry, retry: true };
  }
}

// The order and P&L ledgers are deliberately untouched. Successful cleanup is
// verified from the wallet; no payout is inferred from a submitted transaction.
export async function cleanupResolvedLosses(
  client,
  journal,
  {
    actions = api,
    rpc = polygonClient(),
    pending = new Set(),
    submit = false,
    limit = 8,
    observe = () => {},
  } = {},
) {
  if (
    client.account.walletType !== WalletType.DEPOSIT_WALLET ||
    !/^0x[a-f0-9]{40}$/i.test(client.account.wallet)
  )
    throw Error('Carteira incompatível');
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw Error('Limite de limpeza inválido');
  const { count, rows } = await candidates(client, actions, pending);
  const states = new Map();
  const queued = [];
  for (const p of rows) {
    let attempt;
    try {
      attempt = await nextAttempt(client, actions, journal, p.conditionId, states);
    } catch {
      observe('LIMPEZA_REGISTRO_INDISPONIVEL');
      continue;
    }
    if (attempt) queued.push({ ...p, ...attempt });
  }
  for (let i = 0; i < queued.length; i += 32) {
    const group = queued.slice(i, i + 32);
    const safe = await verifiedCalls(client, actions, rpc, group);
    if (!safe.length) continue;
    const retry = safe.find((c) => group.some((p) => p.retry && p.conditionId === c.id));
    const calls = retry ? [retry] : safe.slice(0, limit);
    const send = await prepare(client, actions, calls);
    const report = {
      count,
      selected: calls.length,
    };
    if (!submit) return report;
    await mkdir(journal, { recursive: true, mode: 0o700 });
    const files = [];
    try {
      for (const { id } of calls) {
        const file = await open(group.find((p) => p.conditionId === id).filename, 'ax', 0o600);
        files.push({ file, condition: id });
      }
      for (const { file, condition } of files)
        await record(file, { condition, at: Date.now(), status: 'submitting' });
      const transactionId = await send();
      for (const { file, condition } of files)
        await record(file, { condition, transactionId, status: 'submitted' });
      return { ...report, transactionId };
    } finally {
      await Promise.all(files.map(({ file }) => file.close()));
    }
  }
  return { count, selected: 0 };
}

// One background sweep at a time. Never delay trading while waiting on a data provider.
export function createLossSweep(filename, journal, cleanup = cleanupResolvedLosses) {
  let next = 0;
  let running = false;
  return function sweep(client, pending, now, observe) {
    if (running || now < next || !client) return;
    running = true;
    next = now + 300_000;
    return (async () => {
      try {
        const config = await readFile(filename, 'utf8').catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (!config) return;
        const { wallet } = JSON.parse(config);
        if (!wallet || wallet.toLowerCase() !== client.account.wallet.toLowerCase()) {
          observe('LIMPEZA_CARTEIRA_DIVERGENTE');
          return;
        }
        const result = await cleanup(client, journal, {
          pending: new Set(pending),
          submit: true,
          observe,
        });
        console.info('LIMPEZA_PERDAS', result.count, result.selected);
        if (result.selected) next = now + 60_000;
      } catch {
        observe('LIMPEZA_PERDAS_INDISPONIVEL');
      } finally {
        running = false;
      }
    })();
  };
}
