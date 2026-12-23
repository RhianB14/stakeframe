import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Run the deployed entry point with an isolated engine, wallet and HTTP transport.
// Nothing from the real trading runtime or the local credentials is loaded.
function cycle(
  failingBatch = 0,
  includeRejected = false,
  includeQueued = false,
  runtime: 'current' | 'legacy' | 'paper' = 'current',
) {
  const dir = mkdtempSync(join(tmpdir(), 'stakeframe-books-'));
  try {
    copyFileSync('scripts/deployment/polymarket-paper-executor.mjs', join(dir, 'executor.mjs'));
    const put = (file: string, body: string) => writeFileSync(join(dir, file), body);
    put('executor-token', 'a'.repeat(64));
    put('package.json', '{"type":"module"}');
    put(
      'polymarket-paper-engine.js',
      `
      export const defaults = {}, applyPaperSettlements = null;
      export function applyPaperEntries(state, trades) {
        console.log('RESULT', JSON.stringify({paperTrades: trades.length, ...globalThis.calls}));
        return state;
      }
      export const eligiblePaperTrades = (_, feed, traders) => feed.filter(t => traders.has(t.wallet));
    `,
    );
    put(
      'polymarket-executor-runtime.mjs',
      `
      export const createTradingExecutor = () => ({
        wallet: '0x' + '1'.repeat(40),
        check: async () => ({balance: 50, allowance: 50, closedOnly: false}),
        balances: async () => ({available: 50}),
      });
      ${runtime === 'legacy' ? '' : 'export function copySportBlock() { return null; }'}
      export function copyPositions({state, trades, books, resolutions}) {
        const quoted = trades.filter(t => books.has(t.tokenId));
        console.log('RESULT', JSON.stringify({
          trades: trades.length, quoted: quoted.length, books: books.size,
          signalIds: trades.filter(t => !t.id.startsWith('feed-')).map(t => t.id),
          first: books.has(state.real.entries[0].token), last: books.has(state.real.entries.at(-1).token),
          resolutions: resolutions.size, ...globalThis.calls,
        }));
        return state;
      }
    `,
    );
    put(
      'transport.mjs',
      `
      const tokens = Array.from({length: 212}, (_, i) => String(10n ** 77n + BigInt(i)));
      const wallet = '0x' + '1'.repeat(40);
      const entries = tokens.map(token => ({ token, wallet }));
      const rejected = ${includeRejected} ? [{id: 'old', token: '42', wallet}] : [];
      const signals = ${includeRejected} ? [
        {id: 'old', tokenId: '42', wallet, timestamp: 1},
        {id: 'stale', tokenId: '42', wallet, timestamp: 2},
        {id: 'fresh', tokenId: '42', wallet, timestamp: Date.now()/1000 + 1},
        {id: 'other', tokenId: '42', wallet: '0x' + '2'.repeat(40), timestamp: 2},
      ] : [];
      const liquidityQueue = ${includeQueued} ? [
        {account: wallet, expiresAt: Date.now() + 600_000, trade: {id: 'queued-now', tokenId: '129', wallet}},
        {account: wallet, expiresAt: Date.now() - 1000, trade: {id: 'expired', tokenId: '130', wallet}},
      ] : [];
      const calls = globalThis.calls = { groups: [], sizes: [], settlementGroups: [] };
      globalThis.fetch = async (url, init) => {
        const path = new URL(url).pathname.split('/').at(-1);
        const body = init.body && JSON.parse(init.body);
        const ok = value => ({ok: true, json: async () => value});
        if (path === 'paper-state') return ok(init.method === 'PUT' ? {saved:true} : {
          executor: true, state: {settings: {stake: 5}, startedAt: ${runtime === 'paper' ? 1 : 'null'}, entries: [], real: {requestedAt: 1, entries, rejected, liquidityQueue}}
        });
        if (path === 'favorites') {
          calls.sportHeader = init.headers['x-stakeframe-copy-sports'] ?? null;
          return ok({favorites: [
            {proxyWallet: wallet, copySports: ['hockey'], tipsPaused: ${runtime === 'paper'} && calls.sportHeader !== '1'},
            {proxyWallet: '0x' + '2'.repeat(40), copySports: null},
          ]});
        }
        if (path === 'feed') calls.fastFeed=init.headers['x-stakeframe-feed']??null;
        if (path === 'feed') return ok({trades: [...tokens.map(tokenId => ({id: 'feed-' + tokenId, tokenId, wallet})), ...signals]});
        if (path === 'positions') return ok({positions: []});
        if (path === 'paper-books' || path === 'paper-resolutions') {
          calls.sizes.push(Buffer.byteLength(init.body));
          if (init.body.length > 16384) return {ok:false, status:413};
          if (path === 'paper-resolutions') {
            calls.settlementGroups.push(body.tokens.length);
            return ok(body.tokens.map(token => ({token})));
          }
          calls.groups.push(body.tokens.length);
          if (calls.groups.length === ${failingBatch}) return {ok:false, status:503};
          return ok(body.tokens.map(asset_id => ({asset_id})));
        }
        throw Error('Unexpected HTTP path');
      };
    `,
    );
    const output = execFileSync(
      process.execPath,
      ['--import', './transport.mjs', 'executor.mjs', '--once'],
      {
        cwd: dir,
        env: {
          ...process.env,
          CREDENTIALS_DIRECTORY: dir,
          POLYMARKET_ORDER_JOURNAL: runtime === 'paper' ? '' : dir,
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10000,
      },
    );
    return JSON.parse(output.split('RESULT ')[1]!.split('\n')[0]!);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('deduplicates 212 overlapping buy and exit tokens within the 16 KiB API limit', () => {
  const result = cycle();
  expect(result).toMatchObject({
    sportHeader: '1',
    fastFeed: 'execution',
    groups: [100, 100, 12],
    settlementGroups: [100, 100, 12],
    trades: 212,
    quoted: 212,
    books: 212,
    resolutions: 212,
  });
  expect(Math.max(...result.sizes)).toBeLessThan(16_384);
});

it('keeps exits and unrestricted signals available with a legacy runtime during an update', () => {
  expect(cycle(0, true, false, 'legacy')).toMatchObject({
    sportHeader: null,
    signalIds: ['other'],
    trades: 1,
    first: true,
    last: true,
    resolutions: 212,
  });
});

it('keeps sport-restricted favorites in paper-only simulations without the trading runtime', () => {
  expect(cycle(0, false, false, 'paper')).toMatchObject({
    sportHeader: '1',
    fastFeed: null,
    paperTrades: 212,
  });
});

it('allows fresh follow-ups without replaying rejected trades or stale follow-ups on restart', () => {
  expect(cycle(0, true).signalIds).toEqual(['fresh', 'other']);
});

it('quotes queued signals outside the rolling feed and excludes expired signals', () => {
  expect(cycle(0, false, true)).toMatchObject({
    signalIds: ['queued-now'],
    trades: 213,
    quoted: 213,
    resolutions: 213,
  });
});

it('preserves both healthy batches and defers only signals from the failed batch', () => {
  expect(cycle(2)).toMatchObject({
    groups: [100, 100, 12],
    trades: 112,
    quoted: 112,
    books: 112,
    first: true,
    last: true,
    resolutions: 212,
  });
});
