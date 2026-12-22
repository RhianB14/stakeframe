import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, requireDatabaseUrl, type Database } from '../../packages/db/src/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';
import { createPolymarketStore } from '../../packages/db/src/polymarket.js';
import { createPolymarketTradeStore } from '../../packages/db/src/polymarket-trades.js';
import { createPolymarketRankingStore } from '../../packages/db/src/polymarket-ranking.js';
import { createApp } from '../../apps/api/src/app.js';
import type { OwnerAuth } from '../../apps/api/src/auth.js';
import { createPolymarketIngestJob } from '../../apps/worker/src/polymarket-ingest.js';
import { backfillSucceeded, type LeaderboardWindow } from '../../packages/shared/src/index.js';

/**
 * STK-F2-14 §15 — a ingestao contra o BANCO DE VERDADE.
 *
 * O que este arquivo prova, e que nenhum teste unitário prova:
 *
 *  - `vol` e `pnl` voltam do Postgres IGUAIS ao literal da origem. A coluna
 *    e `numeric(38, 18)`, e a comparação é de TEXTO: se um `float` tivesse
 *    entrado no caminho, a string lida teria algarismos a menos.
 *  - O `INSERT` repetido NAO cria linha nova: a dedupe é do banco, pela
 *    chave única `source_key`, e o re-run do job inteiro deixa a contagem
 *    igual.
 *  - Uma SERIE TRUNCADA fica gravada como `truncated`, com cursor e
 *    quantidade, e nunca como `complete`.
 *  - O JOB com uma página falha devolve `succeeded: false`, e a série fecha
 *    como `partial` — o sucesso não pode ser comprado com muitas páginas
 *    aceitas.
 *  - A 0028 é REPLAY-SAFE de verdade: aplicada duas vezes, o estado é o
 *    mesmo de uma aplicação.
 *  - A retenção é DIFERENTE por camada e o bruto é 180 dias.
 */

const sourceUrl = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(sourceUrl, { statementTimeoutMs: 30_000 });

const SQL = readFileSync(
  new URL('../../packages/db/migrations/0028_polymarket_ingest.sql', import.meta.url),
  'utf8',
);
const statements = (): string[] =>
  SQL.split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

const WINDOW: LeaderboardWindow = { category: 'OVERALL', timePeriod: 'ALL', orderBy: 'PNL' };

/** Uma linha observada, com decimais que o float NAO reproduz. */
const entry = (over: Record<string, unknown> = {}) => ({
  rank: '2',
  proxyWallet: '0x224a89dbe0db0d6124b335edabd15b3f877da3d5',
  userName: 'wr0ngw4yb3tt0r',
  xUsername: '',
  verifiedBadge: false,
  profileImage: '',
  vol: '2666493.7190210004',
  pnl: '792578.3948993701',
  ...over,
});

/** O corpo JSON de uma pagina, montada a partir de TEXTO (sem float). */
const pageBody = (
  entries: Array<Record<string, unknown>>,
  cursor = entries.length === 50 ? 'next-page' : null,
) =>
  JSON.stringify({
    data: entries.map(
      ({ proxyWallet, vol, userName, xUsername, verifiedBadge, profileImage, ...item }) => ({
        ...item,
        user_id: proxyWallet,
        volume: vol,
        user_name: userName,
        x_username: xUsername,
        verified: verifiedBadge,
        profile_image: profileImage,
      }),
    ),
    pagination: { next_cursor: cursor, has_more: cursor !== null },
  });

const jsonResponse = (
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
) =>
  new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });

describe('STK-F2-14 §15 — ingestao Polymarket no banco', () => {
  let database: Database;

  beforeAll(async () => {
    const name = `stk_f214_${randomUUID().replaceAll('-', '')}`;
    if (!/^stk_f214_[a-f0-9]{32}$/.test(name)) throw new Error('INVALID_TEST_DATABASE');
    await admin.pool.query(`CREATE DATABASE "${name}"`);
    const url = new URL(sourceUrl);
    url.pathname = `/${name}`;
    database = createDatabase(url.toString(), { statementTimeoutMs: 30_000 });
    await migrateLocalDatabase(database);
  });

  afterAll(async () => {
    await database.close();
    await admin.close();
  });

  it('publica Esportes e E-sports separadamente e atualiza a série sem misturar observações', async () => {
    const ranking = createPolymarketRankingStore(database);
    let sportsRank = '1';
    const job = createPolymarketIngestJob(database, {
      fetchImpl: async (input) => {
        const category = new URL(String(input)).searchParams.get('category');
        return jsonResponse(
          pageBody([
            entry({
              userName: category === 'SPORTS' ? 'sports_trader' : 'esports_trader',
              rank: category === 'SPORTS' ? sportsRank : '1',
            }),
          ]),
        );
      },
    });
    const sports = { category: 'SPORTS', timePeriod: 'MONTH', orderBy: 'PNL' } as const;
    const esports = { ...sports, category: 'ESPORTS' } as const;
    await job.runOnce(sports);
    await job.runOnce(esports);
    sportsRank = '2';
    await job.runOnce(sports);
    const result = await ranking.ranking({ ...sports, limit: 100 }, { minSample: 1 });
    expect(result.series.available).toBe(true);
    expect(result.rows.map(({ userName, rank }) => ({ userName, rank }))).toEqual([
      { userName: 'sports_trader', rank: '2' },
    ]);
    const other = await ranking.ranking({ ...esports, limit: 100 }, { minSample: 1 });
    expect(other.rows.map(({ userName }) => userName)).toEqual(['esports_trader']);
  });

  it('entrega o ranking mensal para GET autenticado sem Origin e recusa origens externas', async () => {
    const window = { ...WINDOW, timePeriod: 'MONTH' } as const;
    const job = createPolymarketIngestJob(database, {
      fetchImpl: async () => jsonResponse(pageBody([entry()])),
    });
    await job.runOnce(window);
    const ownerAuth = {
      origin: 'https://stakeframe.test',
      getOwner: vi.fn(async (headers: Headers) =>
        headers.get('cookie') === 'session=fixture' ? { status: 'active' } : null,
      ),
    } as unknown as OwnerAuth;
    const app = createApp({
      checkDatabase: database.check,
      ownerAuth,
      polymarketRanking: createPolymarketRankingStore(database),
    });
    const url = '/api/v1/polymarket/ranking?timePeriod=MONTH';
    try {
      const result = await app.inject({
        url,
        headers: { cookie: 'session=fixture', 'sec-fetch-site': 'same-origin' },
      });
      expect(result.statusCode).toBe(200);
      expect(result.json().rows).toHaveLength(1);
      expect((await app.inject({ url })).statusCode).toBe(401);
      for (const headers of [
        { origin: 'https://external.test' },
        { 'sec-fetch-site': 'cross-site' },
      ]) {
        expect(
          (await app.inject({ url, headers: { ...headers, cookie: 'session=fixture' } }))
            .statusCode,
        ).toBe(403);
      }
    } finally {
      await app.close();
    }
  });
  it('persiste checkpoint e operações deduplicadas e compara exposição com compras anteriores', async () => {
    const trades = createPolymarketTradeStore(database);
    const wallet = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const timestamp = 1796200000;
    const operations = Array.from({ length: 11 }, (_, index) => ({
      id: 'sample-' + index,
      wallet,
      timestamp: timestamp + index,
      market: 'Mercado de teste',
      eventSlug: 'mercado',
      tokenId: '1',
      outcome: 'Sim',
      side: 'BUY' as const,
      price: 0.5,
      quantity: index === 10 ? 40 : 10,
    }));
    await trades.record(wallet, timestamp + 20, operations);
    await trades.record(wallet, timestamp + 19, operations);
    expect(await trades.cursor(wallet)).toBe(timestamp + 20);
    const result = await trades.recent([wallet]);
    expect(result.updatedAt).toBeTruthy();
    expect(result.trades).toHaveLength(11);
    expect(result.trades[0]?.exposure).toEqual({ multiple: 4, sample: 10 });
    expect(result.trades[1]?.exposure).toBeNull();
    expect((await trades.recent(['0x' + 'b'.repeat(40)])).trades).toEqual([]);
  });
  it('combina os 250 sinais recentes sem duplicar carteiras nem alterar a amostra de compras', async () => {
    const trades = createPolymarketTradeStore(database);
    const a = '0x' + '1'.repeat(40);
    const b = '0x' + '2'.repeat(40);
    const now = 1796200000;
    const cutoff = now - 30 * 86400;
    const buy = (wallet: string, id: string, timestamp: number, quantity = 10) => ({
      id,
      wallet,
      timestamp,
      market: 'Teste de histórico',
      eventSlug: 'teste',
      tokenId: '1',
      outcome: 'Sim',
      side: 'BUY' as const,
      price: 0.5,
      quantity,
    });
    await trades.record(a, now, [
      ...Array.from({ length: 260 }, (_, i) => buy(a, 'a-' + i, now - 261 + i, i < 160 ? 90 : 10)),
      { ...buy(a, 'sale', now - 1, 900), side: 'SELL' },
      buy(a, 'a-latest', now, 20),
    ]);
    await trades.record(b, now, [
      buy(b, 'expired', cutoff - 1, 900),
      ...Array.from({ length: 10 }, (_, i) => buy(b, 'b-' + i, cutoff + i)),
      buy(b, 'b-latest', now, 30),
    ]);
    const { trades: feed } = await trades.recent([a, b, a]);
    expect(feed).toHaveLength(250);
    expect(new Set(feed.map((row) => row.id)).size).toBe(250);
    expect(feed.slice(0, 3).map(({ id, exposure }) => ({ id, exposure }))).toEqual([
      { id: 'b-latest', exposure: { multiple: 3, sample: 10 } },
      { id: 'a-latest', exposure: { multiple: 2, sample: 100 } },
      { id: 'sale', exposure: null },
    ]);
    expect(feed.at(-1)?.id).toBe('a-13');
  });
  it('reserva uma entrega por operação sem cota diária para tips', async () => {
    const trades = createPolymarketTradeStore(database);
    const organizationId = randomUUID();
    const userId = 'trade-alert-fixture';
    await database.pool.query('insert into auth."user"(id,name,email) values ($1,$2,$3)', [
      userId,
      'Fixture',
      'trade-alerts@stk.test',
    ]);
    await database.pool.query('insert into core.organization (id,name) values ($1,$2)', [
      organizationId,
      'Trade alerts',
    ]);
    await database.pool.query(
      "insert into core.membership (organization_id,user_id,role) values ($1,$2,'owner')",
      [organizationId, userId],
    );
    await trades.setAlertMode(organizationId, userId, 'all');
    const wallet = '0x' + randomUUID().replaceAll('-', '').padEnd(40, '0');
    const now = Math.floor(Date.now() / 1000);
    const trade = {
      id: 'once',
      wallet,
      tokenId: 'selection',
      timestamp: now,
      side: 'BUY' as const,
      market: 'Fixture',
      outcome: 'Yes',
      eventSlug: '',
      quantity: 5,
      price: 0.5,
    };
    const partialFill = { ...trade, id: 'partial-fill', timestamp: now + 3, quantity: 1 };
    const laterPurchase = { ...trade, id: 'later-purchase', timestamp: now + 124, quantity: 1 };
    const reinforcement = {
      ...trade,
      id: 'reinforcement',
      timestamp: now + 130,
      quantity: 2,
      price: 0.75,
    };
    const otherTrades = Array.from({ length: 11 }, (_, index) => ({
      ...trade,
      id: `another-${index}`,
      tokenId: `selection-${index}`,
    }));
    await trades.record(wallet, now + 130, [
      trade,
      partialFill,
      laterPurchase,
      reinforcement,
      ...otherTrades,
    ]);
    const args = {
      organizationId,
      userId,
      trade,
      mode: 'all' as const,
      since: new Date(now * 1000),
    };
    expect(await trades.claimDelivery({ ...args, allowInitial: false })).toBeNull();
    const claimed = await Promise.all([trades.claimDelivery(args), trades.claimDelivery(args)]);
    expect(claimed.filter(Boolean)).toEqual([
      { total: 2.5, average_price: 0.5, reinforcement: false },
    ]);
    await trades.completeDelivery(organizationId, userId, trade.id, true);
    expect(await trades.claimDelivery({ ...args, trade: partialFill })).toBeNull();
    expect(await trades.claimDelivery({ ...args, trade: laterPurchase })).toBeNull();
    const reinforced = await Promise.all(
      [reinforcement, reinforcement].map((fill) =>
        trades.claimDelivery({ ...args, trade: fill, allowInitial: false }),
      ),
    );
    expect(reinforced.filter(Boolean)).toEqual([
      { total: 5, average_price: expect.closeTo(5 / 9), reinforcement: true },
    ]);
    const otherClaims = await Promise.all(
      otherTrades.map((other) => trades.claimDelivery({ ...args, trade: other })),
    );
    expect(otherClaims.every(Boolean)).toBe(true);
    expect(await trades.claimDelivery(args)).toBeNull();
    await trades.setAlertMode(organizationId, userId, 'off');
    expect(await trades.claimDelivery({ ...args, trade: { ...trade, id: 'paused' } })).toBeNull();
  });
  beforeEach(async () => {
    await database.pool.query(
      'truncate integration.polymarket_page, integration.polymarket_aggregate, integration.polymarket_trader, integration.polymarket_series restart identity cascade',
    );
  });

  const count = async (table: string) =>
    Number(
      (
        await database.pool.query<{ n: string }>(
          `select count(*)::text as n from integration.${table}`,
        )
      ).rows[0]!.n,
    );

  describe('exatidao do valor persistido', () => {
    it('vol e pnl voltam do banco IGUAIS ao literal da origem', async () => {
      const store = createPolymarketStore(database);
      const seriesId = await store.upsertSeries({
        window: WINDOW,
        windowFrom: new Date('2026-01-01T00:00:00Z'),
        windowTo: new Date('2026-03-01T00:00:00Z'),
        backfillFrom: '2025-09-02',
      });
      await store.recordPage({
        seriesId,
        page: {
          offset: 0,
          received: 1,
          accepted: 1,
          complete: true,
          errorCode: null,
          retryAfterSeconds: null,
        },
        entries: [entry()],
        window: WINDOW,
      });

      const row = (
        await database.pool.query<{ vol: string; pnl: string; rank: string; wallet: string }>(
          'select vol::text as vol, pnl::text as pnl, rank, proxy_wallet as wallet from integration.polymarket_trader',
        )
      ).rows[0]!;
      // A EXATIDAO e numerica: `numeric(38,18)` guarda o valor sem perda e o
      // devolve na escala FIXA da coluna (18 casas), o que e o comportamento
      // proprio do tipo — verificado no psql 18. O que o assert prova e que
      // o digito que o float apagaria continua la.
      const exact = (
        await database.pool.query<{ same: boolean }>(
          'select vol = $1::numeric and pnl = $2::numeric as same from integration.polymarket_trader',
          ['2666493.7190210004', '792578.3948993701'],
        )
      ).rows[0]!;
      expect(exact.same).toBe(true);
      // E o texto devolvido tem a escala da coluna, com todos os digitos:
      expect(row.vol).toBe('2666493.719021000400000000');
      expect(row.pnl).toBe('792578.394899370100000000');
      // O que um float teria gravado: 6 casas, e o resto ZERADO. Esta e a
      // assercao que separa "exato" de "arredondado".
      expect(row.vol).not.toBe('2666493.719021000000000000');
      // A carteira e canonica, em minusculas.
      expect(row.wallet).toBe('0x224a89dbe0db0d6124b335edabd15b3f877da3d5');
      // `rank` e texto no banco: um rank nao e medida.
      expect(row.rank).toBe('2');
    });

    it('a coluna e numeric, nunca float8: o tipo e a garantia', async () => {
      const columns = (
        await database.pool.query<{ data_type: string }>(
          `select data_type from information_schema.columns
            where table_schema='integration' and table_name='polymarket_trader'
              and column_name in ('vol','pnl')`,
        )
      ).rows;
      expect(columns).toHaveLength(2);
      // `double precision` aqui seria um erro silencioso de precisao.
      for (const column of columns) {
        expect(column.data_type).toBe('numeric');
        expect(column.data_type).not.toBe('double precision');
      }
    });

    it('a soma do banco e exata: agregacao sobre numeric nao passa por float', async () => {
      const store = createPolymarketStore(database);
      const seriesId = await store.upsertSeries({
        window: WINDOW,
        windowFrom: new Date('2026-01-01T00:00:00Z'),
        windowTo: new Date('2026-03-01T00:00:00Z'),
        backfillFrom: '2025-09-02',
      });
      await store.recordPage({
        seriesId,
        page: {
          offset: 0,
          received: 3,
          accepted: 3,
          complete: true,
          errorCode: null,
          retryAfterSeconds: null,
        },
        entries: [
          entry({ rank: '1', proxyWallet: `0x${'a'.repeat(40)}`, vol: '0.1', pnl: '0.1' }),
          entry({ rank: '2', proxyWallet: `0x${'b'.repeat(40)}`, vol: '0.2', pnl: '0.2' }),
          entry({ rank: '3', proxyWallet: `0x${'c'.repeat(40)}`, vol: '0.3', pnl: '0.3' }),
        ],
        window: WINDOW,
      });
      const totals = await store.totalsOf(WINDOW);
      // 0.1 + 0.2 + 0.3 = 0.6 exato. Em double, o resultado seria
      // 0.6000000000000001 — que e exatamente o que este assert prova que
      // NAO acontece.
      expect(totals.vol).toBe('0.600000000000000000');
      expect(totals.pnl).toBe('0.600000000000000000');
      expect(totals.rows).toBe('3');
    });
  });

  describe('dedup deterministica', () => {
    it('a mesma pagina gravada duas vezes deixa UMA linha', async () => {
      const store = createPolymarketStore(database);
      const seriesId = await store.upsertSeries({
        window: WINDOW,
        windowFrom: new Date('2026-01-01T00:00:00Z'),
        windowTo: new Date('2026-03-01T00:00:00Z'),
        backfillFrom: '2025-09-02',
      });
      const page = {
        offset: 0,
        received: 1,
        accepted: 1,
        complete: true,
        errorCode: null,
        retryAfterSeconds: null,
      };
      const first = await store.recordPage({ seriesId, page, entries: [entry()], window: WINDOW });
      const second = await store.recordPage({ seriesId, page, entries: [entry()], window: WINDOW });
      // A dedupe e do banco: a segunda gravacao e um no-op declarado, e o
      // chamador SABE que foi no-op (inserted 0), e nao um sucesso calado.
      expect(first).toBe(1);
      expect(second).toBe(0);
      expect(await count('polymarket_trader')).toBe(1);
    });

    it('a chave de origem e NOT NULL e o banco recusa linha sem chave', async () => {
      const column = (
        await database.pool.query<{ is_nullable: string }>(
          `select is_nullable from information_schema.columns
            where table_schema='integration' and table_name='polymarket_trader' and column_name='source_key'`,
        )
      ).rows[0]!;
      expect(column.is_nullable).toBe('NO');
      // E o banco RECUSA de fato, em vez de confiar na disciplina do
      // chamador.
      await expect(
        database.pool.query(
          `insert into integration.polymarket_trader
             (proxy_wallet, source_key, vol, pnl, rank, time_period, order_by)
           values ('0x' || repeat('a', 40), '   ', 1, 1, '1', 'ALL', 'PNL')`,
        ),
      ).rejects.toThrow();
    });

    it('a mesma carteira em janelas diferentes sao observacoes diferentes', async () => {
      const store = createPolymarketStore(database);
      const pnlWindow: LeaderboardWindow = { ...WINDOW, orderBy: 'PNL' };
      const volWindow: LeaderboardWindow = { ...WINDOW, orderBy: 'VOL' };
      const seriesId = await store.upsertSeries({
        window: pnlWindow,
        windowFrom: new Date('2026-01-01T00:00:00Z'),
        windowTo: new Date('2026-03-01T00:00:00Z'),
        backfillFrom: '2025-09-02',
      });
      const page = {
        offset: 0,
        received: 1,
        accepted: 1,
        complete: true,
        errorCode: null,
        retryAfterSeconds: null,
      };
      await store.recordPage({ seriesId, page, entries: [entry()], window: pnlWindow });
      // A MESMA linha da origem, lida na outra ordenacao, e outra
      // observacao: a chave inclui a janela.
      expect(
        await store.recordPage({ seriesId, page, entries: [entry()], window: volWindow }),
      ).toBe(1);
      expect(await count('polymarket_trader')).toBe(2);
    });
  });

  describe('cobertura completa, truncada e desconhecida', () => {
    it('pagina curta fecha a serie como COMPLETE com cursor e quantidade', async () => {
      const job = createPolymarketIngestJob(database, {
        fetchImpl: vi.fn(async () => jsonResponse(pageBody([entry()]))) as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      expect(result.status).toBe('complete');
      expect(result.succeeded).toBe(true);
      expect(backfillSucceeded(result)).toBe(true);

      const series = (
        await database.pool.query<{
          status: string;
          cursor: string | null;
          quantity: string;
          backfill_from: string;
          failed_pages: string;
        }>(
          'select status, cursor::text as cursor, quantity::text as quantity, backfill_from::text as backfill_from, failed_pages::text as failed_pages from integration.polymarket_series',
        )
      ).rows[0]!;
      expect(series.status).toBe('complete');
      // Cursor 0 é a PRIMEIRA página e é um cursor válido — o CHECK é de
      // faixa, não de nulidade.
      expect(series.cursor).toBe('0');
      expect(series.quantity).toBe('1');
      expect(series.failed_pages).toBe('0');
      // A ancora de 180 dias fica GRAVADA, e nao deduzida.
      expect(series.backfill_from).toBe('2025-09-02');
    });

    it('pagina cheia ate o teto fecha como TRUNCATED, nunca como complete', async () => {
      const job = createPolymarketIngestJob(database, {
        fetchImpl: vi.fn(async (url: URL) => {
          const offset = Number(new URL(url).searchParams.get('cursor'));
          const full = Array.from({ length: 50 }, (_, index) =>
            entry({
              rank: String(offset + index + 1),
              proxyWallet: `0x${String(offset + index).padStart(40, '0')}`,
            }),
          );
          return jsonResponse(pageBody(full, String(offset + 50)));
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      // A origem entrega pagina cheia em offset arbitrario (verificado:
      // offset=5000 responde 200), entao o fim NUNCA e observado e a serie
      // e truncada. Este e o estado honesto, e nao um bug.
      expect(result.status).toBe('truncated');
      // Truncado NAO e sucesso: nao houve fim observado.
      expect(result.succeeded).toBe(false);
      expect(backfillSucceeded(result)).toBe(false);

      const series = (
        await database.pool.query<{ status: string }>(
          'select status from integration.polymarket_series',
        )
      ).rows[0]!;
      expect(series.status).toBe('truncated');
      // E o valor errado e recusado na escrita pelo CHECK do banco.
      await expect(
        database.pool.query("update integration.polymarket_series set status='completa'"),
      ).rejects.toThrow();
    });

    it('preserva carteiras novas após sobreposição e não certifica a janela como completa', async () => {
      const full = Array.from({ length: 50 }, (_, index) =>
        entry({ rank: String(index + 1), proxyWallet: `0x${String(index).padStart(40, '0')}` }),
      );
      const fetchPage = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(pageBody(full)))
        .mockResolvedValueOnce(
          jsonResponse(
            pageBody(
              [{ ...full[0], rank: '51' }, entry({ rank: '52' }), entry({ rank: '53' })],
              'final-page',
            ),
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse(pageBody([entry({ rank: '54', proxyWallet: '0x' + 'a'.repeat(40) })])),
        );
      const result = await createPolymarketIngestJob(database, { fetchImpl: fetchPage }).runOnce(
        WINDOW,
      );
      expect(fetchPage).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({
        status: 'partial',
        succeeded: false,
        accepted: 52,
        rejected: 2,
        failedPages: 0,
        errors: ['POLYMARKET_PAGE_OVERLAP'],
      });
      expect(result.pages[1]).toMatchObject({ received: 3, accepted: 1 });
      const { rows } = await database.pool.query(
        'select cardinality(ranking_source_keys) as size from integration.polymarket_series',
      );
      expect(rows[0]?.size).toBe(52);
    });

    it('impede o avanço quando o cursor se repete mesmo com dados novos', async () => {
      const fetchPage = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(pageBody([entry()], 'loop')))
        .mockResolvedValueOnce(
          jsonResponse(pageBody([entry({ proxyWallet: '0x' + 'a'.repeat(40) })], 'loop')),
        );
      const result = await createPolymarketIngestJob(database, { fetchImpl: fetchPage }).runOnce(
        WINDOW,
      );
      expect(result).toMatchObject({
        status: 'partial',
        accepted: 1,
        failedPages: 1,
        errors: ['POLYMARKET_CURSOR_LOOP'],
      });
    });

    it('recusa uma página final curta que repete uma carteira da página anterior', async () => {
      const full = Array.from({ length: 50 }, (_, index) =>
        entry({ rank: String(index + 1), proxyWallet: `0x${String(index).padStart(40, '0')}` }),
      );
      const fetchPage = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(pageBody(full)))
        .mockResolvedValueOnce(jsonResponse(pageBody([{ ...full[0], rank: '51' }])));
      const job = createPolymarketIngestJob(database, { fetchImpl: fetchPage });
      const result = await job.runOnce(WINDOW);
      expect(result.status).toBe('partial');
      expect(result.succeeded).toBe(false);
      expect(result.accepted).toBe(50);
      expect(result.errors).toContain('POLYMARKET_PAGE_OVERLAP');
      expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it('a serie recem-criada comecam como UNKNOWN, antes do primeiro desfecho', async () => {
      const store = createPolymarketStore(database);
      await store.upsertSeries({
        window: WINDOW,
        windowFrom: new Date('2026-01-01T00:00:00Z'),
        windowTo: new Date('2026-03-01T00:00:00Z'),
        backfillFrom: '2025-09-02',
      });
      const series = (
        await database.pool.query<{ status: string }>(
          'select status from integration.polymarket_series',
        )
      ).rows[0]!;
      // 'unknown' é o estado honesto de "ainda não se sabe": nunca
      // 'complete' por omissão.
      expect(series.status).toBe('unknown');
    });
  });

  describe('job parcial NAO e sucesso', () => {
    it('uma pagina que falha impede o sucesso e fecha a serie como partial', async () => {
      // A primeira pagina volta CHEIA (50 linhas), entao nao ha fim observado e
      // o job segue para a segunda, que falha com 429. A falha precisa vir
      // DEPOIS de uma pagina completa: com uma pagina curta no primeiro passo,
      // o job pararia por "fim observado" e nunca chegaria a testar a falha.
      const full = Array.from({ length: 50 }, (_, index) =>
        entry({ rank: String(index + 1), proxyWallet: `0x${String(index).padStart(40, '0')}` }),
      );
      let call = 0;
      const job = createPolymarketIngestJob(database, {
        fetchImpl: vi.fn(async () => {
          call += 1;
          if (call === 1) return jsonResponse(pageBody(full));
          return jsonResponse('{"error":"rate limited"}', {
            status: 429,
            headers: { 'retry-after': '1' },
          });
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      expect(result.failedPages).toBeGreaterThan(0);
      // O coracao do card: nao-sucesso explicito.
      expect(result.succeeded).toBe(false);
      expect(backfillSucceeded(result)).toBe(false);
      expect(result.status).toBe('partial');
      expect(result.errors).toContain('POLYMARKET_RATE_LIMITED');

      const series = (
        await database.pool.query<{ status: string; failed_pages: string; quantity: string }>(
          'select status, failed_pages::text as failed_pages, quantity::text as quantity from integration.polymarket_series',
        )
      ).rows[0]!;
      expect(series.status).toBe('partial');
      expect(Number(series.failed_pages)).toBeGreaterThan(0);
      // A primeira pagina foi gravada de verdade: o resultado parcial
      // PRESERVA o que deu certo.
      expect(Number(series.quantity)).toBe(50);
    });

    it('muitas paginas aceitas e uma falha continuam nao-sucedendo', async () => {
      // O cenario que a regra protege: volume alto nao compra o sucesso.
      const full = Array.from({ length: 50 }, (_, index) =>
        entry({ rank: String(index + 1), proxyWallet: `0x${String(index).padStart(40, '0')}` }),
      );
      let call = 0;
      const job = createPolymarketIngestJob(database, {
        fetchImpl: vi.fn(async () => {
          call += 1;
          if (call === 1) return jsonResponse(pageBody(full));
          return jsonResponse('{"error":"boom"}', { status: 503 });
        }) as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      expect(result.accepted).toBe(50);
      expect(result.failedPages).toBeGreaterThan(0);
      expect(backfillSucceeded(result)).toBe(false);
      expect(result.status).toBe('partial');
    });

    it('um resultado INCERTO nao e repetido: a chamada nao e reenviada', async () => {
      // Reenviar uma chamada cujo resultado nao se sabe pode duplicar dado.
      // O job trata `POLYMARKET_UNCERTAIN` como terminal para a pagina.
      const fetchImpl = vi.fn(async () => {
        throw new Error('socket hang up');
      });
      const job = createPolymarketIngestJob(database, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      expect(result.errors).toContain('POLYMARKET_UNCERTAIN');
      // UMA unica chamada: a repeticao do incerto esta proibida.
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(result.succeeded).toBe(false);
    });
  });

  describe('a porta da F2-13 vem ANTES da chamada externa', () => {
    it('com o breaker global aberto, ZERO chamadas e ZERO linhas', async () => {
      // O estado 'open' exige `opened_at` e um `recovers_at` no futuro: e o
      // CHECK `ai_circuit_breaker_state_coherence` da 0024 que garante que
      // "aberto" e "quebrado" sejam sempre coerentes, entao o fixture
      // respeita essa coerencia em vez de forcar o estado pela metade.
      await database.pool.query(
        `insert into integration.ai_circuit_breaker
           (scope, scope_key, state, consecutive_confirmed_failures, opened_at, recovers_at, last_error_category)
         values ('global','global','open',3, now(), now() + interval '5 minutes', 'confirmed_rate_limited')
         on conflict (scope, scope_key) do update
           set state='open',
               consecutive_confirmed_failures=3,
               opened_at=now(),
               recovers_at=now() + interval '5 minutes',
               last_error_category='confirmed_rate_limited'`,
      );
      const fetchImpl = vi.fn(async () => jsonResponse(pageBody([entry()])));
      const job = createPolymarketIngestJob(database, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => undefined,
        now: () => new Date('2026-03-01T12:00:00Z'),
      });
      const result = await job.runOnce(WINDOW);
      // A porta fechou: nenhuma requisicao saiu e nada foi gravado.
      expect(result.refused).toBe(true);
      expect(result.refusalReason).toBe('breaker');
      expect(fetchImpl).toHaveBeenCalledTimes(0);
      expect(await count('polymarket_trader')).toBe(0);
      // E nao existe serie: um truncamento que nao veio da origem nao pode
      // ser gravado como serie truncada.
      expect(await count('polymarket_series')).toBe(0);
      await database.pool.query(
        `update integration.ai_circuit_breaker
            set state='closed', consecutive_confirmed_failures=0,
                opened_at=null, recovers_at=null, last_error_category=null
          where scope='global' and scope_key='global'`,
      );
    });
  });

  describe('retencao e escopo', () => {
    it('o bruto retem 180 dias e o agregado retem mais', async () => {
      const store = createPolymarketStore(database);
      const retention = await store.retentions();
      // O card fixa 180 dias para o bruto...
      expect(retention.trade).toBe(180);
      // ...e pede prazo MAIOR para o agregado.
      expect(retention.aggregate).toBeGreaterThan(retention.trade);
    });

    it('o schema de leitura inclui operações públicas sem tabelas de execução', async () => {
      // A ausencia e a prova do escopo excluido (§9.1): a unica entidade e
      // o trader do leaderboard.
      const tables = (
        await database.pool.query<{ table_name: string }>(
          `select table_name from information_schema.tables
            where table_schema='integration' and table_name like 'polymarket%' order by table_name`,
        )
      ).rows.map((row) => row.table_name);
      // A lista inclui as tabelas da F2-16 (0029), que Vivem no mesmo schema
      // `integration` porque apontam para o mesmo dado público. As quatro são
      // CONFIGURAÇÃO DO USUÁRIO (favorito, limiar, cota), histórico de
      // observação e a versão do Composite Score — nenhuma delas é ordem,
      // aposta, posição ou contrato, que é o que o escopo excluído (§9.1)
      // proíbe. E nenhuma delas é lida pela interface: o score é gravado por um
      // job silencioso e não tem rota de leitura.
      //
      // A STK-F2-17 acrescenta `polymarket_simulation` (o registro das
      // simulações indicativas): é o PEDIDO, as PREMISSAS e o desfecho, e
      // nunca uma ordem — a lista EXATA continua valendo, e é ela que prova
      // que a 0030 não introduziu uma tabela de execução.
      // A 0042 acrescenta o catálogo, a classificação dos mercados e os
      // agregados por perfil para recomendar tipsters a partir de dados públicos.
      // A 0047 separa a lista do teste e as entradas virtuais por tipster.
      // A 0061 mantém os resumos públicos da lista de recomendações sem as curvas.
      expect(tables).toEqual([
        'polymarket_activity_window',
        'polymarket_aggregate',
        'polymarket_alert_config',
        'polymarket_favorite',
        'polymarket_history_demand',
        'polymarket_history_snapshot',
        'polymarket_page',
        'polymarket_paper_executor',
        'polymarket_paper_telegram_delivery',
        'polymarket_recommendation_market',
        'polymarket_recommendation_metric',
        'polymarket_recommendation_profile',
        'polymarket_recommendation_summary',
        'polymarket_retention',
        'polymarket_score_run',
        'polymarket_series',
        'polymarket_simulation',
        'polymarket_tip_decision',
        'polymarket_trade_alert_preference',
        'polymarket_trade_delivery',
        'polymarket_trade_feed',
        'polymarket_trade_sync',
        'polymarket_trader',
        'polymarket_trial',
        'polymarket_trial_clutch',
        'polymarket_trial_cohort',
        'polymarket_trial_cycle',
        'polymarket_trial_pick',
        'polymarket_trial_signal',
      ]);
      // E o que a F2-17 NAO pode ter criado: nenhuma tabela de ordem, aposta,
      // execucao ou wallet — `execute` entrou na lista de termos proibidos
      // exatamente por causa da 0030.
      for (const table of tables) {
        for (const forbidden of ['order', 'bet', 'position', 'kalshi', 'wallet', 'execute']) {
          expect(table.split('_')).not.toContain(forbidden);
        }
      }
    });
  });

  describe('replay-safe e forward-only da 0028', () => {
    it('a 0028 esta no journal, em ordem e com indice contiguo', () => {
      const journal = JSON.parse(
        readFileSync(
          new URL('../../packages/db/migrations/meta/_journal.json', import.meta.url),
          'utf8',
        ),
      ) as { entries: { idx: number; tag: string }[] };
      const entry0028 = journal.entries.find(
        (candidate) => candidate.tag === '0028_polymarket_ingest',
      )!;
      expect(entry0028).toBeDefined();
      expect(entry0028.idx).toBe(28);
      // Nenhuma entrada fora da sua posicao: e o que torna o replay de
      // prefixo confiavel.
      expect(journal.entries.every((candidate, index) => candidate.idx === index)).toBe(true);
      // E a 0027 continua sendo a anterior, sem ser reescrita.
      expect(journal.entries[27]!.tag).toBe('0027_report_snapshots');
    });

    it('aplicar a 0028 duas vezes deixa o estado identico ao de uma aplicacao', async () => {
      const before = await snapshot();
      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        for (const statement of statements()) await client.query(statement);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      expect(await snapshot()).toEqual(before);
      // E as retencoes continuam UMA linha cada, sem duplicar no replay.
      const retention = (
        await database.pool.query<{ n: string }>(
          "select count(*)::text as n from integration.polymarket_retention where retain_days=180 and layer='trade'",
        )
      ).rows[0]!;
      expect(Number(retention.n)).toBe(1);
    });
  });

  async function snapshot(): Promise<Record<string, number>> {
    const rows = await database.pool.query<{ label: string; n: string }>(
      `select 'trader' as label, count(*)::text as n from integration.polymarket_trader
       union all select 'series', count(*)::text from integration.polymarket_series
       union all select 'page', count(*)::text from integration.polymarket_page
       union all select 'aggregate', count(*)::text from integration.polymarket_aggregate
       union all select 'retention', count(*)::text from integration.polymarket_retention`,
    );
    return Object.fromEntries(rows.rows.map((row) => [row.label, Number(row.n)]));
  }
});
