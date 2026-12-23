import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { relayerApiKey } from '@polymarket/client';
import { fetchTokenReferences, listPositions, PositionStatus } from '@polymarket/client/actions';
import { syncBankrollMovements } from './polymarket-executor-bankroll.mjs';
import {
  hasPendingFees,
  reconcileEntryCosts,
  reconcileSaleCosts,
} from './polymarket-executor-costs.mjs';
import { reconcileManualSales } from './polymarket-executor-manual-sales.mjs';
import { redeemWinningEntries } from './polymarket-executor-redemption.mjs';
import { createLossSweep } from './polymarket-executor-loss-cleanup.mjs';
import {
  listMarketOrderAttempts,
  readOrderTick,
  recordSaleRecovery,
} from './polymarket-executor-orders.mjs';
import {
  executeCopyIntent,
  reconcileCopyIntent,
  recoverMissingSale,
} from './polymarket-executor-copy.mjs';
import {
  checkTradingWallet,
  collateralValues,
  connectTradingWallet,
  readTradingBalances,
} from './polymarket-executor-wallet.mjs';

// Match the public trade collector without overlapping cycles or busy-looping on slow requests.
export function executionPollDelay(started, now) {
  return Math.max(500, 3000 - Math.max(0, now - started));
}

const dayInBrazil = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
export function recordEquity(state, wallet, balances) {
  if (
    !wallet ||
    !balances ||
    !Number.isFinite(balances.available) ||
    !Number.isFinite(balances.portfolio)
  )
    return;
  const { checkedAt, available, portfolio } = balances;
  if (!Number.isSafeInteger(checkedAt) || checkedAt <= 0 || checkedAt > 8.64e15) return;
  const sync = state.bankroll?.sync;
  const from = Math.max(sync?.from ?? 0, state.settings.bankrollImportFrom ?? 0);
  if (
    checkedAt < from ||
    sync?.issue === 'wallet-changed' ||
    (sync && sync.wallet.toLowerCase() !== wallet.toLowerCase())
  )
    return;
  const previous = state.real?.dailyEquity;
  const samples =
    previous?.wallet.toLowerCase() === wallet.toLowerCase()
      ? previous.samples.filter((sample) => sample.checkedAt >= from)
      : [];
  if (samples.at(-1)?.checkedAt >= checkedAt) return;
  const day = dayInBrazil.format(checkedAt);
  return {
    wallet,
    samples: [
      ...samples.filter((s) => s.day !== day),
      { day, checkedAt, available, portfolio },
    ].slice(-366),
  };
}

const liquidityWindow = 15 * 60_000;
const liquidityQueueLimit = 250;
const insufficientLiquidity = 'Liquidez insuficiente dentro da odd permitida.';
const missingBook = 'Livro de ofertas indisponível para esta seleção.';

const pendingOrderIssue =
  'Há ordens aguardando confirmação. Só as seleções afetadas estão bloqueadas.';
const previousPendingOrderIssues = new Set([
  pendingOrderIssue,
  'Ordem anterior aguarda confirmação.',
  'Venda aguarda confirmação.',
  'Compra aguarda confirmação.',
  'Compra ainda não localizada na Polymarket. Apenas a seleção afetada está bloqueada.',
]);

// The wallet lifecycle can report a resolved loser before the market reference has its final price.
export async function confirmResolvedLosses(
  client,
  assets,
  api = { fetchTokenReferences, listPositions },
) {
  const losses = new Set();
  const unresolved = new Set(assets);
  const batches = Array.from({ length: Math.ceil(assets.length / 50) }, (_, i) =>
    assets.slice(i * 50, (i + 1) * 50),
  );
  const pages = await Promise.allSettled(
    batches.map((assetIds) =>
      api.fetchTokenReferences(client, { assetIds }, { signal: AbortSignal.timeout(5000) }),
    ),
  );
  for (const page of pages) {
    if (page.status !== 'fulfilled') continue;
    for (const reference of page.value) {
      const price = reference.finalPrice;
      if (
        !reference.resolved ||
        price == null ||
        String(price).trim() === '' ||
        !Number.isFinite(Number(price))
      )
        continue;
      if (unresolved.delete(reference.assetId) && Number(price) === 0)
        losses.add(reference.assetId);
    }
  }
  if (unresolved.size) {
    try {
      const positions = api.listPositions(
        client,
        {
          user: client.account.wallet,
          status: PositionStatus.RedeemableLost,
          pageSize: 1000,
        },
        { signal: AbortSignal.timeout(5000) },
      );
      for await (const { items } of positions) {
        for (const position of items) {
          if (unresolved.delete(position.tokenId)) losses.add(position.tokenId);
        }
        if (!unresolved.size) break;
      }
    } catch {
      // Keep confirmed references; unavailable wallet pages are checked on the next reconciliation.
    }
  }
  return losses;
}

export async function createTradingExecutor(credentialFile, journal) {
  const client = await connectTradingWallet(credentialFile);
  let redemptionClient;
  let nextRedemptionCheck = 0;
  let nextManualSalesCheck = 0;
  let nextCostCheck = 0;
  let costCycle = 0;
  let orderAttempts = [];
  const saleChecks = new Map();
  const firstEligible = new Map();
  const sweepLosses = createLossSweep(join(dirname(credentialFile), 'loss-cleanup'), journal);
  const redemptionLogAt = new Map();
  function observeRedemption(code) {
    const now = Date.now();
    if (now < (redemptionLogAt.get(code) ?? 0)) return;
    redemptionLogAt.set(code, now + 120_000);
    if (code === 'RESGATE_CREDITO_CONCILIADO' || code === 'RESGATE_ENVIADO_AO_RELAYER')
      console.info(code);
    else console.warn(code);
  }
  return {
    wallet: client.account.wallet.toLowerCase(),
    balances: (checkedAt) => readTradingBalances(client, { checkedAt }),
    syncBankroll: (bankroll, window) => syncBankrollMovements(client, bankroll, window),
    async reconcileEntryCosts(entries) {
      const now = Date.now();
      if (now < nextCostCheck || !entries.some(hasPendingFees)) return;
      nextCostCheck = now + 30_000;
      const cycle = costCycle++;
      const checks = await Promise.allSettled([
        reconcileEntryCosts(client, entries, undefined, cycle),
        reconcileSaleCosts(client, entries, undefined, cycle),
      ]);
      if (checks.some((check) => check.status === 'rejected'))
        console.warn('TAXAS_POLYMARKET_PENDENTES');
    },
    async reconcileManualSales(entries, pendingSales) {
      const now = Date.now();
      if (now < nextManualSalesCheck || !entries.some((entry) => entry.pnl === undefined)) return;
      nextManualSalesCheck = now + 20_000;
      return reconcileManualSales(client, entries, pendingSales, orderAttempts);
    },
    confirmResolvedLosses: (assets) => confirmResolvedLosses(client, assets),
    async redeem(entries, pendingSales) {
      const now = Date.now();
      if (now < nextRedemptionCheck) return;
      nextRedemptionCheck = now + 20_000;
      if (!redemptionClient) {
        try {
          const config = await readFile(
            join(dirname(credentialFile), 'redemption-relayer'),
            'utf8',
          ).catch((error) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          if (config) {
            const { key, address } = JSON.parse(config);
            if (
              typeof key !== 'string' ||
              !key.trim() ||
              typeof address !== 'string' ||
              client.account.signer.toLowerCase() !== address.toLowerCase()
            )
              throw new Error('Credencial de resgate inválida ou de outro assinante');
            redemptionClient = await connectTradingWallet(
              credentialFile,
              relayerApiKey({ key, address }),
            );
          }
        } catch {
          observeRedemption('RESGATE_CREDENCIAL_RELAYER_INDISPONIVEL');
        }
      }
      let sendingWinner = false;
      await redeemWinningEntries(redemptionClient ?? client, journal, entries, undefined, {
        submit: Boolean(redemptionClient),
        pendingSales,
        firstEligible,
        now,
        observe(code) {
          if (code.startsWith('RESGATE_ENVIO') || code === 'RESGATE_ENVIADO_AO_RELAYER')
            sendingWinner = true;
          observeRedemption(code);
        },
      });
      if (!sendingWinner && redemptionClient) {
        const pending = new Set(pendingSales);
        for (const entry of entries) if (entry.pnl === undefined) pending.add(entry.token);
        void sweepLosses(redemptionClient, pending, now, observeRedemption);
      }
    },
    check: async () => {
      const { collateral, restriction } = await checkTradingWallet(client);
      return {
        closedOnly: restriction,
        ...collateralValues(collateral),
      };
    },
    async *recover(entries, resolutions = new Map()) {
      orderAttempts = await listMarketOrderAttempts(client, journal);
      for (const { intent, attempt } of orderAttempts) {
        const entry = entries.find((row) => row.id === intent.entry?.id);
        if (
          intent.side === 'buy'
            ? entry
            : !entry ||
              entry.pnl !== undefined ||
              (entry.exit?.filled ?? 0) > (intent.previouslyFilled ?? 0)
        )
          continue;
        let result =
          attempt.recovery ??
          (await reconcileCopyIntent(client, intent, attempt).catch(() => ({
            status: 'pending-reconciliation',
          })));
        if (
          (result.orderNotFound ||
            (attempt.retired && result.status === 'pending-reconciliation')) &&
          intent.side === 'sell'
        ) {
          const prior = saleChecks.get(intent.id);
          if (!prior || Date.now() - prior.checkedAt >= 60_000) {
            const expected = entries
              .filter((row) => row.token === intent.assetId && row.pnl === undefined)
              .reduce((sum, row) => sum + row.shares - (row.exit?.filled ?? 0), 0);
            const checkedAt = Date.now();
            result = await recoverMissingSale(
              client,
              intent,
              result.orderId ?? attempt.response?.orderId,
              expected,
              undefined,
              attempt.retired === true,
              () => recordSaleRecovery(client, journal, intent, attempt, { retired: true }),
              resolutions.has(intent.assetId) || entry.marketResolvedAt !== undefined,
            ).catch(() => result);
            result = { ...result, checkedAt };
            if (result.status !== 'pending-reconciliation') {
              await recordSaleRecovery(client, journal, intent, attempt, { recovery: result });
              saleChecks.delete(intent.id);
            } else saleChecks.set(intent.id, result);
          } else result = prior;
        }
        yield { intent, result };
      }
    },
    async hasRedemptionAttempt(token) {
      const id = createHash('sha256')
        .update(JSON.stringify([client.account.wallet.toLowerCase(), token]))
        .digest('hex');
      return access(join(journal, id + '.redeem'))
        .then(() => true)
        .catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return false;
        });
    },
    async execute(intent) {
      let preparedTick;
      if (intent.side === 'buy') {
        // Overlap reads only. No signature, journal or submission before all checks succeed.
        const [{ collateral, restriction }, tick] = await Promise.all([
          checkTradingWallet(client),
          readOrderTick(client, intent).then(
            (value) => ({ value }),
            () => ({ unavailable: true }),
          ),
        ]);
        preparedTick = tick;
        const required = BigInt(Math.ceil(intent.amount * 1e6));
        if (restriction) return { status: 'rejected', code: 'CONTA_SOMENTE_ENCERRAMENTO' };
        if (collateral.balance < required)
          return { status: 'rejected', code: 'SALDO_INSUFICIENTE' };
        if (!Object.values(collateral.allowances).some((value) => value >= required))
          return { status: 'rejected', code: 'AUTORIZACAO_INSUFICIENTE' };
      }
      return executeCopyIntent(client, journal, intent, preparedTick);
    },
  };
}

// Only the server's sport ID is authoritative. No title guessing on the VPS.
export function copySportBlock(trade, trader) {
  const allowed = trader?.copySports;
  if (allowed == null) return null;
  if (!trade.copySport) return 'Esporte não identificado para a cópia deste tipster.';
  return Array.isArray(allowed) && allowed.includes(trade.copySport)
    ? null
    : 'Esporte fora da seleção de cópia deste tipster.';
}

export async function copyPositions({
  executor,
  state,
  trades,
  traders,
  feedTrades = [],
  favoritesAvailable = true,
  refreshFavorite,
  books = new Map(),
  profiles,
  resolutions = new Map(),
  selectEntries,
  allowBuy = true,
}) {
  const real = state.real ?? { requestedAt: null, entries: [] };
  const entries = real.entries.map((entry) => ({ ...entry }));
  const pendingAssets = new Set();
  const pendingSales = new Set();
  const pendingBuys = [];
  const lastRejectedSale = new Map();
  const lastRejectedCopySale = new Map();
  for await (const { intent, result } of executor.recover?.(entries, resolutions) ?? []) {
    if (intent.side === 'sell')
      recordSaleCheck(
        entries.find((row) => row.id === intent.entry?.id),
        intent,
        result,
      );
    if (result.status === 'pending-reconciliation') {
      pendingAssets.add(intent.assetId.toLowerCase());
      if (intent.side === 'buy' && intent.entry)
        pendingBuys.push({ ...intent.entry, stake: intent.amount });
      if (intent.side === 'sell') pendingSales.add(intent.assetId.toLowerCase());
      continue;
    }
    if (result.status === 'rejected' && intent.side === 'sell') {
      const attempts =
        intent.closeReason === 'auto-sell-999' ? lastRejectedSale : lastRejectedCopySale;
      const key = intent.entry.id;
      if ((attempts.get(key)?.attemptedAt ?? -1) < intent.attemptedAt) attempts.set(key, intent);
    }
    if (result.status !== 'confirmed') continue;
    if (intent.side === 'buy' && intent.entry) {
      if (entries.some((row) => row.orderId === result.orderId || row.id === intent.entry.id))
        continue;
      entries.push(confirmedBuy(intent.entry, result));
    } else if (intent.side === 'sell') {
      const entry = entries.find((row) => row.id === intent.entry?.id);
      if (entry) applySale(entry, result, intent.closeReason);
    }
  }

  async function reconcileCosts() {
    try {
      await executor.reconcileEntryCosts?.(entries);
    } catch {
      console.warn('CUSTOS_DE_COMPRA_POLYMARKET_PENDENTES');
    }
  }
  let verifiedSales;
  try {
    verifiedSales = await executor.reconcileManualSales?.(entries, pendingSales);
  } catch {
    console.warn('ERRO_NA_CONCILIACAO_DE_VENDAS_MANUAIS_POLYMARKET');
  }
  try {
    await executor.redeem?.(entries, pendingSales);
  } catch {
    console.warn('ERRO_NO_RESGATE_POLYMARKET');
  }

  const assetsWithoutResolution = [
    ...new Set(
      entries
        .filter(
          (entry) =>
            entry.pnl === undefined &&
            verifiedSales?.has(entry.token) &&
            !resolutions.has(entry.token),
        )
        .map((entry) => entry.token),
    ),
  ];
  const confirmedLosses = assetsWithoutResolution.length
    ? await executor.confirmResolvedLosses?.(assetsWithoutResolution)
    : undefined;
  const autoSell =
    state.settings.autoSell999 === 1 && real.requestedAt != null && state.startedAt === null;
  const remainingByToken = new Map();
  if (autoSell) {
    for (const entry of entries) {
      if (entry.pnl === undefined)
        remainingByToken.set(
          entry.token,
          (remainingByToken.get(entry.token) ?? 0) +
            Math.max(0, entry.shares - (entry.exit?.filled ?? 0)),
        );
    }
  }
  for (const entry of entries) {
    if (entry.pnl !== undefined) continue;
    const resolved =
      resolutions.get(entry.token) ??
      (confirmedLosses?.has(entry.token) ? { payout: 0 } : undefined);
    if (resolved) {
      const now = Date.now();
      entry.marketResolvedAt ??= now;
      if (
        resolved.payout === 0 &&
        verifiedSales?.has(entry.token) &&
        !pendingSales.has(entry.token.toLowerCase())
      ) {
        const resolvedAt = Date.parse(resolved.resolvedAt ?? '');
        const buyAt = entry.executedAt ?? entry.at;
        entry.settledAt =
          resolvedAt >= buyAt && resolvedAt <= now ? resolvedAt : entry.marketResolvedAt;
        entry.settlementLoggedAt = now;
        entry.received = entry.exit?.proceeds ?? 0;
        entry.pnl = entry.received - entry.stake - (entry.entryFees ?? 0);
        entry.resolvedLoss = true;
      }
      continue;
    }
    if (entry.marketResolvedAt !== undefined || pendingAssets.has(entry.token.toLowerCase()))
      continue;
    const filled = entry.exit?.filled ?? 0;
    const remaining = entry.shares - filled;
    if (remaining < 0.01 - 1e-9) continue;
    const bids = books.get(entry.token)?.bids ?? [];
    const depth = bids.reduce((sum, bid) => {
      const price = Number(bid.price);
      const size = Number(bid.size);
      return price >= 0.999 && price < 1 && Number.isFinite(size) && size > 0 ? sum + size : sum;
    }, 0);
    const atTarget = autoSell && depth > 0 && depth + 1e-9 >= remainingByToken.get(entry.token);
    let price;
    let sale;
    if (atTarget) {
      const previous = lastRejectedSale.get(entry.id);
      const now = Date.now();
      if (previous && now - previous.attemptedAt < Math.min(previous.attempt, 15) * 60_000)
        continue;
      if (await executor.hasRedemptionAttempt?.(entry.token)) continue;
      price = 0.999;
      const attempt = (previous?.attempt ?? 0) + 1;
      sale = {
        closeReason: 'auto-sell-999',
        attempt,
        attemptedAt: now,
        id: 'sell-999:' + entry.id + ':' + filled + ':' + attempt,
      };
    } else {
      const profile = profiles.get(entry.wallet.toLowerCase());
      if (!profile?.complete || profile.open.some((position) => position.tokenId === entry.token))
        continue;
      if (
        !profile.closed.some(
          (position) => position.tokenId === entry.token && position.activityAt * 1000 >= entry.at,
        )
      )
        continue;
      const minimum = state.settings.minExitPrice;
      const best = Math.max(
        0,
        ...bids.filter((bid) => Number(bid.size) > 0).map((bid) => Number(bid.price)),
      );
      if (best <= 0 || best < minimum) continue;
      price = Math.max(minimum, Math.min(best, 0.99));
      const previous = lastRejectedCopySale.get(entry.id);
      const attempt = (previous?.attempt ?? (previous ? 1 : 0)) + 1;
      if (previous && Date.now() - previous.attemptedAt < Math.min(attempt - 1, 15) * 60_000)
        continue;
      sale = {
        id:
          'sell:' +
          entry.id +
          (filled > 0 ? ':' + filled : '') +
          (attempt > 1 ? ':retry:' + attempt : ''),
        attempt,
      };
    }
    sale.attemptedAt ??= Date.now();
    const result = await executeSelection(executor, {
      ...sale,
      previouslyFilled: filled,
      entry: { id: entry.id },
      side: 'sell',
      assetId: entry.token,
      amount: remaining,
      price,
    });
    recordSaleCheck(entry, sale, result);
    if (result.status === 'confirmed') {
      applySale(entry, result, sale.closeReason);
    } else if (result.status === 'pending-reconciliation') {
      pendingAssets.add(entry.token.toLowerCase());
    }
  }

  const rejected = new Map((real.rejected ?? []).map((row) => [row.id, row]));
  const queue = new Map((real.liquidityQueue ?? []).map((item) => [item.trade.id, item]));
  const decided = new Set([...entries, ...pendingBuys].map((entry) => entry.id));
  const copied = new Set(entries.map((entry) => entry.wallet.toLowerCase() + ':' + entry.token));
  const selectionOf = (trade) => trade.wallet.toLowerCase() + ':' + trade.tokenId;
  const lastSale = new Map();
  for (const trade of feedTrades) {
    if (trade.side !== 'SELL') continue;
    const selection = selectionOf(trade);
    lastSale.set(selection, Math.max(lastSale.get(selection) ?? -1, trade.timestamp));
  }
  const signalWasSold = (trade) => (lastSale.get(selectionOf(trade)) ?? -1) >= trade.timestamp;
  const now = Date.now();
  const ruleAtDecision = decisionRules(state.settings);
  const rejectWaiting = (trade, reason, decisionAt = now) => {
    rejected.set(
      trade.id,
      signalDecision(trade, traders, state.settings.stake, reason, decisionAt, ruleAtDecision),
    );
    queue.delete(trade.id);
  };
  for (const { trade, account, expiresAt } of queue.values()) {
    const trader = traders.get(trade.wallet.toLowerCase());
    const sportBlock = copySportBlock(trade, trader);
    if (
      real.requestedAt === null ||
      state.startedAt !== null ||
      decided.has(trade.id) ||
      rejected.has(trade.id) ||
      copied.has(selectionOf(trade))
    ) {
      queue.delete(trade.id);
    } else if (account !== executor.wallet) {
      rejectWaiting(trade, 'A carteira mudou enquanto o sinal aguardava liquidez.');
    } else if (expiresAt <= now) {
      rejectWaiting(trade, 'Prazo para aguardar liquidez encerrado.');
    } else if (signalWasSold(trade) || resolutions.has(trade.tokenId)) {
      rejectWaiting(trade, 'Sinal deixou de ser válido enquanto aguardava liquidez.');
    } else if (sportBlock) {
      rejectWaiting(trade, sportBlock);
    } else if (
      trade.timestamp * 1000 < Math.max(real.requestedAt, trader?.copyEnabledAt ?? 0) ||
      (favoritesAvailable && !trader)
    ) {
      rejectWaiting(trade, 'A cópia deste sinal foi desativada enquanto aguardava liquidez.');
    }
  }
  const queueState = () =>
    queue.size || real.liquidityQueue ? { liquidityQueue: [...queue.values()] } : {};

  if (!allowBuy || real.requestedAt === null) {
    await reconcileCosts();
    const issue = previousPendingOrderIssues.has(real.issue) ? '' : real.issue;
    return {
      ...state,
      real: {
        ...real,
        entries,
        issue: pendingAssets.size ? pendingOrderIssue : issue,
        ...queueState(),
        ...(real.rejected || rejected.size ? { rejected: [...rejected.values()].slice(-500) } : {}),
      },
    };
  }

  const copyState = {
    ...state,
    startedAt: real.requestedAt,
    settings: { ...state.settings, reinforcementMin: 0 },
    // Reserve the stake and position count even if an unconfirmed buy already filled.
    entries: [...entries, ...pendingBuys],
    reinforcementSeen: [],
    reinforcementPending: {},
    log: [],
  };
  const eligible = trades.filter((trade) => {
    if (rejected.has(trade.id) || decided.has(trade.id) || resolutions.has(trade.tokenId))
      return false;
    const trader = traders.get(trade.wallet.toLowerCase());
    if (!favoritesAvailable || !trader || trader.tipsPaused) return false;
    const sportBlock = copySportBlock(trade, trader);
    if (sportBlock) {
      rejectWaiting(trade, sportBlock);
      return false;
    }
    return !pendingAssets.has(trade.tokenId.toLowerCase());
  });
  const signals = new Map(eligible.map((trade) => [trade.id, trade]));
  const candidates = selectEntries(copyState, eligible, traders, books);
  let issue = '';
  for (const entry of candidates.entries) {
    const signal = signals.get(entry.id);
    if (!signal || decided.has(entry.id) || pendingAssets.has(entry.token.toLowerCase())) continue;
    const waiting = queue.get(entry.id);
    const decisionAt = Date.now();
    if (waiting && waiting.expiresAt <= decisionAt) {
      rejectWaiting(signal, 'Prazo para aguardar liquidez encerrado.', decisionAt);
      continue;
    }
    if (entry.reason) {
      if (waiting && entry.reason === missingBook) continue;
      if (entry.reason === insufficientLiquidity && executor.wallet && !signalWasSold(signal)) {
        const expiresAt = Math.min(signal.timestamp * 1000, decisionAt) + liquidityWindow;
        if (waiting || (decisionAt < expiresAt && queue.size < liquidityQueueLimit)) {
          if (!waiting)
            queue.set(entry.id, {
              account: executor.wallet,
              trade: signal,
              queuedAt: decisionAt,
              expiresAt,
            });
          continue;
        }
      }
      queue.delete(entry.id);
      rejected.set(entry.id, {
        ...entry,
        ...signalMetadata(signal),
        decisionAt: Date.now(),
        executionAttempts: 0,
        ruleAtDecision,
      });
      continue;
    }
    // The profile can change during the book lookup and reconciliation.
    // Re-read before an actionable buy, without blocking exits or recording
    // a permanent rejection on transient transport failure.
    if (refreshFavorite) {
      const wallet = signal.wallet.toLowerCase();
      let latest;
      try {
        latest = await refreshFavorite(wallet);
      } catch {
        issue = 'Não foi possível conferir os filtros de cópia. Nova tentativa no próximo ciclo.';
        break;
      }
      const checkedAt = Date.now();
      if (waiting && waiting.expiresAt <= checkedAt) {
        rejectWaiting(signal, 'Prazo para aguardar liquidez encerrado.', checkedAt);
        continue;
      }
      if (
        !latest ||
        latest.id !== traders.get(wallet)?.id ||
        latest.tipsPaused ||
        signal.timestamp * 1000 < (latest.copyEnabledAt ?? 0)
      ) {
        rejectWaiting(signal, 'A seleção de cópia mudou antes da compra.', checkedAt);
        continue;
      }
      const block = copySportBlock(signal, latest);
      if (block) {
        rejectWaiting(signal, block, checkedAt);
        continue;
      }
    }
    queue.delete(entry.id);
    const price =
      1 /
      Math.max(
        state.settings.minOdd,
        state.settings.maxOddDrop > 0 ? 1 / signal.price - state.settings.maxOddDrop : 0,
      );
    const signalEntry = {
      ...entry,
      ...signalMetadata(signal),
      decisionAt,
      signalOdd: 1 / signal.price,
      signalAt: signal.timestamp * 1000,
    };
    const result = await executeSelection(executor, {
      id: 'buy:' + entry.id,
      entry: signalEntry,
      side: 'buy',
      assetId: entry.token,
      amount: state.settings.stake,
      price,
    });
    if (result.status === 'preflight-unavailable') {
      if (waiting) queue.set(entry.id, waiting);
      issue = 'Incremento de preço indisponível. Nenhuma compra enviada para a seleção.';
      continue;
    }
    if (result.status === 'confirmed') {
      entries.push(confirmedBuy(signalEntry, result));
    } else if (result.status === 'pending-reconciliation') {
      pendingAssets.add(entry.token.toLowerCase());
    } else {
      issue = 'Compra recusada pela Polymarket: ' + result.code;
      rejected.set(entry.id, {
        ...entry,
        ...signalMetadata(signal),
        reason: issue,
        decisionAt: Date.now(),
        executionAttempts: 1,
        ruleAtDecision,
      });
    }
  }
  // Include new fills in this snapshot without delaying the order loop.
  await reconcileCosts();
  return {
    ...state,
    real: {
      ...real,
      entries,
      issue: pendingAssets.size ? pendingOrderIssue : issue,
      rejected: [...rejected.values()].slice(-500),
      ...queueState(),
    },
  };
}

function decisionRules(settings) {
  const { stake, minOdd, maxOdd, maxOpen, maxExposure, maxOddDrop } = settings;
  const rule = { stake, minOdd, maxOdd, maxOpen, maxExposure, maxOddDrop };
  return Object.values(rule).every((value) => Number.isFinite(value) && value >= 0)
    ? rule
    : undefined;
}

function signalMetadata(trade) {
  return {
    ...(trade.observedAt != null && { observedAt: trade.observedAt }),
    ...(trade.signalSource && { signalSource: trade.signalSource }),
  };
}

function signalDecision(trade, traders, stake, reason, at, ruleAtDecision) {
  return {
    ...signalMetadata(trade),
    id: trade.id,
    wallet: trade.wallet,
    token: trade.tokenId,
    market: trade.market,
    side: trade.outcome,
    trader: traders.get(trade.wallet.toLowerCase())?.userName || trade.wallet,
    at: trade.timestamp * 1000,
    stake,
    odd: 1 / trade.price,
    reason,
    decisionAt: at,
    executionAttempts: 0,
    ruleAtDecision,
  };
}

// A wallet-level pause is observational. These IDs must never enter the terminal rejection set.
export function observeBlockedSignals(real, trades, traders, settings, reason, now) {
  const seen = new Set(
    [...real.entries, ...(real.rejected ?? []), ...(real.blockedSignals ?? [])].map(
      (row) => row.id,
    ),
  );
  const added = [];
  for (const t of trades) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    added.push(signalDecision(t, traders, settings.stake, reason, now, decisionRules(settings)));
  }
  return added.length
    ? [...(real.blockedSignals ?? []), ...added].slice(-500)
    : real.blockedSignals;
}

async function executeSelection(executor, intent) {
  try {
    return await executor.execute(intent);
  } catch {
    console.warn('POLYMARKET_ORDEM_SEM_CONFIRMACAO');
    return { status: 'pending-reconciliation' };
  }
}

function confirmedBuy(entry, result) {
  return {
    ...entry,
    shares: result.shares,
    orderId: result.orderId,
    odd: result.shares / result.collateral,
    executedAt: result.executedAt,
    confirmedAt: Date.now(),
    ...(result.settlement?.length && {
      entryTransactions: [...new Set(result.settlement.map((hash) => hash.toLowerCase()))],
    }),
    stake: result.collateral,
    entryFees: undefined,
  };
}

function recordSaleCheck(entry, intent, result) {
  if (!entry || !intent.id) return;
  const previous = entry.saleChecks ?? [];
  const existing = previous.find((row) => row.intentId === intent.id);
  const sentAt = intent.attemptedAt ?? existing?.sentAt;
  const checkedAt = result.checkedAt ?? Date.now();
  const status =
    result.status === 'confirmed'
      ? 'confirmed'
      : result.status === 'rejected'
        ? 'rejected'
        : result.orderNotFound
          ? 'missing'
          : 'pending';
  if (
    existing?.status === status &&
    (status === 'rejected' || status === 'confirmed' || checkedAt - existing.checkedAt < 60_000)
  )
    return;
  const next = {
    intentId: intent.id,
    orderId: result.orderId ?? existing?.orderId,
    sentAt,
    checkedAt,
    status,
  };
  entry.saleChecks = [...previous.filter((row) => row.intentId !== intent.id), next];
}

function applySale(entry, result, reason) {
  if (entry.sales?.some((sale) => sale.orderId === result.orderId)) return;
  entry.sales = [
    ...(entry.sales ?? []),
    {
      orderId: result.orderId,
      at: result.executedAt ?? Date.now(),
      shares: result.shares,
      received: result.collateral,
      target: reason === 'auto-sell-999',
      ...(result.settlement?.length && {
        transactions: [...new Set(result.settlement.map((hash) => hash.toLowerCase()))],
      }),
    },
  ];
  const filled = (entry.exit?.filled ?? 0) + result.shares;
  const proceeds = (entry.exit?.proceeds ?? 0) + result.collateral;
  entry.exit = { filled, proceeds, fingerprint: result.orderId };
  if (reason === 'auto-sell-999') {
    entry.closeReason = reason;
    entry.targetSale = {
      at: result.executedAt ?? Date.now(),
      orderId: result.orderId,
      shares: result.shares,
      received: result.collateral,
    };
  }
  if (entry.shares - filled > 1e-6) return;
  entry.pnl = proceeds - entry.stake - (entry.entryFees ?? 0);
  entry.settledAt = Date.now();
  entry.received = proceeds;
  entry.closeOrderId = result.orderId;
}
