import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  createFreebetService,
  createPolymarketAlertsService,
  createPolymarketRecommendationStore,
  createPolymarketStore,
  createTenantContext,
  requireDatabaseUrl,
  type Database,
} from '../../packages/db/src/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';
import {
  calculateRecommendationHistory,
  classifyRecommendationMarket,
  recommendationListQuerySchema,
} from '../../packages/shared/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import type { OwnerAuth } from '../../apps/api/src/auth.js';

const source = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(source, { statementTimeoutMs: 30_000 });
const name = 'stk_recommendations_' + randomUUID().replaceAll('-', '');
const wallet = '0x' + 'a'.repeat(40);
const pendingWallet = '0x' + 'b'.repeat(40);
const now = Date.parse('2026-12-08T18:00:00Z');

describe('catálogo de recomendações no Postgres', () => {
  let database: Database;
  let store: ReturnType<typeof createPolymarketRecommendationStore>;

  beforeAll(async () => {
    await admin.pool.query('CREATE DATABASE "' + name + '"');
    const url = new URL(source);
    url.pathname = '/' + name;
    database = createDatabase(url.toString(), { statementTimeoutMs: 30_000 });
    await migrateLocalDatabase(database);
    store = createPolymarketRecommendationStore(database);
  });

  afterAll(async () => {
    await database?.close();
    await admin.pool.query('DROP DATABASE IF EXISTS "' + name + '" WITH (FORCE)');
    await admin.close();
  });

  it('preserva cobertura e cache, filtra e pagina dados coletados', async () => {
    expect(await store.requestWallet(wallet, 'Carteira Alpha')).toBe(true);
    expect(await store.requestWallet(wallet, 'Carteira Alpha')).toBe(false);
    const task = (await store.claim(1))[0]!;
    expect(task.wallet).toBe(wallet);
    const classification = classifyRecommendationMarket(
      { title: 'Final', eventSlug: 'cs2-final' },
      {
        tags: [],
        league: 'pgl',
        leagueLabel: 'PGL',
        marketType: 'moneyline',
      },
    );
    const at = now / 1000 - 3600;
    const summaries = calculateRecommendationHistory(
      Array.from({ length: 21 }, (_, index) => ({
        ...classification,
        title: 'Final',
        eventSlug: 'cs2-final',
        tokenId: String(index),
        outcome: 'A',
        entryPrice: 0.5,
        currentPrice: null,
        entryCost: 10,
        pnl: 1,
        activityAt: at - index,
      })),
      { now, exhausted: true, ordered: true, coveredFrom: at - 20 },
    );
    await store.save(task, {
      name: 'Carteira Alpha',
      now,
      coveredFrom: at - 20,
      markets: new Map([['1', classification]]),
      metrics: summaries,
    });
    expect(await store.requestWallet(pendingWallet, 'Carteira Beta')).toBe(true);

    const filters = recommendationListQuerySchema.parse({
      days: 14,
      category: 'ESPORTS',
      sport: 'cs2',
      league: 'pgl',
      market: 'moneyline',
      view: 'eligible',
      sort: 'consistency',
    });
    const first = await store.list(filters, [], now);
    const overall = { ...filters, category: 'OVERALL' as const, sport: '', league: '', market: '' };
    const all = await store.list(overall, [], now);
    expect(all).toMatchObject({
      total: 1,
      items: [{ wallet, coverage: 'complete', metrics: { positions: 21 } }],
    });
    expect(all.items[0]?.metrics?.curve).toBeUndefined();
    // Simulate the rollout, a missing period and a writer running the older build.
    const snapshots = async () => {
      const result = [];
      for (const days of [14, 30, 60] as const) {
        for (const category of ['OVERALL', 'ESPORTS', 'SPORTS'] as const) {
          result.push(
            await store.list(
              {
                ...overall,
                days,
                category,
                minPositions: 0,
                view: 'all',
                omitOptions: '1',
              },
              [],
              now,
            ),
          );
        }
      }
      return result;
    };
    const warm = await snapshots();
    expect(await store.backfillSummaries()).toBe(0);
    await database.pool.query(
      'delete from integration.polymarket_recommendation_summary where wallet=$1',
      [wallet],
    );
    expect(await snapshots()).toEqual(warm);
    expect(await store.backfillSummaries()).toBe(1);
    expect(await snapshots()).toEqual(warm);
    await database.pool.query(
      'delete from integration.polymarket_recommendation_summary where wallet=$1 and days=60',
      [wallet],
    );
    expect(await store.backfillSummaries()).toBe(1);
    await database.pool.query(
      `update integration.polymarket_recommendation_summary
        set collected_at=collected_at-interval '1 day',categories='{}' where wallet=$1`,
      [wallet],
    );
    expect(await snapshots()).toEqual(warm);
    expect(await store.backfillSummaries()).toBe(1);
    expect(await store.backfillSummaries()).toBe(0);
    expect(await snapshots()).toEqual(warm);
    expect(all.items[0]?.freshness).toBe('current');
    expect(all.coverage.queue).toMatchObject({ updatedHour: 1, stale: 0 });
    const tomorrow = now + 6 * 3600000;
    expect(await store.list(overall, [], tomorrow)).toMatchObject({
      total: 0,
      coverage: { partial: 1, queue: { stale: 0 } },
    });
    expect((await store.compare(overall, [], [wallet], tomorrow))[0]).toMatchObject({
      coverage: 'partial',
      freshness: 'previous',
    });
    const expired = await store.list({ ...overall, view: 'all' }, [], now + 86400000);
    expect(expired.coverage.queue).toMatchObject({ updatedHour: 0, stale: 1 });
    expect(expired.items[0]).toMatchObject({
      coverage: 'partial',
      freshness: 'stale',
      metrics: { positions: 21 },
    });
    expect((await store.list(overall, [], now - 1)).total).toBe(0);
    const compared = await store.compare(overall, [], [pendingWallet, wallet], now);
    expect(compared.map((row) => row.wallet)).toEqual([pendingWallet, wallet]);
    expect(compared[0]?.metrics).toBeNull();
    expect(compared[1]?.metrics?.positions).toBe(21);
    expect(compared[1]?.metrics?.curve?.length).toBeGreaterThan(0);
    const unrelated = await store.list(
      { ...filters, sport: 'other', view: 'following', minPositions: 0 },
      [
        {
          id: randomUUID(),
          userId: 'owner',
          createdAt: new Date(now).toISOString(),
          proxyWallet: wallet,
          userName: 'Alpha',
          tipsPaused: true,
        },
      ],
      now,
    );
    expect(unrelated).toMatchObject({
      total: 1,
      items: [{ wallet, following: true, copying: false, coverage: 'complete', metrics: null }],
    });
    expect(first).toMatchObject({
      total: 1,
      coverage: { candidates: 2, complete: 1, pending: 1 },
      items: [
        {
          wallet,
          following: false,
          copying: false,
          coverage: 'complete',
          metrics: { positions: 21 },
        },
      ],
    });
    expect(first.options.sports.map((option) => option.value)).toContain('cs2');
    const cachedOptions = store.choices(filters);
    expect(store.choices({ ...filters, market: '' })).toBe(cachedOptions);
    expect(await cachedOptions).toEqual(first.options);
    expect(await store.choices({ ...filters, sport: 'other' })).toMatchObject({
      leagues: [],
      markets: [],
    });
    expect(first.options.leagues).toContainEqual({ value: 'pgl', label: 'PGL' });
    expect(first.options.markets.map((option) => option.value)).toContain('moneyline');
    expect(first.items[0]?.metrics?.curve).toBeUndefined();
    expect(
      (await store.compare(filters, [], [wallet], now))[0]?.metrics?.curve?.length,
    ).toBeGreaterThan(0);
    expect(await store.classifyMarkets(['1'])).toEqual(new Map([['1', classification]]));
    expect(await store.list({ ...filters, page: 2 }, [], now)).toMatchObject({
      total: 1,
      items: [],
    });
    expect(
      await store.list({ ...filters, view: 'all', q: pendingWallet, minPositions: 0 }, [], now),
    ).toMatchObject({ total: 1, items: [{ wallet: pendingWallet, coverage: 'pending' }] });

    await store.seed();
    await store.fail(task);
    expect(await store.list(filters, [], now)).toMatchObject({ total: 1 });
    await database.pool.query(
      'update integration.polymarket_recommendation_profile set next_check_at=now() where wallet=$1',
      [wallet],
    );
    const limited = (await store.claim(2)).find((item) => item.wallet === wallet)!;
    await store.defer(limited, Date.now() + 90000);
    await store.fail(limited);
    expect(await store.list(filters, [], now)).toMatchObject({
      total: 1,
      items: [{ wallet, metrics: { positions: 21 } }],
    });
    expect((await store.claim(2)).some((p) => p.wallet === wallet)).toBe(false);
    await database.pool.query(
      'update integration.polymarket_recommendation_profile set next_check_at=now() where wallet=$1',
      [wallet],
    );
    const retry = (await store.claim(2)).find((item) => item.wallet === wallet)!;
    await store.fail(retry);
    expect(store.choices(filters)).toBe(cachedOptions);
    expect(await store.list({ ...filters, view: 'all' }, [], now)).toMatchObject({
      items: [{ wallet, coverage: 'failed', metrics: { positions: 21 } }],
    });
    expect(await store.list(filters, [], now)).toMatchObject({ total: 0 });
    await database.pool.query(
      'update integration.polymarket_recommendation_profile set next_check_at=now() where wallet=$1',
      [wallet],
    );
    const recovered = (await store.claim(1, 'retry'))[0]!;
    expect(recovered.wallet).toBe(wallet);
    await store.save(recovered, {
      name: 'Carteira Alpha',
      now,
      coveredFrom: at - 20,
      markets: new Map(),
      metrics: summaries,
    });
    const refreshedOptions = store.choices(filters);
    expect(refreshedOptions).not.toBe(cachedOptions);
    expect(await refreshedOptions).toEqual(first.options);
    await store.fail(retry);
    expect(await store.list(filters, [], now)).toMatchObject({
      total: 1,
      coverage: { failed: 0, complete: 1 },
    });
  });

  it('acompanha sem habilitar cópia e só ativa novos sinais após o pedido explícito', async () => {
    const userId = 'recommendation-owner';
    await database.pool.query('insert into auth."user"(id,name,email) values($1,$2,$3)', [
      userId,
      'Titular',
      'recommendation-owner@example.test',
    ]);
    const context = await createTenantContext(database).ensureOrganizationMembership(userId);
    const alerts = createPolymarketAlertsService(database);
    const origin = 'https://app.test';
    const app = createApp({
      checkDatabase: async () => {},
      ownerAuth: {
        origin,
        getOwner: async () => ({ status: 'ok', user: { id: userId } }),
      } as unknown as OwnerAuth,
      polymarketAlerts: alerts,
      polymarketRecommendations: store,
      freebets: createFreebetService(database),
    });
    try {
      const endpoint = '/api/v1/polymarket';
      const headers = { origin, 'content-type': 'application/json' };
      const forcedCopy = await app.inject({
        method: 'POST',
        url: endpoint + '/favorites',
        headers,
        payload: { proxyWallet: wallet, tipsPaused: false },
      });
      expect(forcedCopy.statusCode).toBe(400);
      const followed = await app.inject({
        method: 'POST',
        url: endpoint + '/favorites',
        headers,
        payload: { proxyWallet: wallet },
      });
      expect(followed.statusCode, followed.body).toBe(200);
      expect(followed.json().favorites[0]).toMatchObject({ tipsPaused: true, alertsPaused: true });
      const setTelegram = (paused: boolean) =>
        app.inject({
          method: 'PUT',
          url: endpoint + '/favorites/' + wallet + '/tip-category',
          headers,
          payload: { category: 'ESPORTS', paused },
        });
      expect((await setTelegram(false)).statusCode).toBe(200);
      const watched = (await alerts.listFavorites(context, userId)).favorites[0];
      expect(watched).toMatchObject({
        tipsPaused: true,
        alertsPaused: false,
        tipCategory: 'ESPORTS',
      });
      expect(watched).not.toHaveProperty('copyEnabledAt');
      const listing = await app.inject(endpoint + '/recommendations?view=following&minPositions=0');
      expect(listing.statusCode, listing.body).toBe(200);
      expect(listing.headers['server-timing']).toMatch(/^ranking;dur=\d+$/);
      const light = await app.inject(
        endpoint + '/recommendations?view=following&minPositions=0&omitOptions=1',
      );
      expect(light.json().options).toEqual({ sports: [], leagues: [], markets: [] });
      expect(light.json().items).toEqual(listing.json().items);
      const options = await app.inject(endpoint + '/recommendations/options?days=30');
      expect(options.statusCode, options.body).toBe(200);
      expect(options.headers['cache-control']).toBe('no-store');
      expect(options.headers['server-timing']).toMatch(/^options;dur=\d+$/);
      expect(options.json()).toEqual(listing.json().options);
      expect((await app.inject(endpoint + '/recommendations/options?days=365')).statusCode).toBe(
        400,
      );
      expect(listing.json().items[0]).toMatchObject({ wallet, following: true, copying: false });
      const copy = endpoint + '/recommendations/' + wallet + '/copy';
      const disallowed = await app.inject({
        method: 'PUT',
        url: copy,
        headers: { ...headers, origin: 'https://other.test' },
        payload: { active: true },
      });
      expect(disallowed.statusCode).toBe(403);
      expect((await alerts.listFavorites(context, userId)).favorites[0]?.tipsPaused).toBe(true);
      const activated = await app.inject({
        method: 'PUT',
        url: copy,
        headers,
        payload: { active: true },
      });
      expect(activated.statusCode, activated.body).toBe(200);
      const favorite = (await alerts.listFavorites(context, userId)).favorites[0];
      expect(favorite).toMatchObject({
        tipsPaused: false,
        alertsPaused: false,
        copyEnabledAt: expect.any(Number),
      });
      expect((await setTelegram(true)).statusCode).toBe(200);
      const repeated = await app.inject({
        method: 'POST',
        url: endpoint + '/favorites',
        headers,
        payload: { proxyWallet: wallet, tipsPaused: true },
      });
      expect(repeated.json().created).toBe(false);
      expect(repeated.json().favorites[0]).toMatchObject({ tipsPaused: false, alertsPaused: true });
      const browserFavorites = await app.inject(endpoint + '/favorites');
      expect(browserFavorites.json().favorites[0]).not.toHaveProperty('copyEnabledAt');
      const token = 'a'.repeat(64);
      await database.pool.query(
        'insert into integration.polymarket_paper_executor (user_id,token_hash) values ($1,$2)',
        [userId, createHash('sha256').update(token).digest('hex')],
      );
      const executorFavorites = await app.inject({
        url: endpoint + '/favorites',
        headers: { authorization: 'Bearer ' + token },
      });
      expect(executorFavorites.statusCode, executorFavorites.body).toBe(200);
      expect(executorFavorites.json().favorites[0]).toMatchObject({
        copyEnabledAt: favorite?.copyEnabledAt,
      });
      await app.inject({ method: 'PUT', url: copy, headers, payload: { active: true } });
      expect((await alerts.listFavorites(context, userId)).favorites[0]?.copyEnabledAt).toBe(
        favorite?.copyEnabledAt,
      );
      const comparison = await app.inject(endpoint + '/recommendations/compare?wallets=' + wallet);
      expect(comparison.statusCode, comparison.body).toBe(200);
      expect(comparison.json().items[0]).toMatchObject({
        wallet,
        copying: true,
        bot: { signals: 0 },
      });
      const all = { paused: false, sports: null };
      const restricted = { paused: false, sports: ['football', 'cs2'] };
      const saveRule = (before: unknown, after: unknown, id = favorite!.id) =>
        app.inject({
          method: 'PUT',
          url: endpoint + '/favorites/' + wallet + '/copy',
          headers,
          payload: { id, before, after },
        });
      for (const sports of [[], ['anything'], ['cs2', 'cs2']]) {
        expect((await saveRule(all, { paused: false, sports })).statusCode).toBe(400);
      }
      expect((await saveRule(all, restricted, randomUUID())).statusCode).toBe(409);
      const saved = await saveRule(all, restricted);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toEqual(restricted);
      expect((await saveRule(all, all)).statusCode).toBe(409);
      const forExecutor = async (modern: boolean) =>
        (
          await app.inject({
            url: endpoint + '/favorites',
            headers: {
              authorization: 'Bearer ' + token,
              ...(modern ? { 'x-stakeframe-copy-sports': '1' } : {}),
            },
          })
        ).json().favorites[0];
      expect(await forExecutor(false)).toMatchObject({ tipsPaused: true });
      expect(await forExecutor(true)).toMatchObject({
        tipsPaused: false,
        copySports: restricted.sports,
        copyEnabledAt: favorite!.copyEnabledAt,
      });
      const browser = (await app.inject(endpoint + '/favorites')).json().favorites[0];
      expect(browser).toMatchObject({
        tipsPaused: false,
        alertsPaused: true,
        copySports: restricted.sports,
      });
      expect(browser).not.toHaveProperty('copyEnabledAt');
      expect((await setTelegram(false)).statusCode).toBe(200);
      expect(await forExecutor(true)).toMatchObject({
        copySports: restricted.sports,
        tipsPaused: false,
        alertsPaused: false,
        copyEnabledAt: favorite!.copyEnabledAt,
      });
      const paused = { ...restricted, paused: true };
      expect((await saveRule(restricted, paused)).statusCode).toBe(200);
      expect(await forExecutor(true)).toMatchObject({ tipsPaused: true, alertsPaused: false });
      expect((await saveRule(paused, restricted)).statusCode).toBe(200);
      expect((await saveRule(restricted, all)).statusCode).toBe(200);
      expect((await forExecutor(true)).copyEnabledAt).toBeGreaterThan(favorite!.copyEnabledAt!);
      expect(await forExecutor(false)).toMatchObject({ tipsPaused: false, tipCategory: 'ESPORTS' });
      expect(await forExecutor(true)).not.toHaveProperty('copySports');
    } finally {
      await app.close();
    }
  });

  it('mantém prioridade, limites e ordem ao ler o ranking em vários lotes', async () => {
    const series = await createPolymarketStore(database).upsertSeries({
      window: { category: 'OVERALL', timePeriod: 'WEEK', orderBy: 'PNL' },
      windowFrom: new Date('2026-12-01T00:00:00Z'),
      windowTo: new Date('2026-12-08T00:00:00Z'),
      backfillFrom: '2026-04-01',
    });
    await database.pool.query(
      `insert into integration.polymarket_trader
       (source_key,proxy_wallet,user_name,rank,pnl,vol,category,time_period,order_by)
       select 'seed-'||i, '0x'||lpad(to_hex(case when i=501 then 1 else i end),40,'0'),
              'Seed '||i, i::text, 1, 1, 'OVERALL','WEEK','PNL'
       from generate_series(1,1001) i`,
    );
    await database.pool.query(
      `update integration.polymarket_series
       set ranking_source_keys=array(select 'seed-'||i from generate_series(1,1001) i order by i)
       where id=$1`,
      [series],
    );
    await store.seed();
    await store.seed();
    const seeded = await database.pool.query(
      `select user_name,source_priority from integration.polymarket_recommendation_profile
       where user_name like 'Seed %' order by source_priority`,
    );
    expect(seeded.rows).toHaveLength(999);
    expect(seeded.rows[0]).toEqual({ user_name: 'Seed 1', source_priority: 10001 });
    expect(seeded.rows.at(-1)).toEqual({ user_name: 'Seed 1000', source_priority: 11000 });
    const filters = recommendationListQuerySchema.parse({
      view: 'all',
      category: 'OVERALL',
      minPositions: 0,
      q: 'Seed',
    });
    const batch = await store.list({ ...filters, limit: 90 }, [], now);
    const second = await store.list({ ...filters, page: 2, limit: 30 }, [], now);
    expect(batch.total).toBe(999);
    expect(batch.items).toHaveLength(90);
    expect(second.items).toEqual(batch.items.slice(30, 60));

    const userId = 'seed-owner';
    await database.pool.query('insert into auth."user"(id,name,email) values($1,$2,$3)', [
      userId,
      'Titular',
      'seed-owner@example.test',
    ]);
    const context = await createTenantContext(database).ensureOrganizationMembership(userId);
    const proxyWallet = '0x' + '1'.padStart(40, '0');
    await createPolymarketAlertsService(database).addFavorite(context, userId, {
      proxyWallet,
      userName: 'Preferido',
    });
    const favoritePriority = async () =>
      (
        await database.pool.query(
          'select source_priority from integration.polymarket_recommendation_profile where wallet=$1',
          [proxyWallet],
        )
      ).rows[0]?.source_priority;
    const stopped = new AbortController();
    stopped.abort(new Error('coleta interrompida'));
    await expect(store.seed(stopped.signal)).rejects.toThrow('coleta interrompida');
    expect(await favoritePriority()).toBe(10001);
    await store.seed();
    expect(await favoritePriority()).toBe(0);
  });

  it('prioriza teste ativo e favoritos, recupera falhas e reserva vez ao perfil mais atrasado', async () => {
    const userId = 'queue-owner';
    await database.pool.query(
      `insert into auth."user"(id,name,email) values($1,'Queue','queue@example.test')`,
      [userId],
    );
    const context = await createTenantContext(database).ensureOrganizationMembership(userId);
    const [favorite, trial, other, broken] = ['c', 'd', 'e', 'f'].map(
      (c) => '0x' + c.repeat(40),
    ) as [string, string, string, string];
    await createPolymarketAlertsService(database).addFavorite(context, userId, {
      proxyWallet: favorite,
      userName: 'Favorite',
    });
    await database.pool.query(
      `insert into core.onboarding_state(user_id,organization_id,polymarket_paper_state)
      values ($1,$2,'{"state":{"startedAt":1,"settings":{"paperUniverse":2}}}')`,
      [userId, context.organizationId],
    );
    await database.pool.query(
      `insert into integration.polymarket_trial(user_id,roster) values($1,$2)`,
      [userId, JSON.stringify([{ wallet: trial, userName: 'Private' }, { wallet: favorite }])],
    );
    await store.seed();
    await database.pool.query(
      `update integration.polymarket_recommendation_profile set next_check_at=now()+interval '1 day' where wallet<>all($1::text[])`,
      [[favorite, trial]],
    );
    await database.pool.query(
      `insert into integration.polymarket_recommendation_profile(wallet,source_priority,coverage,next_check_at) values
      ($1,31000,'pending',now()-interval '3 days'),($2,11000,'failed',now()-interval '1 hour')`,
      [other, broken],
    );
    expect((await store.claim(1))[0]?.wallet).toBe(favorite);
    const retry = (await store.claim(1, 'retry'))[0]!;
    expect(retry.wallet).toBe(broken);
    await store.fail(retry);
    expect((await store.claim(1, 'oldest'))[0]?.wallet).toBe(other);
    expect((await store.claim(1))[0]?.wallet).toBe(trial);
    expect(await store.claim(1, 'retry')).toHaveLength(0);
    const list = await store.list(
      recommendationListQuerySchema.parse({ view: 'all', q: trial, minPositions: 0 }),
      [],
    );
    expect(list.items[0]?.name).toBe('');
    expect(list.coverage.queue).toMatchObject({
      due: 0,
      retriesDue: 0,
      nextRetryAt: expect.any(String),
    });
    const retryAt = Date.parse(list.coverage.queue.nextRetryAt!);
    expect(retryAt - Date.now()).toBeGreaterThan(50 * 60000);
    await database.pool.query(
      `update integration.polymarket_recommendation_profile set attempted_at=now()-interval '11 minutes' where wallet=$1`,
      [broken],
    );
    expect(await store.requestWallet(broken)).toBe(false);
    await database.pool.query(
      `update core.onboarding_state set polymarket_paper_state=null where user_id=$1`,
      [userId],
    );
    await store.seed();
    const { rows } = await database.pool.query(
      'select source_priority from integration.polymarket_recommendation_profile where wallet=$1',
      [trial],
    );
    expect(rows[0]?.source_priority).toBe(40000);
  });

  it('recupera históricos vencidos antes dos mais recentes sem tomar a vez do mais atrasado', async () => {
    const stale = '0x' + '7'.repeat(40);
    const recent = '0x' + '8'.repeat(40);
    await database.pool.query(
      `update integration.polymarket_recommendation_profile set next_check_at=now()+interval '1 day'`,
    );
    await database.pool.query(
      `insert into integration.polymarket_recommendation_profile (wallet,source_priority,collected_at,next_check_at)
      values ($1,10000,now()-interval '26 hours',now()-interval '1 minute'),
             ($2,10000,now()-interval '14 hours',now()-interval '1 hour')`,
      [stale, recent],
    );
    expect((await store.claim(1))[0]?.wallet).toBe(stale);
    expect((await store.claim(1, 'oldest'))[0]?.wallet).toBe(recent);
  });
});
