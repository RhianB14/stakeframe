import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  applyPaperEntries,
  applyPaperSettlements,
  defaults,
  eligiblePaperTrades,
} from './polymarket-paper-engine.js';

const base = 'https://stakeframe.com.br/api/v1/polymarket';
const tokenPattern = /^(?:\d{1,78}|0x[0-9a-f]{1,64})$/i;
const walletPattern = /^0x[0-9a-f]{40}$/i;
const controller = new AbortController();
const executorStartedAt = Date.now();
const interval = 8000;
let activeCopy;
const cooldown = new Map();
const balanceRefreshInterval = 16_000;
const credential = process.env.CREDENTIALS_DIRECTORY;
const trading = process.env.POLYMARKET_ORDER_JOURNAL
  ? await import('./polymarket-executor-runtime.mjs')
  : null;
// A paper-only installation never places real orders. It can safely read
// the original favorites without the API's pause for legacy trading clients.
const supportsCopySports = !trading || typeof trading.copySportBlock === 'function';
let tradingExecutor;
let checkedAt = 0;
let bankrollCheckedAt = 0;
const once = process.argv.includes('--once');

// Books and resolutions share the API's 16 KiB body limit. Even with 78-digit
// token IDs, a 100-token request uses at most 8,112 bytes including JSON.
function batches(values, size = 100) {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, i) =>
    values.slice(i * size, (i + 1) * size),
  );
}

async function request(path, token, body, method = 'POST', execution = false) {
  // A throttled profile or book must not suspend account checks or unrelated exits.
  const family = path.startsWith('/traders/') ? '/traders/' : path;
  const key = (body ? method : 'GET') + family;
  if (Date.now() < (cooldown.get(key) ?? 0)) throw new Error('StakeFrame HTTP 429');
  const response = await fetch(base + path, {
    redirect: 'error',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    headers: {
      ...(token && { authorization: 'Bearer ' + token }),
      ...(path === '/favorites/feed' && trading && execution
        ? { 'x-stakeframe-feed': 'execution' }
        : {}),
      ...(path === '/favorites' && supportsCopySports ? { 'x-stakeframe-copy-sports': '1' } : {}),
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { method, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const header = response.headers?.get?.('retry-after')?.trim();
    const now = Date.now();
    const until =
      header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '');
    if (response.status === 429 || response.status === 503) {
      cooldown.set(
        key,
        Math.max(cooldown.get(key) ?? 0, now + interval, Number.isFinite(until) ? until : 0),
      );
    }
    throw new Error('StakeFrame HTTP ' + response.status);
  }
  return response.json();
}

async function getBooks(tokens, token) {
  const groups = batches([...new Set(tokens)]);
  const books = new Map();
  const failed = new Set();
  await Promise.all(
    groups.map(async (group, index) => {
      try {
        const rows = await request('/paper-books', token, { tokens: group });
        if (!Array.isArray(rows) || rows.some((row) => !group.includes(row?.asset_id)))
          throw new Error('Invalid books response');
        for (const row of rows) books.set(row.asset_id, row);
      } catch (error) {
        for (const id of group) failed.add(id);
        const status = /^StakeFrame HTTP (\d{3})$/.exec(error?.message)?.[1] ?? 'indisponivel';
        console.warn('FALHA_LOTE_LIVROS', index + 1, group.length, status);
      }
    }),
  );
  if (groups.length > 1 || failed.size)
    console.info('CONSULTA_LIVROS', groups.length, books.size, failed.size);
  return { books, failed };
}

async function getProfile(wallet, token) {
  const path = '/traders/' + wallet + '/positions?';
  const read = (status, cursor) =>
    request(path + new URLSearchParams({ status, ...(cursor && { cursor }) }), token);
  const [first, closed] = await Promise.all([read('OPEN'), read('CLOSED')]);
  const open = [...first.positions];
  const resolved = [...(first.resolvedPositions ?? [])];
  let cursor = first.nextCursor;
  for (let i = 1; cursor && i < 10; i++) {
    const next = await read('OPEN', cursor);
    open.push(...next.positions);
    resolved.push(...(next.resolvedPositions ?? []));
    cursor = next.nextCursor;
  }
  return { open, resolved, closed: closed.positions, complete: !cursor };
}

const profileCache = new Map();
async function getProfiles(wallets, trades, now, token) {
  const profiles = new Map();
  for (const group of batches(wallets, 6)) {
    await Promise.all(
      group.map(async (wallet) => {
        const sellAt = trades.reduce(
          (last, trade) =>
            trade.wallet.toLowerCase() === wallet && trade.side === 'SELL'
              ? Math.max(last, trade.timestamp)
              : last,
          0,
        );
        const cached = profileCache.get(wallet);
        if (cached && cached.until > now && cached.sellAt === sellAt) {
          profiles.set(wallet, cached.profile);
          return;
        }
        try {
          const profile = await getProfile(wallet, token);
          profileCache.set(wallet, { profile, sellAt, until: now + 60000 });
          profiles.set(wallet, profile);
        } catch {
          profileCache.delete(wallet);
        }
      }),
    );
  }
  for (const key of profileCache.keys()) {
    if (!wallets.includes(key)) profileCache.delete(key);
  }
  return profiles;
}

const clutchDir = process.env.STAKEFRAME_CLUTCH_DIR;
const relay = clutchDir ? (await import('./clutch-relay.mjs')).clutchRelay(clutchDir) : null;
async function tick(token) {
  const snapshot = await request('/paper-state', token);
  if (!snapshot.state) return;
  if (!snapshot.executor) throw new Error('Executor não registrado');
  const current = { ...snapshot.state, settings: { ...defaults, ...snapshot.state.settings } };
  // An isolated public-data worker owns the large trial. Never initialize a trading
  // client or copy favorites a second time while this trial runs.
  if (current.settings.paperUniverse > 0 && current.startedAt !== null) {
    if (relay && current.real?.requestedAt == null)
      await relay(request, token).catch(() => console.warn('CLUTCH_RELAY_RETRY'));
    return;
  }
  let state = current;
  let trades = [];
  let bankrollSync;
  let balanceSync;
  const now = Date.now();
  if (trading) {
    const real = current.real ?? { requestedAt: null, entries: [] };
    if (now - checkedAt > 60_000) {
      checkedAt = now;
      try {
        tradingExecutor ??= await trading.createTradingExecutor(
          credential + '/trading-wallet',
          process.env.POLYMARKET_ORDER_JOURNAL,
        );
        const { balance, allowance, closedOnly } = await tradingExecutor.check();
        state = {
          ...state,
          real: {
            ...real,
            checkedAt,
            closedOnly,
            buyingPower: Math.min(balance, allowance),
            issue: real.issue === 'Carteira indisponível.' ? '' : real.issue,
          },
          ...(state.bankroll?.initial === undefined &&
          balance > 0 &&
          real.requestedAt === null &&
          !real.entries.length
            ? {
                bankroll: { movements: [], ...state.bankroll, initial: balance },
                settings: { ...state.settings, bankrollImportFrom: Date.now() + 1 },
              }
            : {}),
        };
      } catch {
        tradingExecutor = undefined;
        state = {
          ...state,
          real: {
            ...real,
            checkedAt: 0,
            buyingPower: 0,
            balances: { checkedAt: now, available: null, portfolio: null },
            issue: 'Carteira indisponível.',
          },
        };
      }
    }
    if (tradingExecutor && now - (state.real?.balances?.checkedAt ?? 0) >= balanceRefreshInterval) {
      balanceSync = tradingExecutor.balances(now).catch(() => ({
        checkedAt: now,
        available: null,
        portfolio: null,
      }));
    }
    if (
      tradingExecutor &&
      state.bankroll?.initial !== undefined &&
      now - bankrollCheckedAt >= 60_000
    ) {
      bankrollCheckedAt = now;
      bankrollSync = tradingExecutor.syncBankroll(state.bankroll, {
        now: Date.now(),
        from: state.settings.bankrollImportFrom,
      });
    }
    if (tradingExecutor && state.real) {
      const realState = { ...state.real };
      try {
        const allowBuy =
          current.startedAt === null &&
          state.real.requestedAt !== null &&
          !state.real.closedOnly &&
          (state.real.buyingPower ?? 0) >= state.settings.stake;
        const [favorites, feed] = await Promise.all([
          request('/favorites', token).catch(() => null),
          request('/favorites/feed', token, undefined, 'GET', true).catch(() => null),
        ]);
        const feedTrades = feed?.trades ?? [];
        const traders = new Map(
          (favorites?.favorites ?? [])
            // During a rolling update, old runtimes can still manage exits but
            // must never receive restricted favorites as buy candidates.
            .filter((row) => !row.tipsPaused && (row.copySports == null || supportsCopySports))
            .map((row) => [row.proxyWallet.toLowerCase(), row]),
        );
        const copyState = {
          ...state,
          startedAt: state.real.requestedAt,
          entries: state.real.entries,
          settings: { ...state.settings, reinforcementMin: 0, paperCapital: 0, paperUniverse: 0 },
          reinforcementSeen: [],
        };
        const monitoring = current.startedAt === null && realState.requestedAt !== null;
        const queue = realState.liquidityQueue ?? [];
        const queuedIds = new Set(queue.map(({ trade }) => trade.id));
        // The feed can roll over before the queue expires. Use the stored signal
        // when the current feed is available and no longer includes it.
        const signals = new Map(
          queue.flatMap(({ trade, account, expiresAt }) =>
            feed && account === tradingExecutor.wallet && expiresAt > now
              ? [[trade.id, trade]]
              : [],
          ),
        );
        for (const trade of feedTrades) signals.set(trade.id, trade);
        const watched = monitoring
          ? eligiblePaperTrades(copyState, [...signals.values()], traders)
          : [];
        // A previously rejected trade must not create a simulated position that
        // shadows a different, newer signal from the same trader on that token.
        const rejected = realState.rejected ?? [];
        const rejectedIds = new Set(rejected.map((row) => row.id));
        const rejectedSelections = new Set(
          rejected.map((row) => row.wallet.toLowerCase() + ':' + row.token),
        );
        const eligible = allowBuy
          ? watched.filter((trade) => {
              if (rejectedIds.has(trade.id)) return false;
              // Do not catch up on old follow-ups when the service restarts.
              const selection = trade.wallet.toLowerCase() + ':' + trade.tokenId;
              return (
                queuedIds.has(trade.id) ||
                !rejectedSelections.has(selection) ||
                trade.timestamp * 1000 >= executorStartedAt
              );
            })
          : [];
        const sportAllowed = (trade) =>
          !trading.copySportBlock?.(trade, traders.get(trade.wallet.toLowerCase()));
        if (monitoring && !allowBuy && watched.length) {
          const reason = realState.closedOnly
            ? 'Conta em modo somente encerramento.'
            : realState.issue === 'Carteira indisponível.' || realState.buyingPower == null
              ? 'Saldo não verificado pela VPS.'
              : 'Saldo autorizado abaixo da stake.';
          realState.blockedSignals = trading.observeBlockedSignals(
            realState,
            watched.filter(sportAllowed),
            traders,
            state.settings,
            reason,
            now,
          );
          state = { ...state, real: realState };
        }
        const quoteCandidates = eligible.filter(sportAllowed);
        const open = state.real.entries.filter((entry) => entry.pnl === undefined);
        const [{ books, failed }, profiles, resolutions] = await Promise.all([
          getBooks(
            [...quoteCandidates.map((row) => row.tokenId), ...open.map((row) => row.token)].filter(
              (id) => tokenPattern.test(id),
            ),
            token,
          ),
          getProfiles(
            [...new Set(open.map((row) => row.wallet.toLowerCase()))],
            feedTrades,
            now,
            token,
          ),
          Promise.allSettled(
            batches(
              [
                ...new Set([
                  ...open.map((row) => row.token),
                  ...quoteCandidates
                    .filter((row) => queuedIds.has(row.id))
                    .map((row) => row.tokenId),
                ]),
              ].filter((id) => tokenPattern.test(id)),
            ).map((tokens) => request('/paper-resolutions', token, { tokens })),
          ),
        ]);
        state = await trading.copyPositions({
          executor: tradingExecutor,
          state,
          // A failed HTTP request is not a permanent rejection of the signal.
          trades: eligible.filter((trade) => !sportAllowed(trade) || !failed.has(trade.tokenId)),
          traders,
          feedTrades,
          favoritesAvailable: Boolean(favorites),
          refreshFavorite: async (wallet) => {
            const current = await request('/favorites', token);
            return current.favorites.find((row) => row.proxyWallet.toLowerCase() === wallet);
          },
          books,
          profiles,
          resolutions: new Map(
            resolutions.flatMap((result) =>
              result.status === 'fulfilled' ? result.value.map((row) => [row.token, row]) : [],
            ),
          ),
          selectEntries: applyPaperEntries,
          allowBuy,
        });
        activeCopy = Boolean(
          allowBuy && favorites && feed && traders.size && (!failed.size || books.size),
        );
        if (current.startedAt === null && realState.requestedAt !== null) {
          const title = favorites && feed ? 'Monitoramento real' : 'Feed real indisponível';
          const at = Date.now();
          const log = state.log ?? [];
          const last = log.findLast(
            (event) =>
              event.title === 'Monitoramento real' || event.title === 'Feed real indisponível',
          );
          if (!last || last.at < realState.requestedAt || at - last.at >= 300_000) {
            const openCount = state.real.entries.filter((row) => row.pnl === undefined).length;
            const detail =
              favorites && feed
                ? `Executor VPS online · Feed consultado · ${traders.size} tipsters ativos · ${openCount} posições abertas · ${feedTrades.length} operações no feed · ${state.real.liquidityQueue?.length ?? 0} aguardando liquidez.`
                : 'Executor VPS online · Consulta ao feed ou aos favoritos falhou.';
            state = { ...state, log: [...log, { at, title, detail }].slice(-500) };
          }
        }
      } catch {
        state = {
          ...state,
          real: {
            ...realState,
            issue:
              'Falha no ciclo real. Tentativas registradas serão conciliadas no próximo ciclo.',
          },
        };
        console.warn('ERRO_NO_CICLO_REAL');
      }
    }
  }
  if (current.startedAt !== null) {
    const [favorites, feed] = await Promise.all([
      request('/favorites', token),
      request('/favorites/feed', token),
    ]);
    trades = feed.trades;
    const traders = new Map(
      favorites.favorites
        .filter((row) => !row.tipsPaused)
        .map((row) => [row.proxyWallet.toLowerCase(), row]),
    );
    const eligible = eligiblePaperTrades(state, trades, traders);
    if (eligible.length) {
      try {
        const { books, failed } = await getBooks(
          eligible.map((row) => row.tokenId).filter((id) => tokenPattern.test(id)),
          token,
        );
        state = applyPaperEntries(
          state,
          eligible.filter((trade) => !failed.has(trade.tokenId)),
          traders,
          books,
        );
      } catch {
        console.warn('LIVRO_INDISPONIVEL');
      }
    }
  }

  const open = state.entries.filter((entry) => !entry.reason && entry.pnl === undefined);
  if (open.length) {
    const tokens = [
      ...new Set(open.map((entry) => entry.token).filter((id) => tokenPattern.test(id))),
    ];
    const wallets = [
      ...new Set(
        open
          .map((entry) => entry.wallet.toLowerCase())
          .filter((wallet) => walletPattern.test(wallet)),
      ),
    ];
    const [reports, profiles] = await Promise.all([
      Promise.allSettled(
        batches(tokens).map((tokens) => request('/paper-resolutions', token, { tokens })),
      ),
      state.startedAt === null ? new Map() : getProfiles(wallets, trades, now, token),
    ]);
    const official = new Map(
      reports
        .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
        .map((row) => [row.token, row]),
    );
    const resolutions = new Map();
    const exits = new Set();
    for (const entry of open) {
      const resolved = official.get(entry.token);
      if (resolved) {
        const at = Date.parse(resolved.resolvedAt ?? '');
        resolutions.set(entry.id, { payout: resolved.payout, ...(at >= entry.at && { at }) });
        continue;
      }
      const profile = profiles.get(entry.wallet.toLowerCase());
      if (profile?.open.some((row) => row.tokenId === entry.token)) continue;
      const position = profile?.resolved.find((row) => row.tokenId === entry.token);
      if (position?.entryCost > 0 && position.entryPrice !== null && position.pnl !== null) {
        const payout = Math.max(
          0,
          Math.min(1, (1 + position.pnl / position.entryCost) * position.entryPrice),
        );
        if (Number.isFinite(payout)) resolutions.set(entry.id, { payout });
      } else if (
        entry.exitPending ||
        (profile?.complete &&
          profile.closed.some(
            (row) =>
              row.tokenId === entry.token &&
              row.activityAt !== null &&
              row.activityAt * 1000 >= (entry.lastEntryAt ?? entry.at),
          ))
      ) {
        exits.add(entry.id);
      }
    }
    const exitTokens = open
      .filter((entry) => exits.has(entry.id))
      .map((entry) => entry.token)
      .filter((id) => tokenPattern.test(id));
    let bids = new Map();
    if (exitTokens.length) bids = (await getBooks(exitTokens, token)).books;
    state = applyPaperSettlements(state, now, resolutions, exits, bids);
  }
  if (state.startedAt !== null) {
    const log = state.log ?? [];
    const last = log.findLast((item) => item.title === 'Monitoramento');
    if (!last || now - last.at >= 300000) {
      const openCount = state.entries.filter((row) => !row.reason && row.pnl === undefined).length;
      state = {
        ...state,
        log: [
          ...log,
          {
            at: now,
            title: 'Monitoramento',
            detail:
              'Executor VPS · ' +
              openCount +
              ' posições abertas · ' +
              trades.length +
              ' operações no feed.',
          },
        ].slice(-500),
      };
    }
  }
  if (state.real && balanceSync) {
    const balances = await balanceSync;
    const dailyEquity = trading.recordEquity?.(state, tradingExecutor.wallet, balances);
    state = { ...state, real: { ...state.real, balances, ...(dailyEquity && { dailyEquity }) } };
  }
  if (bankrollSync) {
    const bankroll = await bankrollSync;
    if (bankroll.sync.issue === 'unavailable')
      console.warn('MOVIMENTACOES_POLYMARKET_INDISPONIVEIS');
    state = { ...state, bankroll };
  }
  if (state === current || JSON.stringify(state) === JSON.stringify(current)) return;
  const saved = await request('/paper-state', token, { revision: snapshot.revision, state }, 'PUT');
  if (saved.saved) console.info('ESTADO_SIMULADO_SALVO', saved.revision);
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => controller.abort());
if (!credential) throw new Error('Credencial do executor ausente');
const token = (await readFile(credential + '/executor-token', 'utf8')).trim();
if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Credencial do executor inválida');
do {
  const started = Date.now();
  activeCopy = false;
  try {
    await tick(token);
    if (once) console.info('EXECUTOR_ONLINE');
  } catch (error) {
    activeCopy = false;
    if (once) throw error;
    if (!controller.signal.aborted) console.warn('ERRO_NO_CICLO_DO_EXECUTOR');
  }
  if (!once) {
    const now = Date.now();
    const wait =
      activeCopy && trading?.executionPollDelay
        ? trading.executionPollDelay(started, now)
        : interval;
    await delay(wait, undefined, { signal: controller.signal }).catch(() => undefined);
  }
} while (!once && !controller.signal.aborted);
