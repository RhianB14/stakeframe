import { specialties } from '../../packages/db/src/trial-specialties.js';
import {
  captureTrialGroup,
  scanSpecialtySession,
  scanTrial,
} from '../../packages/db/src/trial-validation.js';
import { trialReportSchema, trialScheduleEditSchema } from '../../packages/shared/src/index.js';
import { sendTrialReports } from '../../apps/worker/src/trial-reports.js';
import { trialTick, resolveCapital } from '../../apps/worker/src/polymarket-trial.js';
import { recoverTrialMarkets } from '../../apps/worker/src/trial-markets.js';
import { clutchTick } from '../../apps/worker/src/clutch-trial.js';
import { TelegramOperationError } from '../../apps/worker/src/telegram.js';
import {
  drainPaperTelegram,
  queueTrialDelay,
  startPaperTelegram,
} from '../../apps/worker/src/polymarket-paper-telegram.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDatabase,
  createPolymarketAlertsService,
  createPolymarketStore,
  createTenantContext,
  requireDatabaseUrl,
  systemOrganizationContext,
  type Database,
  type OrganizationContext,
  type PolymarketAlertsService,
} from '../../packages/db/src/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';
import { outsideQuietHours } from '../../packages/db/src/notifications.js';
import {
  ALERT_LATENCY_TARGET_MS,
  ALERT_WINDOW_MINUTES,
  POLYMARKET_FAVORITES_LIMIT,
  trialCoverageWait,
  canonicalDecimalToken,
  leaderboardSourceKey,
  type LeaderboardWindow,
} from '../../packages/shared/src/index.js';

/**
 * STK-F2-16 §15 — favoritos, alertas e score contra o BANCO DE VERDADE.
 *
 * O teste unitário prova as regras; este prova o que só o Postgres prova:
 *
 *  - O LIMITE DE DEZ É O BANCO. A função pura decide a recusa, mas o que fecha
 *    a corrida entre dois pedidos simultâneos é o trigger
 *    `polymarket_favorite_limit`. O teste grava um INSERT direto — sem passar
 *    pela aplicação — e espera `23514`: é a prova de que a garantia não depende
 *    do chamador.
 *
 *  - FAVORITAR NÃO GRAVA CONFIG DE ALERTA. A tabela de configuração é lida
 *    depois de favoritar e continua vazia, com a resposta de produto
 *    `enabled: false`.
 *
 *  - A JANELA DE 5 MIN É O QUE AGRUPA. Duas leituras na MESMA janela não
 *    produzem delta; a leitura da janela SEGUINTE produz. E a primeira leitura
 *    de um trader establish a linha de base sem alertar — é o que impede
 *    "atividade" de ser o volume acumulado desde sempre.
 *
 *  - DEDUPE E COTA DIÁRIA SÃO DO BANCO. A chave única da fila impede o segundo
 *    alerta da mesma janela, e a cota é contada no dia LOCAL do usuário.
 *
 *  - QUIET HOURS ADIAM, NÃO DESCARTAM. O alerta gravado durante o silêncio
 *    continua `pending` com a hora deslocada, e o mesmo limite de cota.
 *
 *  - A LATÊNCIA É MEDIDA ENTRE INSTANTES GRAVADOS. O job é chamado com
 *    `now` injetado, e a latência devolvida é comparada com o alvo do card.
 *
 *  - O SCORE É VERSIONADO E RECUSA SÉRIE INCOMPLETA. Duas execuções gravam
 *    versões 1 e 2 (nunca sobrescrevem), e com a série `truncated` a versão é
 *    gravada COM recusa — a avaliação aconteceu e foi recusada.
 */

const sourceUrl = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(sourceUrl, { statementTimeoutMs: 30_000 });

const WINDOW: LeaderboardWindow = { category: 'OVERALL', timePeriod: 'MONTH', orderBy: 'PNL' };

/** A carteira do trader observado, e as de favoritos que não precisam existir. */
const OBSERVED = '0x224a89dbe0db0d6124b335edabd15b3f877da3d5';
const wallet = (index: number) => `0x${String(index).padStart(40, '0')}`;

/** Um instante no dia, para as leituras de janela. */
const at = (iso: string) => new Date(iso);

describe('STK-F2-16 §15 — favoritos e alertas no banco', () => {
  let database: Database;
  let service: PolymarketAlertsService;
  let context: OrganizationContext;
  let otherContext: OrganizationContext;
  let name: string;
  // O contexto de tenant é construído no `beforeAll`, quando o `database`
  // existe. A variável é declarada aqui para que os helpers possam usá-la.
  let tenant: ReturnType<typeof createTenantContext>;

  /**
   * Uma organização com um usuário REAL em `auth."user"`, como o registry faz.
   *
   * O usuário tem de existir na tabela de autenticação antes do
   * `ensureOrganizationMembership`: o contexto de tenant é derivado do vínculo
   * usuário↔organização, e um id que não existe é `USER_NOT_FOUND`. Criar a
   * conta aqui (em vez de usar `systemOrganizationContext` com um id fictício)
   * é o que faz `notification.recipientOf` conseguir resolver o owner no job.
   */
  async function organizationFor(label: string): Promise<OrganizationContext> {
    const userId = `f216-${label}-${randomUUID()}`;
    await database.pool.query(`insert into auth."user"(id,name,email) values($1,$2,$3)`, [
      userId,
      `F2-16 ${label}`,
      `${userId}@stk.test`,
    ]);
    return tenant.ensureOrganizationMembership(userId);
  }

  /**
   * Um INSERT DIRETO no contexto da organização.
   *
   * As três tabelas desta tarefa têm `organization_id DEFAULT
   * current_setting('app.organization_id', true)::uuid`, então um INSERT feito
   * pelo pool sem o contexto recebe `NULL` e é recusado por NOT NULL. O teste
   * que prova que o BANCO recusa o décimo primeiro tem de escrever pelo mesmo
   * caminho que a aplicação — com o contexto — para estar provando o TETO e não
   * a ausência de contexto.
   */
  async function directInsert(
    org: OrganizationContext,
    sql: string,
    values: unknown[],
  ): Promise<{ rowCount: number | null }> {
    return tenant.withOrganizationTransaction(org, (client) => client.query(sql, values));
  }

  beforeAll(async () => {
    name = `stk_f216_${randomUUID().replaceAll('-', '')}`;
    if (!/^stk_f216_[a-f0-9]{32}$/.test(name)) throw new Error('INVALID_TEST_DATABASE');
    await admin.pool.query(`CREATE DATABASE "${name}"`);
    const url = new URL(sourceUrl);
    url.pathname = `/${name}`;
    database = createDatabase(url.toString(), { statementTimeoutMs: 30_000 });
    await migrateLocalDatabase(database);
    tenant = createTenantContext(database);
    service = createPolymarketAlertsService(database);
    context = await organizationFor('owner');
    otherContext = await organizationFor('other');
  });

  afterAll(async () => {
    await database?.close();
    await admin.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.close();
  });

  /**
   * Ingere uma observação do trader pela MESMA chave que a F2-14 usaria.
   *
   * O `observed_at` é PASSADO, nunca `now()`: o job ordena as leituras por
   * `observed_at`, e um relógio de teste que avança sozinho tornaria o delta
   * dependente da velocidade da máquina. Com o instante declarado, "a leitura
   * das 12:05 é mais nova que a das 12:00" é um fato do teste, não uma
   * coincidência de agendamento.
   */
  async function ingest(
    vol: string,
    pnl = '1000',
    observedAt = '2026-09-29T12:00:00.000Z',
  ): Promise<void> {
    const store = createPolymarketStore(database);
    const seriesId = await store.upsertSeries({
      window: WINDOW,
      windowFrom: at('2026-04-01T00:00:00Z'),
      windowTo: at('2026-09-29T00:00:00Z'),
      backfillFrom: '2026-04-01',
    });
    const entry = {
      rank: '1',
      proxyWallet: OBSERVED,
      userName: 'wr0ngw4yb3tt0r',
      xUsername: '',
      verifiedBadge: false,
      profileImage: '',
      vol,
      pnl,
    };
    await database.pool.query(
      `insert into integration.polymarket_trader
         (proxy_wallet,user_name,x_username,profile_image,verified_badge,
          source_key,vol,pnl,rank,category,time_period,order_by,observed_at)
       values ($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9,$10,$11,$12,$13::timestamptz)
       on conflict (source_key) do nothing`,
      [
        OBSERVED,
        entry.userName,
        '',
        '',
        false,
        // A chave inclui o instante da observação: cada leitura é uma
        // observação DISTINTA, e é essa distinção que produz o delta na
        // janela seguinte. Sem o instante, dois testes que observam o MESMO
        // volume em janelas diferentes colidiriam e o segundo não existiria.
        `${leaderboardSourceKey(entry, WINDOW)}|${vol}|${observedAt}`,
        vol,
        pnl,
        '1',
        WINDOW.category,
        WINDOW.timePeriod,
        WINDOW.orderBy,
        observedAt,
      ],
    );
    await store.closeSeries({
      seriesId,
      window: WINDOW,
      status: 'complete',
      cursor: 0,
      quantity: 1,
      pages: 1,
      failedPages: 0,
      errors: [],
    });
  }

  // -------------------------------------------------------------------------
  // 1) O limite de dez é do BANCO
  // -------------------------------------------------------------------------
  it('splits existing copy settings once and preserves independent alerts and sports on replay', async () => {
    const migration = readFileSync(
      new URL('../../packages/db/migrations/0062_favorite_copy_sports.sql', import.meta.url),
      'utf8',
    );
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'ALTER TABLE integration.polymarket_favorite DROP COLUMN alerts_paused, DROP COLUMN copy_sports',
      );
      await client.query(
        `INSERT INTO integration.polymarket_favorite (organization_id, user_id, proxy_wallet, tips_paused)
         VALUES ($1, $2, $3, false), ($1, $2, $4, true)`,
        [context.organizationId, context.userId, wallet(1), wallet(2)],
      );
      const read = async () =>
        (
          await client.query(
            `SELECT tips_paused, alerts_paused, copy_sports FROM integration.polymarket_favorite
           WHERE organization_id=$1 AND user_id=$2 ORDER BY proxy_wallet`,
            [context.organizationId, context.userId],
          )
        ).rows;
      await client.query(migration);
      expect(await read()).toEqual([
        { tips_paused: false, alerts_paused: false, copy_sports: null },
        { tips_paused: true, alerts_paused: true, copy_sports: null },
      ]);
      await client.query(
        `UPDATE integration.polymarket_favorite SET alerts_paused=NOT tips_paused, copy_sports=ARRAY['tennis']
         WHERE organization_id=$1 AND user_id=$2`,
        [context.organizationId, context.userId],
      );
      await client.query(migration);
      expect(await read()).toEqual([
        { tips_paused: false, alerts_paused: true, copy_sports: ['tennis'] },
        { tips_paused: true, alerts_paused: false, copy_sports: ['tennis'] },
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('isolates report reads from the operational connection pool', async () => {
    const url = new URL(sourceUrl);
    url.pathname = `/${name}`;
    const reports = createDatabase(url.toString(), { statementTimeoutMs: 15_000 });
    const acquired = vi.fn();
    reports.pool.on('acquire', acquired);
    try {
      const isolated = createPolymarketAlertsService(database, reports);
      await isolated.listFavorites(context, context.userId);
      expect(acquired).not.toHaveBeenCalled();
      expect((await isolated.trialReport(context)).total).toBe(0);
      expect(acquired).toHaveBeenCalledTimes(1);
      await isolated.listFavorites(otherContext, otherContext.userId);
      expect(acquired).toHaveBeenCalledTimes(1);
    } finally {
      await reports.close();
    }
  });

  it('persists Telegram API acceptance and a position link after a real-mode entry notification', async () => {
    const owner = await organizationFor('receipt-worker');
    const now = Date.now();
    await service.paperState(
      owner,
      {
        revision: 0,
        state: {
          startedAt: null,
          entries: [],
          settings: { telegramHourly: 0, telegramMidnight: 0 },
          real: {
            requestedAt: now,
            entries: [
              {
                id: 'sample',
                wallet: '0x' + '1'.repeat(40),
                token: '1',
                market: 'Teste',
                side: 'Azul',
                trader: 'Perfil A',
                at: now,
                stake: 5,
                odd: 2,
                shares: 10,
                orderId: 'fixture-order',
              },
            ],
          },
        },
      },
      true,
    );
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ ok: true, result: { message_id: 77 } }));
    const worker = startPaperTelegram(database, {
      recipientUserId: owner.userId,
      chatId: 123456,
      siteUrl: 'https://example.test',
      token: 'fixture-token',
    });
    try {
      await vi.waitFor(
        async () => {
          const { items } = await service.telegramReceipts(owner, 1, 'fixture-order');
          expect(items[0]).toMatchObject({
            state: 'sent',
            attempts: 1,
            messageId: 77,
            kind: 'entry',
            orderId: 'fixture-order',
            canRetry: false,
          });
        },
        { timeout: 8000, interval: 100 },
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(String(send.mock.calls[0]?.[1]?.body)).toContain(
        'https://example.test/#bets?position=fixture-order',
      );
    } finally {
      await worker.stop();
      send.mockRestore();
    }
  });

  it('isolates CLUTCH, waits for both sources and settles once across retries', async () => {
    const account = await organizationFor('clutch');
    const uid = account.userId,
      wallet = '0x' + '3'.repeat(40),
      start = Date.now() - 120000;
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(account, {
      revision: 0,
      state: { settings, startedAt: start, entries: [], real: { entries: [], requestedAt: null } },
    });
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster) values($1,$2)',
      [uid, JSON.stringify([{ wallet, groups: [], userName: 'Demo' }])],
    );
    const base = { sampled: Date.now(), alerts: [] };
    expect((await service.clutchBatch(account, base)).needsWallets).toBe(true);
    expect((await service.clutchBatch(account, { ...base, wallets: [wallet] })).accepted).toBe(
      true,
    );
    await database.pool.query(
      "update integration.polymarket_trial set clutch=jsonb_set(clutch,'{since}',to_jsonb($2::bigint)) where user_id=$1",
      [uid, start],
    );
    const signal = new AbortController().signal;
    const alert = {
      id: 71,
      sent: start + 30000,
      slug: 'alpha-beta',
      side: 'Alpha',
      price: 0.5,
      probability: 0.63,
      confidence: 4,
    };
    let closed = false;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://data-api.polymarket.com/v2/trades?'))
        return Response.json({
          data: [
            {
              side: 'BUY',
              proxy_wallet: wallet,
              token_id: '123',
              price: 0.5,
              timestamp: Math.floor(start / 1000) + 7,
              outcome: 'Alpha',
              title: 'Alpha vs Beta',
              event_slug: alert.slug,
            },
          ],
          pagination: { next_cursor: null },
        });
      const market = {
        sportsMarketType: 'moneyline',
        closed,
        question: 'Alpha vs Beta',
        clobTokenIds: '["123","456"]',
        outcomes: '["Alpha","Beta"]',
        feeSchedule: { rate: 0.04, exponent: 1 },
        resolutionStatus: closed ? 'resolved' : 'proposed',
        outcomePrices: '["1","0"]',
      };
      if (url.endsWith('/events/slug/alpha-beta'))
        return Response.json({
          slug: alert.slug,
          markets: [{ ...market, sportsMarketType: 'map_handicap' }, market],
        });
      if (url.startsWith('https://gamma-api.polymarket.com/markets?'))
        return Response.json([market]);
      if (url === 'https://clob.polymarket.com/books')
        return Response.json([
          { asset_id: '123', min_order_size: '1', asks: [{ size: '50', price: '0.5' }], bids: [] },
        ]);
      throw Error('UNEXPECTED_NETWORK');
    });
    const ledger = async () => (await service.trialReport(account, { clutch: 'all' })).clutch!;
    try {
      const collector = await database.pool.connect();
      try {
        await collector.query('begin');
        await collector.query(
          'select 1 from integration.polymarket_trial where user_id=$1 for update',
          [uid],
        );
        expect(await clutchTick(database, uid, signal)).toBe('busy');
        expect((await ledger()).rows).toHaveLength(0);
      } finally {
        await collector.query('rollback');
        collector.release();
      }
      await clutchTick(database, uid, signal);
      expect((await ledger()).rows.map((p) => p.strategy)).toEqual(['smart']);
      for (let i = 0; i < 2; i++) await service.clutchBatch(account, { ...base, alerts: [alert] });
      await clutchTick(database, uid, signal);
      await clutchTick(database, uid, signal);
      const report = await ledger();
      expect(report.matched).toBe(3);
      expect(report.comparison).toMatchObject({ paired: 0, forecasts: 0, brier: null });
      expect(report.totals.every((v) => v.open === 1 && v.cash === 994.9 && v.fees === 0.1)).toBe(
        true,
      );
      expect(report.rows.find((p) => p.strategy === 'both')).toMatchObject({
        aiAt: alert.sent,
        source: wallet,
        token: '123',
      });
      expect((await service.trialReport(account)).latest).toHaveLength(0);
      expect((await service.trialReport(otherContext, { clutch: 'all' })).clutch).toBeUndefined();
      // A missing observer halts the feed, but must not prevent official settlement.
      await database.pool.query(
        "update integration.polymarket_trial set clutch=jsonb_set(clutch,'{sampled}',to_jsonb($2::bigint)) where user_id=$1",
        [uid, Date.now() - 125000],
      );
      mock.mockClear();
      closed = true;
      await clutchTick(database, uid, signal);
      expect(mock.mock.calls.some(([url]) => String(url).includes('/v2/trades'))).toBe(false);
      await clutchTick(database, uid, signal);
      const comparison = (await ledger()).comparison!;
      expect(comparison).toMatchObject({ paired: 1, ai: 4.9, smart: 4.9, both: 4.9, forecasts: 1 });
      expect(comparison.brier).toBeCloseTo((1 - alert.probability) ** 2);
      expect(comparison.execution).toBeCloseTo(0.25);
      expect(
        (await ledger()).totals.every((v) => v.closed === 1 && v.cash === 1004.9 && v.net === 4.9),
      ).toBe(true);
      await service.clutchBatch(account, { sampled: Date.now(), alerts: [{ ...alert, id: 72 }] });
      await clutchTick(database, uid, signal);
      expect(await ledger()).toMatchObject({ matched: 3, gaps: 1 });
      await database.pool.query(
        "update core.onboarding_state set polymarket_paper_state=jsonb_set(polymarket_paper_state,'{state,real,requestedAt}','123') where user_id=$1",
        [uid],
      );
      expect((await service.clutchBatch(account, base)).accepted).toBe(false);
      mock.mockClear();
      await clutchTick(database, uid, signal);
      expect(mock).not.toHaveBeenCalled();
    } finally {
      mock.mockRestore();
    }
  });

  it('keeps the lightweight ranking in sync through settlement, repricing, reclassification and session reset', async () => {
    const owner = await organizationFor('incremental-ranking');
    const uid = owner.userId;
    const a = wallet(1),
      b = wallet(2);
    const roster = [
      { wallet: a, groups: ['global'] },
      { wallet: b, groups: ['btc5m'] },
    ];
    const create = () =>
      database.pool.query(
        `insert into integration.polymarket_trial(user_id,roster,created_at)
      values ($1,$2,now()-interval '1 day')`,
        [uid, JSON.stringify(roster)],
      );
    await service.paperState(owner, {
      revision: 0,
      state: {
        settings: {
          paperUniverse: 2,
          paperCapital: 1000,
          stake: 5,
          minOdd: 1.15,
          maxOdd: 3.5,
          maxOddDrop: 0.15,
          autoSell999: 1,
          minExitPrice: 0,
          maxOpen: 0,
          maxExposure: 0,
        },
        startedAt: Date.now() - 10000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await create();
    const now = Date.now() - 2000;
    const record = {
      wallet: a,
      token: '77',
      name: 'Perfil',
      category: 'Bitcoin',
      slug: '',
      market: 'A vs B',
      side: 'A',
      signal: now - 1700,
      at: now,
      odd: 1.87,
      price: 0.54,
      stake: 5.011,
      entryFee: 0.044,
      fees: 0.044,
      exitQuote: { at: now, proceeds: 4.101 },
      start: '2026-12-10T02:30:00Z',
    };
    const insert = (w: string, data: object) =>
      database.pool.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
      values($1,$2,'77',$3,'open',now())`,
        [uid, w, JSON.stringify(data)],
      );
    await insert(a, record);
    const initial = trialReportSchema.parse(
      await service.trialReport(owner, { ranking: 'start', calendar: '1' }),
    );
    const revision = initial.transfer!.revision;
    expect(initial.valuation?.priced).toBe(1);
    expect(initial.latest).toHaveLength(0);
    expect(initial.days?.[0]?.day).toBe('2026-12-09');
    expect(initial.results[0]!.cash).toBeCloseTo(994.945, 8);
    await insert(b, {
      ...record,
      wallet: b,
      slug: 'btc-updown-5m-1790900000',
      category: 'Bitcoin · 5 min',
    });
    const unchanged = await service.trialReport(owner, {
      ranking: 'finish',
      calendar: '1',
      revision,
    });
    expect(unchanged.results).toHaveLength(1);
    const subset = await service.trialReport(owner, {
      ranking: 'finish',
      calendar: '1',
      category: 'Bitcoin · 5 min',
      revision,
    });
    expect(subset.results).toHaveLength(2);
    expect(subset.days?.[0]?.entries).toBe(2);
    expect(subset.results.every((r) => r.btc === 1)).toBe(true);
    await database.pool.query(
      `update integration.polymarket_trial_pick set stage='closed',settled_at=now(),
       data=data||'{"fees":0.059,"pnl":4.93,"received":10}'::jsonb where user_id=$1 and wallet=$2`,
      [uid, a],
    );
    const fresh = trialReportSchema.parse(
      await service.trialReport(owner, { ranking: 'refresh', revision, calendar: '1' }),
    );
    expect(fresh.transfer?.patch?.base).toBe(revision);
    expect(fresh.results.find((r) => r.wallet === a)).toMatchObject({
      closed: 1,
      open: 0,
      fees: 0.059,
      net: 4.93,
    });
    expect(fresh.valuation?.priced).toBe(1);
    expect(fresh.curve?.[0]?.net).toBe(4.93);
    const same = await service.trialReport(owner, {
      ranking: 'refresh',
      revision: fresh.transfer!.revision,
      calendar: '1',
    });
    expect(same.results).toEqual([]);
    expect(same.members).toEqual([]);
    await database.pool.query(
      'delete from integration.polymarket_trial_pick where user_id=$1 and wallet=$2',
      [uid, b],
    );
    const reverted = await service.trialReport(owner, { ranking: 'refresh' });
    expect(reverted.results).toHaveLength(1);
    expect(reverted.categories?.[0]?.category).toBe('Bitcoin');
    const facts = await database.pool.query(
      `(select * from integration.trial_pick_fields where user_id=$1
       except all select * from integration.trial_pick_fact where user_id=$1)
       union all (select * from integration.trial_pick_fact where user_id=$1
       except all select * from integration.trial_pick_fields where user_id=$1)`,
      [uid],
    );
    expect(facts.rowCount).toBe(0);
    await database.pool.query('delete from integration.polymarket_trial where user_id=$1', [uid]);
    await create();
    const restarted = await service.trialReport(owner, {
      ranking: 'finish',
      revision,
      calendar: '1',
    });
    expect(restarted.results).toEqual([]);
    expect(restarted.transfer?.revision).not.toBe(revision);
  });

  it('recovers exact closed market evidence without editing the original execution or moving queued money', async () => {
    const account = await organizationFor('market-evidence'),
      uid = account.userId;
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(account, {
      revision: 0,
      state: {
        settings,
        startedAt: Date.now() - 100000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      `insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,now()-interval '10 minutes')`,
      [uid, JSON.stringify([{ wallet: wallet(1), userName: 'T', groups: ['global'] }])],
    );
    const original = {
      signal: Date.now() - 90000,
      category: 'Dota',
      market: 'A vs B',
      side: 'A',
      slug: '',
      price: 0.5,
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
      odd: 2,
      received: 10,
      pnl: 4.9,
    };
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
      values($1,$2,'100',$3,'closed',now()-interval '80 seconds',now()-interval '50 seconds'),
      ($1,$2,'200',$4,'queue',null,null)`,
      [
        uid,
        wallet(1),
        JSON.stringify(original),
        JSON.stringify({ signal: Date.now() - 1000, category: 'Dota' }),
      ],
    );
    const cursor = {};
    const read = vi.fn(async () => [
      { clobTokenIds: '["100","101"]', events: [{ slug: 'series-1' }] },
    ]);
    const run = () =>
      recoverTrialMarkets(database, uid, cursor, new AbortController().signal, read);
    await run();
    await run();
    await run();
    expect(read).toHaveBeenCalledTimes(1);
    const row = (
      await database.pool.query(
        "select data-'auditMarket'-'schedule'-'scheduleChecked' original,data#>>'{auditMarket,event}' event,data->>'schedule' schedule from integration.polymarket_trial_pick where user_id=$1 and token='100'",
        [uid],
      )
    ).rows[0];
    expect(row).toEqual({ original, event: 'series-1', schedule: 'pending' });
    const report = trialReportSchema.parse(
      await service.trialReport(account, { validation: '1' }),
    ).validation!;
    expect(report).toMatchObject({
      scopeQueued: 1,
      queueStake: 5,
      totals: { net: 4.9, closed: 1, unlinked: 0, inferred: 1, exposure: 0 },
    });
    expect(report.scenarios.find((s) => s.name === 'event')?.missing).toBe(1);
    const filtered = (await service.trialReport(account, { validation: '1', category: 'Tênis' }))
      .validation!;
    expect(filtered).toMatchObject({ scopeQueued: 0, queueStake: 0, queued: 1 });
  });

  async function seedTrialRun(key: string) {
    const account = await organizationFor(key),
      uid = account.userId;
    const roster = [{ wallet: wallet(9), userName: 'C', groups: ['global'] }];
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    const midnight = Math.floor((Date.now() - 10800000) / 86400000) * 86400000 + 10800000;
    await service.paperState(account, {
      revision: 0,
      state: {
        settings,
        startedAt: midnight - 86400000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,to_timestamp($3::float8/1000))',
      [uid, JSON.stringify(roster), midnight - 86400000],
    );

    return { account, uid, roster, midnight };
  }

  it('compares all test entries for one profile by category and game date independently of pagination', async () => {
    const { account, uid } = await seedTrialRun('profile-pairs');
    const at = Date.parse('2026-12-02T16:00:00Z');
    const base = {
      wallet: wallet(9),
      name: 'C',
      market: 'A vs B',
      side: 'A',
      category: 'Basquete',
      at,
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
      odd: 2,
      price: 0.5,
    };
    const entries = Array.from({ length: 52 }, (_, i) => ({
      ...base,
      token: String(i + 1),
      signal: at - 100 - i,
      cycle: 1,
      ...(i < 51 ? { start: '2026-12-03T02:59:59Z' } : {}),
    }));
    const rows = [
      ...entries,
      {
        ...entries[0],
        cycle: 2,
        start: '2026-12-03T03:00:00Z',
        settled: at + 500,
        pnl: 4.9,
        received: 10,
      },
      { ...entries[1], token: '60', category: 'Tênis' },
      { ...entries[2], token: '61', wallet: wallet(8) },
      { ...entries[3], token: '62', start: '2026-12-02T02:59:59Z' },
    ];
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,cycle,data,stage,opened_at,settled_at)
       select $1,x->>'wallet',x->>'token',(x->>'cycle')::int,x,case when x?'settled' then 'closed' else 'open' end,
       to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000) from jsonb_array_elements($2::jsonb)x`,
      [uid, JSON.stringify(rows)],
    );
    const query = {
      pairing: '1',
      wallet: base.wallet,
      category: base.category,
      pairFrom: '2026-12-02',
      pairTo: '2026-12-02',
    } as const;
    const result = trialReportSchema.parse(
      await service.trialReport(account, { ...query, page: 2 }),
    );
    expect(result.pairing).toMatchObject({
      wallet: base.wallet,
      category: base.category,
      limited: false,
    });
    expect(result.matched).toBe(52);
    expect(result.latest).toHaveLength(52);
    expect(result.latest.find((e) => e.token === '1')?.repeatedSignal).toBe(true);
    expect(result.latest.find((e) => e.token === '52')?.start).toBeUndefined();
    expect(
      result.latest.every((e) => e.category === base.category && e.wallet === base.wallet),
    ).toBe(true);
    expect((await service.trialReport(account, { ...query, pairTo: '2026-12-03' })).matched).toBe(
      53,
    );
    expect((await service.trialReport(account, { pairing: '1' })).latest).toHaveLength(0);
  });

  it('repairs exact open and closed schedules and reconciles amounts across BRT midnight', async () => {
    const { account, uid } = await seedTrialRun('calendar-repair');
    const opened = '2026-11-30T19:00:00Z',
      start = '2026-12-02T00:00:00.000Z';
    const base = {
      wallet: wallet(9),
      name: 'C',
      market: 'A vs B',
      side: 'A',
      category: 'Outros mercados',
      slug: '',
      signal: Date.parse(opened) - 100,
      price: 0.5,
      odd: 2,
      at: Date.parse(opened),
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
    };
    const closed = {
      ...base,
      token: '100',
      settled: Date.parse('2026-12-02T04:00:00Z'),
      received: 10,
      pnl: 4.9,
    };
    const rows = [
      closed,
      ...['200', '300', '400', '500', '600'].map((token) => ({ ...base, token })),
    ];
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
      select $1,x->>'wallet',x->>'token',x,case when x?'settled' then 'closed' else 'open' end,
      to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000) from jsonb_array_elements($2::jsonb)x`,
      [uid, JSON.stringify(rows)],
    );
    await database.pool.query(
      `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_at,signal_id,stage,detail)
      values ($1,$2,'100',$3,'id','entered',$4)`,
      [uid, base.wallet, base.signal, JSON.stringify(base)],
    );
    const before = await service.trialReport(account, { calendar: '1' });
    const read = vi.fn(async () => {
      // A correction saved while Gamma is in flight must win at commit.
      await database.pool.query(
        `update integration.polymarket_trial_pick set data=data||'{"start":"2026-12-04T17:00:00Z"}'::jsonb where user_id=$1 and token='600'`,
        [uid],
      );
      return [
        { clobTokenIds: '["100","101"]', events: [{ slug: 'cs2-a-b', startTime: start }] },
        { clobTokenIds: '["200","201"]', eventStartTime: start },
        {
          clobTokenIds: '["300","301"]',
          events: [{ slug: 'what-price-will-bitcoin-hit-in-december-2026' }],
        },
        { clobTokenIds: '["400","401"]', gameStartTime: start, eventStartTime: opened },
        { clobTokenIds: '["600","601"]', eventStartTime: start },
      ];
    });
    const run = () => recoverTrialMarkets(database, uid, {}, new AbortController().signal, read);
    await run();
    await run();
    expect(read).toHaveBeenCalledTimes(1);
    const report = async (period: { day?: string; month?: string; category?: string }) =>
      trialReportSchema.parse(await service.trialReport(account, { calendar: '1', ...period }));
    const dec = await report({ month: '2026-12' });
    expect(dec.bank).toEqual(before.bank);
    expect(dec.results[0]).toMatchObject({ open: 5, closed: 1, net: 4.9 });
    expect(dec.results[0]?.fees).toBeCloseTo(0.6);
    expect(dec.curve).toEqual([{ at: Date.parse(start), net: 4.9, closed: 1 }]);
    expect(dec.days).toMatchObject([
      { day: '2026-11-30', entries: 3, fallback: 3 },
      {
        day: '2026-12-01',
        entries: 2,
        closed: 1,
        fees: 0.2,
        net: 4.9,
        otherMonths: [{ month: '2026-11', entries: 2 }],
      },
      { day: '2026-12-04', entries: 1 },
    ]);
    expect(dec.scheduleCounts).toMatchObject({ confirmed: 3, pending: 0 });
    expect(dec.latest.find((p) => p.token === '600')?.start).toBe('2026-12-04T17:00:00Z');
    const nov = await report({ day: '2026-11-30' });
    expect(nov.scheduleCounts).toEqual({
      period: '2026-11-30',
      confirmed: 0,
      flexible: 1,
      conflict: 1,
      unavailable: 1,
      pending: 0,
    });
    const filtered = await report({ day: '2026-12-01', category: 'Counter-Strike 2' });
    expect(filtered.latest).toMatchObject([{ token: '100', start, schedule: 'event', pnl: 4.9 }]);
    expect(
      (await service.trialReport(account, { stage: 'entered', category: 'Counter-Strike 2' }))
        .matched,
    ).toBe(1);
    expect((await report({ day: '2026-12-02' })).matched).toBe(0);
    await tenant.withOrganizationTransaction(account, async (client) => {
      let reviewed = false;
      await scanTrial(client, uid, 0, Date.now() + 1000, (item, traded) => {
        if (item.token !== '100') return;
        reviewed = true;
        expect(item.start).toBe(start);
        expect(traded.start).toBeUndefined();
        expect(traded.category).toBe('Outros mercados');
      });
      expect(reviewed).toBe(true);
    });
  });

  it('reviews one session, retries a requested token first and preserves a simultaneous manual correction', async () => {
    const { account, uid } = await seedTrialRun('schedule-editor');
    const at = Date.parse('2026-12-01T01:00:00Z');
    const entry = {
      at,
      wallet: wallet(9),
      name: 'Athlete',
      market: 'A vs B',
      side: 'A',
      category: 'Outros mercados',
      price: 0.5,
      slug: '',
      signal: at - 100,
      stake: 5,
      odd: 2,
      fees: 0.1,
      entryFee: 0.1,
      schedule: 'conflict',
      scheduleChecked: Date.now(),
    };
    const picks = [
      { ...entry, token: '110', pnl: 4.9, received: 10, settled: at + 5000 },
      { ...entry, token: '120' },
      {
        ...entry,
        token: '130',
        schedule: 'game',
        start: '2026-12-01T19:30:00Z',
        slug: 'cdr-and-cdt-2026-12-17',
      },
    ];
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
      select $1,x->>'wallet',x->>'token',x,case when x?'settled' then 'closed' else 'open' end,
      to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000) from jsonb_array_elements($2::jsonb)x`,
      [uid, JSON.stringify(picks)],
    );
    await database.pool.query(
      `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_at,signal_id,stage,detail)
    values ($1,$2,'130',$3,'test','entered',$4)`,
      [uid, entry.wallet, entry.signal, JSON.stringify(picks[2])],
    );
    const query = { calendar: '1' as const, month: '2026-11' };
    const get = async () =>
      trialReportSchema.parse(await service.trialReport(account, { ...query, review: 'conflict' }));
    const before = await service.trialReport(account, query);
    const list = await get();
    expect(list.matched).toBe(2);
    expect(list.latest.map((x) => x.token)).toEqual(['110', '120']);
    expect(
      (await service.trialReport(account, { ...query, review: 'conflict', category: 'Futebol' }))
        .matched,
    ).toBe(0);
    const change = trialScheduleEditSchema.parse({
      token: '110',
      wallet: entry.wallet,
      at,
      started: list.started,
      correction: 'refresh',
    });
    const edit = (patch: Partial<typeof change>) =>
      service.editTrialSchedule(account, { ...change, ...patch });
    for (const correction of [
      '2026-12-02T18:00:00Z',
      '2026-02-30T18:00:00-03:00',
      '0000-12-02T18:00:00-03:00',
      '2100-12-02T18:00:00-03:00',
    ]) {
      expect(trialScheduleEditSchema.safeParse({ ...change, correction }).success).toBe(false);
    }
    expect(await edit({ wallet: wallet(8) })).toEqual({ result: 'stale' });
    expect(await edit({ started: '2020-01-01T00:00:00.000Z' })).toEqual({ result: 'stale' });
    expect(await edit({ token: '130' })).toEqual({ result: 'stale' });
    expect(await edit({})).toEqual({ result: 'queued' });
    expect(await edit({})).toEqual({ result: 'stale' });
    expect(await edit({ token: '120' })).toEqual({ result: 'queued' });
    const read = vi.fn(async (url: string) => {
      expect(new URL(url).searchParams.getAll('clob_token_ids')).toEqual(['110', '120']);
      expect(await edit({ correction: '2026-12-02T21:00:00-03:00' })).toEqual({ result: 'saved' });
      return ['110', '120'].map((token) => ({
        clobTokenIds: JSON.stringify([token, token + '1']),
        eventStartTime: '2026-12-04T08:00:00Z',
      }));
    });
    await recoverTrialMarkets(database, uid, { after: '999' }, new AbortController().signal, read);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await get()).matched).toBe(0);
    expect(await edit({ correction: '2026-12-01T01:00:00-03:00' })).toEqual({ result: 'stale' });
    const dec = trialReportSchema.parse(
      await service.trialReport(account, { calendar: '1', month: '2026-12' }),
    );
    expect(dec.latest).toMatchObject([
      { token: '110', start: '2026-12-03T00:00:00.000Z', schedule: 'manual' },
      { token: '120', schedule: 'market' },
      { token: '130', category: 'Futebol', start: '2026-12-01T19:30:00Z' },
    ]);
    expect(dec.days?.find((d) => d.day === '2026-12-02')).toMatchObject({
      closed: 1,
      net: 4.9,
      fees: 0.1,
    });
    // Regrouping by sport changes floating point summation order.
    const original = before.results[0]!;
    expect(dec.results).toEqual([
      {
        ...original,
        cash: expect.closeTo(original.cash, 9),
        fees: expect.closeTo(original.fees, 9),
        delaySum: expect.closeTo(original.delaySum!, 9),
      },
    ]);
    expect(dec.bank).toEqual({
      ...before.bank,
      free: expect.closeTo(before.bank!.free, 9),
      min: expect.closeTo(before.bank!.min, 9),
    });
    const totals = await database.pool.query(
      `select sum(stake)=15 stake,sum(fees)=0.3 fees,sum(pnl)=4.9 net from integration.trial_pick_fact where user_id=$1`,
      [uid],
    );
    expect(totals.rows[0]).toEqual({ stake: true, fees: true, net: true });
    expect(
      (await service.trialReport(account, { stage: 'entered', category: 'Futebol' })).matched,
    ).toBe(1);
    expect(
      (await service.trialReport(account, { calendar: '1', month: '2026-12', category: 'Futebol' }))
        .matched,
    ).toBe(1);
  });

  it('retries a failed schedule separately and refuses to patch a new session with the old response', async () => {
    const { account, uid } = await seedTrialRun('schedule-retry');
    const data = {
      wallet: wallet(9),
      name: 'C',
      market: 'A vs B',
      side: 'A',
      category: 'Futebol',
      slug: '',
      signal: Date.now() - 3000,
      at: Date.now() - 2000,
      price: 0.5,
      odd: 2,
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
    };
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
      values($1,$2,'30',$3,'open',now())`,
      [uid, data.wallet, JSON.stringify(data)],
    );
    const run = (read: () => Promise<unknown>) =>
      recoverTrialMarkets(database, uid, {}, new AbortController().signal, read);
    await expect(
      run(async () => {
        throw new Error('unavailable');
      }),
    ).rejects.toThrow('TRIAL_MARKET_UNAVAILABLE');
    const report = async () => (await service.trialReport(account, { stage: 'open' })).latest[0];
    expect(await report()).toMatchObject({ schedule: 'unavailable' });
    const retry = vi.fn(async () => {
      await database.pool.query(
        `update integration.polymarket_trial set created_at=created_at+interval '1 second' where user_id=$1`,
        [uid],
      );
      return [{ clobTokenIds: '["30","31"]', gameStartTime: '2026-12-21T12:00:00Z' }];
    });
    await run(retry);
    expect(retry).not.toHaveBeenCalled();
    await database.pool.query(
      `update integration.polymarket_trial_pick set data=data-'scheduleChecked' where user_id=$1`,
      [uid],
    );
    await run(retry);
    expect(retry).toHaveBeenCalledTimes(1);
    expect((await report())?.start).toBeUndefined();
  });

  it.each(['heartbeat', 'roster', 'reset', 'settings'])(
    'publishes only the same run after a concurrent %s during scoring',
    async (change) => {
      const { uid } = await seedTrialRun('concurrent-' + change);
      // Hold the first pick scan until the worker has taken its session snapshot.
      const other = await database.pool.connect();
      let capture: ReturnType<typeof captureTrialGroup> | undefined;
      try {
        await other.query('begin');
        await other.query('lock table integration.polymarket_trial_pick in access exclusive mode');
        capture = captureTrialGroup(database, uid);
        await expect
          .poll(
            async () =>
              (
                await other.query(
                  "select count(*)::int n from pg_locks where relation='integration.polymarket_trial_pick'::regclass and not granted and mode='AccessShareLock'",
                )
              ).rows[0].n,
          )
          .toBe(1);
        await other.query(
          "update integration.polymarket_trial set heartbeat=clock_timestamp(), created_at=created_at + case when $2='reset' then interval '1 microsecond' else interval '0' end, roster=case when $2='roster' then roster || roster else roster end where user_id=$1",
          [uid, change],
        );
        if (change === 'settings')
          await other.query(
            "update core.onboarding_state set polymarket_paper_state=jsonb_set(polymarket_paper_state,'{state,settings,stake}','8') where user_id=$1",
            [uid],
          );
        await other.query('commit');
        const result = await capture;
        const stored = await database.pool.query(
          'select snapshot from integration.polymarket_trial_cohort where user_id=$1',
          [uid],
        );
        if (change === 'heartbeat') {
          expect(result?.roster).toBe(1);
          expect(stored.rows).toEqual([{ snapshot: result }]);
        } else {
          expect(result).toBeUndefined();
          expect(stored.rowCount).toBe(0);
        }
      } finally {
        await other.query('rollback');
        other.release();
        await capture;
      }
    },
  );

  it('keeps a single daily cohort when two workers publish together', async () => {
    const { uid } = await seedTrialRun('duel');
    const results = await Promise.all([
      captureTrialGroup(database, uid),
      captureTrialGroup(database, uid),
    ]);
    const published = results.filter(Boolean);
    expect(published).toHaveLength(1);
    const stored = await database.pool.query(
      'select snapshot from integration.polymarket_trial_cohort where user_id=$1',
      [uid],
    );
    expect(stored.rows).toEqual([{ snapshot: published[0] }]);
  });

  it('includes missed and recovered selections in their hourly summaries only', async () => {
    const { uid, midnight, roster } = await seedTrialRun('hourly');
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 17,
      siteUrl: 'https://example.test',
    };
    async function digest(hour: number) {
      const end = midnight + hour * 3600000,
        prior = end - 300000;
      await database.pool.query(
        'update integration.polymarket_trial set last_report=$2 where user_id=$1',
        [uid, prior],
      );
      await sendTrialReports(database, config, prior, midnight - 86400000, end, 0, 1000, 1);
      return (
        await database.pool.query(
          "select message_text from integration.polymarket_paper_telegram_delivery where user_id=$1 and trial_window=$2 and event_kind='hourly'",
          [uid, end],
        )
      ).rows
        .map((r) => r.message_text)
        .join(' ');
    }
    expect(await digest(1)).toContain('Seleção diária em atraso');
    await captureTrialGroup(database, uid);
    await database.pool.query(
      "update integration.polymarket_trial_cohort set snapshot=jsonb_set(snapshot,'{captured}',to_jsonb($2::bigint)) where user_id=$1",
      [uid, midnight + 5400000],
    );
    const member = roster[0]!.wallet;
    await database.pool.query(
      `update integration.polymarket_trial_cohort set snapshot=snapshot ||
        jsonb_build_object('selected',jsonb_build_array($2::text),'old',jsonb_build_array($2::text)) where user_id=$1`,
      [uid, member],
    );
    const at = midnight + 5500000;
    const closed = {
      wallet: member,
      token: 'hourly-test',
      signal: at - 1000,
      at,
      settled: at + 1000,
      name: 'Teste',
      market: 'Evento',
      side: 'A',
      category: 'Futebol',
      slug: 'evento',
      price: 0.5,
      odd: 2,
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
      received: 10,
      pnl: 4.9,
      lab: { credits: [{ at: at + 1000, gross: 9, shares: 10, fee: 0, kind: 'Resolução' }] },
    };
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
        values($1,$2,$3,$4,'closed',to_timestamp($5::float8/1000),to_timestamp($6::float8/1000))`,
      [uid, member, closed.token, JSON.stringify(closed), at, closed.settled],
    );
    const second = await digest(2);
    expect(second).toContain('Seleção diária recuperada às 01:30 BRT');
    expect(second).toContain('1 com divergência · 0 sem dados suficientes');
    const third = await digest(3);
    expect(third).not.toContain('Seleção diária');
    expect(third).not.toContain('confira as liquidações');
  });

  it('freezes only pre-cut results and never mixes cohorts or Telegram history across users', async () => {
    const { account, uid, roster, midnight } = await seedTrialRun('cohort');
    await database.pool.query(
      `insert into integration.polymarket_trial_pick (user_id,wallet,token,data,stage,opened_at,settled_at)
 select $1,$2,i::text,jsonb_build_object('category','Dota','market','A vs B','name','C','side','A','signal',$3::bigint-60000,'price',0.5,'stake',5,'entryFee',0.1,'fees',0.1,'odd',2,'received',10,'pnl',4.9,'slug','event-'||i),
 'closed',to_timestamp(($3::bigint-60000)/1000),to_timestamp(($3::bigint-50000)/1000) from generate_series(1,20)i`,
      [uid, roster[0]!.wallet, midnight],
    );
    const group = await captureTrialGroup(database, uid);
    expect(group?.selected).toEqual([roster[0]!.wallet]);
    expect(group?.rules).not.toHaveProperty('telegramChatId');
    expect(await captureTrialGroup(database, uid)).toBeUndefined();
    const report = trialReportSchema.parse(await service.trialReport(account, { validation: '1' }));
    expect(report.validation?.totals).toMatchObject({ closed: 20, open: 0, mismatch: 0 });
    expect(report.validation?.dates).toHaveLength(1);
    expect(report.selection?.latest).toEqual({
      date: report.validation!.dates[0],
      captured: group!.captured,
      current: 1,
      previous: 1,
    });
    expect((await service.trialReport(account, {})).selection?.latest).toEqual(
      report.selection?.latest,
    );
    expect((await service.trialReport(account, { health: '1' })).selection?.latest).toEqual(
      report.selection?.latest,
    );
    const date = report.validation!.dates[0]!;
    const compare = () => service.trialReport(account, { validation: '1', freeze: date });
    expect((await compare()).validation?.forward[0]?.entries).toBe(0);
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
 select $1,$2,i::text,jsonb_build_object('name','C','signal',case when i=22 then $3::bigint else $3::bigint-150000 end,'market','New','side','A','category','Dota','stake',5,'entryFee',0.1,'fees',0.1,'odd',2,'price',0.5,'slug','another-event'),
 'open',clock_timestamp() from generate_series(21,22)i`,
      [uid, roster[0]!.wallet, group!.captured],
    );
    const updated = trialReportSchema.parse(await compare()).validation!;
    expect(updated.group).toEqual(group);
    expect(updated.excluded).toBe(1);
    expect(updated.windowGaps).toBe(0);
    await database.pool.query(
      'update integration.polymarket_trial set missed_windows=missed_windows+2 where user_id=$1',
      [uid],
    );
    expect((await compare()).validation?.windowGaps).toBe(2);
    for (const name of ['top20', 'previous']) {
      expect(updated.scenarios.find((s) => s.name === name)?.reconciliation).toMatchObject({
        incomplete: 1,
        divergent: 0,
        expected: null,
        active: [roster[0]!.wallet],
      });
    }
    expect(updated.totals.open).toBe(1);
    expect(updated.forward[0]).toMatchObject({ entries: 1, closed: 0 });
    // Later evidence helps the audit without changing the earlier decision.
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
    select user_id,$2,token,data-'slug',stage,opened_at-interval '2 milliseconds'
    from integration.polymarket_trial_pick where user_id=$1 and token='1'`,
      [uid, wallet(7)],
    );
    const linked = (await service.trialReport(account, { validation: '1' })).validation!;
    expect(linked.totals.inferred).toBe(1);
    expect(linked.scenarios.find((r) => r.name === 'event')?.missing).toBe(1);
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
    select user_id,$2,token,data||'{"slug":"conflict"}'::jsonb,stage,opened_at
    from integration.polymarket_trial_pick where user_id=$1 and wallet=$3 and token='1'`,
      [uid, wallet(8), wallet(9)],
    );
    const ambiguous = (await service.trialReport(account, { validation: '1' })).validation!;
    expect(ambiguous.totals.inferred).toBe(0);
    expect(ambiguous.totals.unlinked).toBe(1);
    expect((await compare()).validation?.group).toEqual(group);
    expect(
      (await service.trialReport(otherContext, { validation: '1', freeze: date })).validation,
    ).toBeUndefined();
  });

  it('freezes the same exclusive disciplines that are replayed without replacing the original groups', async () => {
    const account = await organizationFor('disciplines');
    const uid = account.userId;
    const midnight = Math.floor((Date.now() - 10800000) / 86400000) * 86400000 + 10800000;
    const startedAt = midnight - 86400000;
    const settings = {
      paperUniverse: 2,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(account, {
      revision: 0,
      state: { settings, startedAt, entries: [], real: { entries: [], requestedAt: null } },
    });
    const roster = [wallet(1), wallet(2)].map((w) => ({ wallet: w, groups: ['global'] }));
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,to_timestamp($3::float8/1000))',
      [uid, JSON.stringify(roster), startedAt],
    );
    const markets = [
      [
        wallet(1),
        'Basquete',
        'nba-final',
        'Will Boston win the 2027 NBA Finals?',
        'Mercados futuros',
      ],
      [wallet(2), 'Outros mercados', 'eth-updown', 'Ethereum Up or Down', 'Outras criptos'],
    ] as const;
    for (const [w, category, slug, market] of markets) {
      const pick = {
        market,
        category,
        price: 0.5,
        stake: 5,
        entryFee: 0.1,
        fees: 0.1,
        odd: 2,
        signal: midnight - 60000,
        side: 'A',
        received: 10,
        pnl: 4.9,
      };
      await database.pool.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
         select $1,$2,i::text,$3::jsonb || jsonb_build_object('slug',$4::text||'-'||i),
          'closed',to_timestamp(($5::bigint-60000)/1000),to_timestamp(($5::bigint-50000)/1000)
         from generate_series(1,20)i`,
        [uid, w, JSON.stringify(pick), slug, midnight],
      );
    }
    const group = (await captureTrialGroup(database, uid))!;
    expect(group.disciplineVersion).toBe(2);
    // Publication rounds up to the next millisecond. On fast databases a
    // subsequent clock_timestamp() can still be just before the published cut.
    // Exercise the inclusive boundary for both disciplines on the same instant.
    for (const [w, category, slug, market, classified] of markets) {
      expect(group.specialists).toContainEqual({ category, wallets: [w] });
      expect(group.specialistsByDiscipline).toContainEqual({ category: classified, wallets: [w] });
      await database.pool.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
         values($1,$2,'21',$3::jsonb,'open',to_timestamp($4::float8/1000))`,
        [
          uid,
          w,
          JSON.stringify({
            category,
            slug: slug + '-21',
            market,
            side: 'A',
            signal: group.captured,
            stake: 5,
            entryFee: 0.1,
            fees: 0.1,
            price: 0.5,
            odd: 2,
          }),
          group.captured,
        ],
      );
    }
    // The report uses the database clock as its upper bound.
    await expect
      .poll(async () => {
        const { rows } = await database.pool.query<{ ready: boolean }>(
          'select now() >= to_timestamp($1::float8/1000) as ready',
          [group.captured],
        );
        return rows[0]?.ready;
      })
      .toBe(true);
    const freeze = new Date(midnight).toISOString().slice(0, 10);
    const result = trialReportSchema.parse(
      await service.trialReport(account, { specialties: '1', freeze }),
    ).specialties!;
    expect(result.legacyLists).toBe(false);
    expect(result.categories).toHaveLength(2);
    for (const [w, , , , category] of markets) {
      const c = result.categories.find((item) => item.category === category)!;
      expect(c.duel?.specialists).toMatchObject({ members: 1, entries: 1 });
      expect(c.duel?.general).toMatchObject({ members: 2, entries: 1 });
      expect(result.rows.find((item) => item.wallet === w)?.cells[0]).toMatchObject({
        category,
        specialist: true,
      });
    }
    expect(
      (await service.trialReport(account, { validation: '1', freeze })).validation?.group,
    ).toEqual(group);
  });

  it('matches the audit cursor across batches and respects token conflicts, owner and evidence time', async () => {
    const uid = (await organizationFor('compact')).userId;
    const outsider = (await organizationFor('other-history')).userId;
    const now = Date.now(),
      start = now - 200000,
      round = Math.floor((now - 210000) / 1000);
    const client = await database.pool.connect();
    try {
      await client.query('begin isolation level repeatable read');
      await client.query(
        `insert into integration.polymarket_trial(user_id,roster) values($1,'[{}]'),($2,'[{}]')`,
        [uid, outsider],
      );
      const data = {
        category: 'Outros mercados',
        name: 'Sample',
        market: 'Spread: Team A (-1.5)',
        side: 'Yes',
        signal: start - 500,
        stake: 5,
        entryFee: 0.12,
        fees: 0.15,
        price: 0.5,
        odd: 2,
        pnl: -1.15,
        received: 4,
        start: '2026-12-10T23:00:00Z',
      };
      await client.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,stage,opened_at,settled_at,data)
       select $1, $2, i::text, 'closed', to_timestamp(($3::float8+i)/1000),to_timestamp(($3::float8+i+5000)/1000),
       $4::jsonb || jsonb_build_object('slug','efl-abc-xyz-2026-12-10','lab',jsonb_build_object('leader',repeat('q',3000))) from generate_series(1,750)i`,
        [uid, wallet(1), start, JSON.stringify(data)],
      );
      const btc = 'btc-updown-5m-' + round;
      const extras = [
        [uid, 2, '1', {}],
        [uid, 2, '2', { auditMarket: { observed: now - 1, event: 'conflict' } }],
        [uid, 2, '751', { auditMarket: { observed: now + 1, event: btc } }],
        [
          uid,
          2,
          '752',
          { auditMarket: { observed: now, event: btc }, exitQuote: { at: now, proceeds: 4.2 } },
        ],
        [uid, 2, '753', {}],
        [outsider, 3, '753', { slug: btc }],
        [uid, 2, '754', { slug: btc }],
      ] as const;
      for (const [owner, w, token, extra] of extras) {
        await client.query(
          `insert into integration.polymarket_trial_pick(user_id,wallet,token,stage,opened_at,data)
         values($1,$2,$3,'open',to_timestamp($4::float8/1000),$5)`,
          [
            owner,
            wallet(w),
            token,
            start + 6000,
            JSON.stringify({ ...data, pnl: undefined, ...extra }),
          ],
        );
      }
      const full = specialties({}, now),
        compact = specialties({}, now);
      await scanTrial(client, uid, 0, now + 1, full.push);
      await scanSpecialtySession(client, uid, now + 1, compact.push);
      const result = compact.finish();
      expect(result).toEqual(full.finish());
      expect(result.total).toMatchObject({
        closed: 750,
        open: 6,
        unlinked: 3,
        bitcoin: { known: 2, quoted: 1 },
      });
      expect(result.categories.find((c) => c.category === 'Futebol')?.stats.open).toBe(1);
      expect(result.categories.find((c) => c.category === 'Sem identificação')?.stats.open).toBe(3);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('preserves day seven with partial sales and separates late outcomes, extensions and book filters', async () => {
    const account = await organizationFor('sealed'),
      uid = account.userId;
    const day = 86400000,
      start = Date.now() - 9 * day,
      end = start + 7 * day;
    const date = new Date(start).toISOString().slice(0, 10);
    const member = wallet(6);
    const rules = {
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.2,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(account, {
      revision: 0,
      state: {
        settings: { ...rules, paperUniverse: 1 },
        startedAt: start - day,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    const { rows } = await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,to_timestamp($3::float8/1000)) returning md5(roster::text) id',
      [uid, JSON.stringify([{ wallet: member, userName: 'Teste' }]), start - day],
    );
    const group = {
      version: 1,
      start: start - day,
      cut: start,
      captured: start,
      gaps: 0,
      rules,
      roster: 1,
      rosterId: rows[0].id,
      origins: [{ wallet: member, groups: ['global'] }],
      selected: [member],
      old: [member],
      specialists: [{ category: 'Dota', wallets: [member] }],
    };
    await database.pool.query(
      'insert into integration.polymarket_trial_cohort(user_id,cutoff,snapshot) values($1,$2,$3)',
      [uid, date, JSON.stringify(group)],
    );
    const data = {
      category: 'Dota',
      market: 'A vs B',
      name: 'Teste',
      side: 'A',
      signal: start + 100,
      price: 0.5,
      stake: 5,
      entryFee: 0.1,
      fees: 0.3,
      odd: 2,
      received: 10,
      pnl: 4.7,
      slug: 'map1',
      lab: {
        bookAt: start + 200,
        seen: start + 110,
        snapshot: 'snap1',
        capacity: 1,
        credits: [
          { at: end - 10, shares: 2, fee: 0.05, gross: 2 },
          { at: end, shares: 8, fee: 0.15, gross: 8 },
        ],
      },
    };
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
    values ($1,$2,'1',$3,'closed',to_timestamp($4::float8/1000),to_timestamp($5::float8/1000)),
    ($1,$2,'2',$6,'open',to_timestamp($5::float8/1000),null)`,
      [
        uid,
        member,
        JSON.stringify(data),
        start + 300,
        end,
        JSON.stringify({
          ...data,
          lab: undefined,
          signal: end,
          fees: 0.1,
          received: 0,
          pnl: undefined,
        }),
      ],
    );
    const read = async (extra: { extend?: '1'; revised?: '1'; verified?: '1' } = {}) =>
      trialReportSchema.parse(
        await service.trialReport(account, { validation: '1', freeze: date, ...extra }),
      ).validation!;
    const first = await read();
    expect(first.totals).toMatchObject({ entries: 1, open: 1, closed: 0, partial: 2, net: 0 });
    expect(first.totals.openFees).toBeCloseTo(0.15);
    const audit = first.scenarios.find((s) => s.name === 'top20')!.reconciliation!;
    expect(audit).toMatchObject({
      checked: 1,
      divergent: 0,
      differences: [],
      expected: { cash: 994.9, net: 0, committed: 5.1 },
    });
    expect(audit.expected?.fees).toBeCloseTo(0.15);
    const revisedAudit = (await read({ revised: '1' })).scenarios.find(
      (s) => s.name === 'previous',
    )!.reconciliation!;
    expect(revisedAudit).toMatchObject({ checked: 1, differences: [], expected: { committed: 0 } });
    expect(revisedAudit.expected?.net).toBeCloseTo(4.7);
    expect(revisedAudit.expected?.fees).toBeCloseTo(0.3);
    // A later gap cannot be assigned to the historical interval without a checkpoint.
    await database.pool.query(
      'update integration.polymarket_trial set missed_windows=3 where user_id=$1',
      [uid],
    );
    expect((await read({ revised: '1' })).windowGaps).toBeNull();
    await database.pool.query(
      'insert into integration.polymarket_trial_cohort(user_id,cutoff,snapshot) values($1,$2::date+7,$3)',
      [uid, date, JSON.stringify({ ...group, captured: end, gaps: 1 })],
    );
    expect((await read()).windowGaps).toBe(1);
    expect(first.scenarios.find((r) => r.name === 'top20')).toMatchObject({
      cash: 994.9,
      closed: 0,
      net: 0,
    });
    expect(first.forward[0]).toMatchObject({ closed: 0, net: 0 });
    expect((await read({ revised: '1' })).totals).toMatchObject({
      entries: 1,
      closed: 1,
      net: 4.7,
    });
    const specialty = async (extra: { extend?: '1'; revised?: '1'; verified?: '1' } = {}) =>
      trialReportSchema.parse(
        await service.trialReport(account, { specialties: '1', freeze: date, ...extra }),
      ).specialties!;
    const fixed = await specialty();
    expect(fixed.legacyLists).toBe(true);
    expect(fixed.total).toMatchObject({ open: 1, closed: 0, net: 0, exposure: 5.1 });
    expect(fixed.total.fees).toBeCloseTo(0.15);
    expect(fixed.categories[0]?.duel?.specialists).toMatchObject({
      cash: 994.9,
      net: 0,
      entries: 1,
      closed: 0,
    });
    expect((await specialty({ revised: '1' })).total).toMatchObject({
      open: 0,
      closed: 1,
      net: 4.7,
    });
    const expanded = await specialty({ extend: '1', verified: '1' });
    expect(expanded.total).toMatchObject({ open: 1, closed: 1, net: 4.7 });
    expect(expanded.categories[0]?.duel?.general).toMatchObject({
      entries: 1,
      withoutBook: 1,
      rejected: 1,
    });
    expect(
      (await service.trialReport(otherContext, { specialties: '1', freeze: date })).specialties,
    ).toBeUndefined();
    const longer = await read({ extend: '1', verified: '1' });
    expect(longer.totals).toMatchObject({ entries: 2, closed: 1, net: 4.7 });
    expect(longer.scenarios.find((r) => r.name === 'top20')).toMatchObject({
      entries: 1,
      missing: 1,
      audit: { withoutBook: 1 },
    });
    expect((await read()).scenarios).toEqual(first.scenarios);
  });

  it('audits unfunded decisions, preserving the trial ledger and waiting for official payouts', async () => {
    const owner = await organizationFor('capital');
    const uid = owner.userId,
      address = wallet(333);
    const now = Math.floor(Date.now() / 1000);
    const settings = {
      paperUniverse: 1,
      paperCapital: 10,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(owner, {
      revision: 0,
      state: {
        settings,
        startedAt: (now - 60) * 1000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      "insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,now()-interval '1 minute')",
      [uid, JSON.stringify([{ wallet: address, userName: 'Perfil A', groups: ['bitcoin'] }])],
    );
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 13,
      siteUrl: 'https://example.test',
    };
    const ac = new AbortController();
    let resolved = false;
    const ids = ['101', '102'];
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v2/trades')
        return Response.json({
          pagination: { next_cursor: null },
          data: ids.map((token, i) => ({
            id: token,
            token_id: token,
            timestamp: now - 3 + i,
            size: 10,
            price: 0.5,
            title: 'Jogo ' + token,
            event_slug: 'match',
            proxy_wallet: address,
            side: 'BUY',
            outcome: 'YES',
          })),
        });
      if (url.pathname === '/markets')
        return Response.json(
          ids.map((token) => ({
            closed: resolved,
            clobTokenIds: JSON.stringify([token, token + '9']),
            feeSchedule: { rate: 0.04, exponent: 1 },
            resolutionStatus: resolved ? 'resolved' : null,
            outcomePrices: token === '101' ? '[0,1]' : '[1,0]',
          })),
        );
      if (url.pathname === '/books' && !resolved)
        return Response.json(
          ids.map((token) => ({
            asset_id: token,
            min_order_size: '1',
            asks: [{ price: '0.5', size: '100' }],
            bids: [],
          })),
        );
      throw Error('UNEXPECTED_REQUEST');
    });
    try {
      const read = async () =>
        trialReportSchema.parse(await service.trialReport(owner, { capital: '1', wallet: address }))
          .capital!;
      await trialTick(database, config, ac.signal);
      await trialTick(database, config, ac.signal);
      const baseline = await service.trialReport(owner, {});
      expect(baseline.results[0]).toMatchObject({ open: 1, cash: 4.9 });
      const first = await read();
      expect(first.accounts).toMatchObject([
        { cash: 4.9, committed: 5.1, missed: 1, documented: 1, eligible: 1, unique: 1 },
      ]);
      expect(first.detail).toMatchObject({
        observations: 2,
        declined: [{ market: 'Jogo 102', quote: { cash: 4.9, fees: 0.1, stake: 5 } }],
      });
      expect(first.detail!.scenarios[2]).toMatchObject({ open: 1, insufficient: 1 });
      expect(first.detail!.scenarios[3]).toMatchObject({ open: 2, fromDeclines: 1, net: 0 });
      await database.pool.query(
        "update integration.trial_capital_market set checked_at=now()-interval '2 minutes' where user_id=$1",
        [uid],
      );
      resolved = true;
      await resolveCapital(database, uid, ac.signal);
      // A same-millisecond JS cutoff can still precede the PostgreSQL
      // microsecond resolution. Wait for visibility without re-resolving.
      await expect.poll(async () => (await read()).detail!.scenarios[2]!.closed).toBe(1);
      const done = await read();
      expect(done.detail!.scenarios[2]).toMatchObject({ open: 0, closed: 1, net: -5.1 });
      expect(done.detail!.scenarios[3]).toMatchObject({
        open: 0,
        closed: 2,
        declinedNet: 4.9,
        declinedClosed: 1,
      });
      expect(done.detail!.scenarios[3]!.net).toBeCloseTo(-0.2);
      expect((await service.trialReport(owner, {})).results).toEqual(baseline.results);
      expect(
        (await service.trialReport(owner, { capital: '1', wallet: wallet(335) })).capital?.accounts,
      ).toEqual([]);
      expect(
        (await service.trialReport(otherContext, { capital: '1', wallet: address })).capital,
      ).toBeUndefined();
      await database.pool.query(
        `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail) values($1,$2,'103','old',$3,'skipped','{"reason":"Saldo virtual insuficiente"}')`,
        [uid, address, now * 1000],
      );
      const legacy = await read();
      expect(legacy.detail!.observations).toBe(2);
      expect(legacy.accounts[0]).toMatchObject({ missed: 2, documented: 1 });
      expect(legacy.detail!.declined[0]?.quote).toBeUndefined();
      const efficiency = async (category?: string) =>
        trialReportSchema.parse(
          await service.trialReport(owner, {
            capital: 'efficiency',
            ...(category ? { category } : {}),
          }),
        ).efficiency!;
      const audit = await efficiency();
      expect(audit.firstEntries).toMatchObject({ open: 1, closed: 0, locked: 5.1 });
      expect(audit.reentries.closed).toBe(0);
      expect(audit.scenarios[2]).toMatchObject({ closed: 1, net: -5.1, unpriced: 0 });
      expect(audit.paired).toMatchObject([
        { stake: 2.5, closed: 1, net: -2.55 },
        { stake: 5, closed: 1, net: -5.1 },
      ]);
      expect(audit.scenarios[3]!.net).toBeCloseTo(-0.2);
      expect(audit.discarded[0]).toMatchObject({
        signals: 2,
        documented: 1,
        unique: 2,
        closed: 1,
        net: 4.9,
      });
      expect(audit.profiles[0]).toMatchObject({ wallet: address, signals: 2, closed: 1 });
      expect(
        (await service.trialReport(otherContext, { capital: 'efficiency' })).efficiency,
      ).toBeUndefined();
      await database.pool.query(
        'update integration.polymarket_trial_signal set detail=detail || \'{"category":"Cripto"}\'::jsonb where user_id=$1 and token=\'102\'',
        [uid],
      );
      const selected = await efficiency('Cripto');
      expect(selected.observations).toBe(1);
      expect(selected.scenarios[2]!.closed).toBe(0);
      expect(selected.paired.every((s) => !s.open && !s.closed)).toBe(true);
      expect(selected.scenarios[3]!.net).toBeCloseTo(4.9);
      const at = now * 1000 - 5;
      for (const [token, cause, reason] of [
        ['104', 'liquidity', 'Prazo encerrado · Liquidez insuficiente dentro da odd permitida.'],
        ['105', 'odds', 'Odd acima do máximo configurado.'],
      ] as const) {
        await database.pool.query(
          `insert into integration.trial_capital_market(user_id,token,resolved_at,payout)
         values($1,$2,now(),$3)`,
          [uid, token, cause === 'odds' ? 0 : 1],
        );
        for (const i of [0, 1])
          await database.pool.query(
            `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail) values($1,$2,$3,$4,$5,'skipped',$6)`,
            [
              uid,
              address,
              token,
              String(i),
              at,
              JSON.stringify({
                category: 'Tênis',
                reason,
                alternative: { at: at + i, cause, stake: 2.5, fees: 0.05, odd: 2 },
              }),
            ],
          );
      }
      const tennis = await efficiency('Tênis');
      expect(tennis.discarded[1]).toMatchObject({
        signals: 2,
        unique: 1,
        documented: 2,
        closed: 1,
        net: 2.45,
      });
      expect(tennis.discarded[2]).toMatchObject({ signals: 2, unique: 1, closed: 1, net: -2.55 });
      expect(tennis.scenarios[2]!.closed).toBe(0);
      const auditQuery = async (auditLimits?: string) =>
        trialReportSchema.parse(
          await service.trialReport(owner, {
            capital: 'opportunities',
            wallet: address,
            category: 'Tênis',
            auditLimits,
          }),
        ).opportunities!;
      const historic = await auditQuery();
      expect(historic).toMatchObject({
        skipped: 4,
        count: 4,
        sample: { win: 1, loss: 1, duplicate: 2, unknown: 0 },
        scenario: { observed: 0 },
      });
      expect(historic.sample.net).toBeCloseTo(-0.1);
      expect(historic.items.find((v) => v.state === 'loss')?.payout).toBe(0);
      await database.pool.query(
        `update integration.polymarket_trial_signal
        set detail=detail||$2::jsonb where user_id=$1 and token='104'`,
        [
          uid,
          JSON.stringify({
            price: 0.5,
            seen: at + 1,
            auditFill: { at, stake: 5, fees: 0.1, odd: 1.96, floor: 1.6 },
          }),
        ],
      );
      const standard = await auditQuery();
      expect(standard.scenario).toMatchObject({ observed: 1, eligible: 0 });
      expect(standard.seenP95).toBe(1);
      const relaxed = await auditQuery('1.15,3.5,0.4');
      expect(relaxed.scenario).toMatchObject({ observed: 1, eligible: 1, win: 1 });
      expect(relaxed.scenario.net).toBeCloseTo(4.7);
      expect((await auditQuery('1.7,3.5,0')).scenario.eligible).toBe(0);
      expect((await auditQuery('1.15,1.99,0')).scenario.eligible).toBe(0);
      expect((await auditQuery('1.15,3.5,0')).scenario.eligible).toBe(1);
      expect(
        (await service.trialReport(otherContext, { capital: 'opportunities' })).opportunities,
      ).toBeUndefined();
      expect(
        (await service.trialReport(owner, { capital: 'opportunities', wallet: wallet(335) }))
          .opportunities?.items,
      ).toEqual([]);
      await database.pool.query(
        `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail) values
        ($1,$2,'104','new',$3,'entered',$4),
        ($1,$2,'106','new',$3,'skipped',$5),
        ($1,$2,'107','new',$3,'skipped',$6),
        ($1,$2,'108','new',$3,'skipped',$7)`,
        [
          uid,
          address,
          at,
          { category: 'Tênis', price: 0.5, odd: 1.9, at: at + 1 },
          {
            category: 'Tênis',
            reason: 'Dados do mercado indisponíveis',
            marketRead: 'unmatched',
            capital: null,
          },
          {
            category: 'Tênis',
            reason: 'Saldo virtual insuficiente',
            capital: { at, stake: 5, fees: 0.1, odd: 2, otherLimit: true },
          },
          {
            category: 'Tênis',
            reason: 'Saldo virtual insuficiente',
            capital: { at, stake: 5, fees: 0.1, odd: 2, otherLimit: false },
          },
        ],
      );
      const after = await auditQuery();
      expect(after).toMatchObject({
        entered: 1,
        skipped: 7,
        paired: 1,
        worse: 1,
        copyP95: 1,
        scenario: { observed: 0 },
        sample: { copied: 2, win: 0, loss: 1, pending: 1, duplicate: 1, unknown: 2 },
      });
      expect(after.meanDrop).toBeCloseTo(0.1);
      // A rounded leader price can differ by a fraction even when both odds display as 1.82.
      await database.pool.query(
        `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail) values
        ($1,$2,'109','same-display',$3,'entered',$4)`,
        [uid, address, at, { category: 'Tênis', price: 0.55, odd: 1.818181, at: at + 1 }],
      );
      expect(await auditQuery()).toMatchObject({ paired: 2, worse: 1 });
      expect(after.items.find((v) => v.cause === 'data')?.reason).toContain(
        'sem mercado correspondente',
      );
      const filtered = (
        await service.trialReport(owner, {
          capital: 'opportunities',
          category: 'Tênis',
          auditCause: 'odds',
          auditState: 'loss',
          search: 'Perfil A',
        })
      ).opportunities!;
      expect(filtered.count).toBe(1);
      expect(filtered.items[0]?.net).toBeCloseTo(-2.55);
      // Only the execution crossed into this window. Its later discard must not earn a result.
      const cutoff = Date.now() - 86400000;
      await database.pool.query(
        `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail) values
        ($1,$2,'108','queued-before-cutoff',$3,'entered',$4),
        ($1,$2,'110','expired-before-cutoff',$3,'skipped',$5),
        ($1,$2,'111','bought-before-cutoff',$3,'entered',$6)`,
        [
          uid,
          address,
          cutoff - 120000,
          { category: 'Tênis', price: 0.5, odd: 1.8, at: cutoff + 120000 },
          { category: 'Tênis', reason: 'Mercado encerrado' },
          { category: 'Tênis', price: 0.5, odd: 1.8, at: cutoff - 5000 },
        ],
      );
      expect(await auditQuery()).toMatchObject({
        entered: 3,
        skipped: 7,
        paired: 3,
        worse: 2,
        copyP95: 240000,
        sample: { pending: 0, copied: 3 },
      });
      // Even the last page needs counts from both sides of the 500-row cursor boundary.
      await database.pool.query(
        `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_id,signal_at,stage,detail)
         select $1,$2,(1000+i)::text,'page-'||i,$3::bigint-i,'skipped',$4::jsonb
         from generate_series(1,501) as i`,
        [uid, address, at, { category: 'Teste de paginação', reason: 'Prazo encerrado' }],
      );
      const lastPage = (
        await service.trialReport(owner, {
          capital: 'opportunities',
          category: 'Teste de paginação',
          page: 26,
        })
      ).opportunities!;
      expect(lastPage).toMatchObject({ page: 26, count: 501, skipped: 501 });
      expect(lastPage.items.map((item) => item.signal)).toEqual([at - 501]);
      expect(lastPage.breakdown.find((row) => row.cause === 'time')?.count).toBe(501);
      expect((await service.trialReport(owner, {})).results).toEqual(baseline.results);
      await database.pool.query('delete from integration.polymarket_trial where user_id=$1', [uid]);
      expect(
        (
          await database.pool.query(
            'select token from integration.trial_capital_market where user_id=$1',
            [uid],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      mock.mockRestore();
    }
  });

  it('resumes a busy trial after restart, deduplicates overlap and never buys an expired Bitcoin round', async () => {
    const owner = await organizationFor('recovery');
    const uid = owner.userId;
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 13,
      siteUrl: 'https://example.test',
    };
    const signal = new AbortController().signal;
    const wallet = '0x' + '8'.repeat(40);
    const now = Math.floor(Date.now() / 1000);
    const start = (now - 500) * 1000;
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(owner, {
      revision: 0,
      state: { settings, startedAt: start, entries: [], real: { entries: [], requestedAt: null } },
    });
    await database.pool.query(
      "insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,now()-interval '8 minutes')",
      [uid, JSON.stringify([{ wallet, userName: 'Teste', groups: ['bitcoin'] }])],
    );
    const trade = (token: string, timestamp: number, btc = false) => ({
      id: 'trade-' + token,
      token_id: token,
      timestamp,
      size: 10,
      price: 0.5,
      title: 'BTC',
      event_slug: btc ? 'btc-updown-5m-' + (now - 400) : 'bitcoin',
      proxy_wallet: wallet,
      side: 'BUY',
      outcome: 'YES',
    });
    const current = trade('121', now - 1),
      late = trade('122', now - 39),
      sold = trade('124', now - 44),
      expired = trade('123', now - 390, true);
    const quote = (token: string) => ({
      asset_id: token,
      min_order_size: '1',
      asks: [{ price: '0.5', size: '100' }],
      bids: [{ price: '0.5', size: '50' }],
    });
    let first = true,
      fail = true;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v2/trades') {
        const cursor = Number(url.searchParams.get('cursor'));
        if (first)
          return Response.json({
            pagination: { next_cursor: String(cursor + 1) },
            data: [current],
          });
        if (cursor === 18) {
          if (fail) return new Response(null, { status: 503 });
          return Response.json({
            pagination: { next_cursor: '19' },
            data: [current, late, late, expired, sold],
          });
        }
        if (cursor >= 19 && cursor <= 21)
          return Response.json({ pagination: { next_cursor: String(cursor + 1) }, data: [late] });
        if (cursor === 22)
          return Response.json({
            pagination: { next_cursor: null },
            data: [{ ...sold, side: 'SELL', timestamp: now - 42 }],
          });
        return Response.json({ pagination: { next_cursor: null }, data: [current] });
      }
      if (url.pathname === '/markets')
        return Response.json(
          ['121', '122'].map((token) => ({
            closed: false,
            clobTokenIds: JSON.stringify([token, token + '9']),
            feeSchedule: { rate: 0.04, exponent: 1 },
          })),
        );
      if (url.pathname === '/books') return Response.json(['121', '122'].map(quote));
      throw Error('UNEXPECTED_REQUEST');
    });
    try {
      const health = async () =>
        trialReportSchema.parse(await service.trialReport(owner, { health: '1' }));
      await trialTick(database, config, signal);
      expect((await health()).coverage).toMatchObject({ pending: 1, repaired: 0, unresolved: 0 });
      first = false;
      await trialTick(database, config, signal);
      const retry = await health();
      expect(retry.health?.last).toMatchObject({ outcome: 'ok', recoveryFailed: true });
      expect(retry.coverage).not.toHaveProperty('sales');
      expect(retry.coverage?.pending).toBe(1);
      fail = false;
      await trialTick(database, config, signal);
      const checking = await health();
      expect(checking.coverage?.pending).toBe(1);
      expect(checking.health?.diagnostics?.profiles?.[0]?.waiting).toBe(2);
      const staged = await database.pool.query(
        "select token,stage,opened_at from integration.polymarket_trial_pick where user_id=$1 and stage='queue' order by token",
        [uid],
      );
      expect(staged.rows).toEqual([
        { token: '122', stage: 'queue', opened_at: null },
        { token: '124', stage: 'queue', opened_at: null },
      ]);
      await trialTick(database, config, signal);
      const done = await health();
      expect(done.coverage).toMatchObject({ pending: 0, repaired: 1, unresolved: 0 });
      expect(done.health?.last).toMatchObject({ outcome: 'ok', repaired: 1 });
      expect(done.health?.recoveryDay).toMatchObject({
        cycles: 4,
        incomplete: 1,
        failed: 0,
        retries: 1,
        repaired: 1,
        unresolved: 0,
      });
      await trialTick(database, config, signal);
      const data = trialReportSchema.parse(
        await service.trialReport(owner, { wallet, stage: 'signals' }),
      );
      expect(data.gaps).toBe(1);
      expect(data.decisions).toMatchObject({ entered: 2, skipped: 2, repeat: 0 });
      expect(data.members?.[0]?.recovery).toMatchObject({ signals: 3, entered: 1, skipped: 2 });
      expect(data.signals?.find((s) => s.token === '124')).toMatchObject({
        stage: 'skipped',
        reason: 'Tipster vendeu antes da entrada',
      });
      expect(data.signals?.find((s) => s.token === '123')).toMatchObject({
        stage: 'skipped',
        reason: 'Rodada de Bitcoin encerrada',
        recovered: true,
      });
      expect(data.signals?.find((s) => s.token === '122')).toMatchObject({
        stage: 'entered',
        recovered: true,
      });
      expect(data.signals?.find((s) => s.token === '121')?.recovered).toBeUndefined();
      expect(data.results[0]?.cash).toBeCloseTo(989.8);
      expect(
        (await service.trialReport(owner, { category: 'Bitcoin · 5 min' })).members?.[0]?.recovery,
      ).toMatchObject({ signals: 1, entered: 0, skipped: 1 });
      expect((await service.trialReport(otherContext, { health: '1' })).coverage).toBeUndefined();
      // This signal's original five-minute report has already closed. Its
      // expiry must appear in the decision window, including after a restart.
      await database.pool.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,cycle,stage,data)
         values ($1,$2,'125',1,'queue',$3)`,
        [
          uid,
          wallet,
          {
            wallet,
            token: '125',
            signal: (now - 920) * 1000,
            slug: 'bitcoin',
            waitReason: trialCoverageWait,
            recovered: true,
          },
        ],
      );
      await trialTick(database, config, signal);
      // A single audited, virtual-only receipt even when an earlier batch is retried.
      const { rows: windows } = await database.pool.query<{ bucket: string }>(
        "select jsonb_object_keys(feed_recovery->'coverageDrops') bucket from integration.polymarket_trial where user_id=$1",
        [uid],
      );
      expect(windows).toHaveLength(1);
      const end = Number(windows[0]!.bucket) + 300000;
      // Keep the repaired sample inside this test window even if the clock
      // crossed a five-minute boundary between the two calls to trialTick.
      await database.pool.query(
        'update integration.polymarket_trial_cycle set sampled_at=to_timestamp($2::float8/1000) where user_id=$1 and repaired=1',
        [uid, end - 1000],
      );
      const created = Date.parse(data.started!);
      await database.pool.query(
        'update integration.polymarket_trial set last_report=$2 where user_id=$1',
        [uid, end - 300000],
      );
      for (let i = 0; i < 2; i++)
        await sendTrialReports(database, config, end - 300000, created, end, 0, 1000, 1);
      const alerts = await database.pool.query(
        "select message_text from integration.polymarket_paper_telegram_delivery where user_id=$1 and event_kind='entry' and trial_window=$2",
        [uid, end],
      );
      expect(alerts.rows).toHaveLength(1);
      expect(alerts.rows[0].message_text).toContain('relidas por completo');
      expect(alerts.rows[0].message_text).toContain(
        'histórico incompleto ou tardio · 1 (hora da decisão)',
      );
      const delays = async () =>
        (
          await database.pool.query(
            'select message_text from integration.polymarket_paper_telegram_delivery where user_id=$1 and event_kind is null and trial_created=$2',
            [uid, created],
          )
        ).rows;
      await queueTrialDelay(database, config, 13);
      expect(await delays()).toHaveLength(0);
      await database.pool.query(
        "update integration.polymarket_trial set heartbeat=now()-interval '110 seconds' where user_id=$1",
        [uid],
      );
      await Promise.all([
        queueTrialDelay(database, config, 13),
        queueTrialDelay(database, config, 13),
      ]);
      expect(await delays()).toHaveLength(1);
      expect((await delays())[0].message_text).toContain('90 segundos');
      expect(
        (await service.telegramReceipts(owner, 1)).items.some((x) => x.kind === 'trial-delay'),
      ).toBe(true);
      await database.pool.query(
        "update core.onboarding_state set polymarket_paper_state=jsonb_set(polymarket_paper_state,'{state,real,requestedAt}','123') where user_id=$1",
        [uid],
      );
      await database.pool.query(
        "update integration.polymarket_trial set heartbeat=now()-interval '180 seconds' where user_id=$1",
        [uid],
      );
      await queueTrialDelay(database, config, 13);
      expect(await delays()).toHaveLength(1);
    } finally {
      mock.mockRestore();
    }
  });

  it('persists bounded data retries and rechecks sales, deadlines, liquidity and fees without real orders', async () => {
    const account = await organizationFor('retrydata');
    const uid = account.userId;
    const wallet = '0x' + '7'.repeat(40);
    const base = Math.floor(Date.now() / 1000);
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(account, {
      revision: 0,
      state: {
        settings,
        startedAt: (base - 500) * 1000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster) values($1,$2)',
      [uid, JSON.stringify([{ wallet, userName: 'Teste', groups: ['global'] }])],
    );
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 13,
      siteUrl: 'https://example.test',
    };
    const tokens = ['111', '112', '113', '114', '115', '116', '117', '118', '119', '120', '121'];
    const trade = (token: string) => ({
      proxy_wallet: wallet,
      token_id: token,
      timestamp: base - 1,
      size: 10,
      id: 'buy-' + token,
      title: 'Teste',
      event_slug: token === '115' ? 'btc-updown-5m-' + (base - 280) : 'teste',
      price: 0.5,
      side: 'BUY',
      outcome: 'YES',
    });
    let elapsed = 0;
    const calls: string[][] = [];
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (base + elapsed) * 1000);
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://data-api.polymarket.com/v2/trades?'))
        return Response.json({
          pagination: { next_cursor: null },
          data:
            elapsed === 5
              ? [
                  { ...trade('114'), side: 'SELL', id: 'sale', timestamp: base + 4 },
                  { ...trade('111'), id: 'repeat', timestamp: base + 3 },
                  ...tokens.map(trade),
                ]
              : tokens.map(trade),
        });
      if (url.startsWith('https://gamma-api.polymarket.com/markets?')) {
        const rows = tokens
          .filter((t) => t !== '116' && (elapsed > 0 || ['112', '113', '119'].includes(t)))
          .map((t) => ({
            closed: t === '117',
            clobTokenIds: JSON.stringify([t, '999']),
            ...(t === '112' && !elapsed ? {} : { feeSchedule: { rate: 0.04, exponent: 1 } }),
          }));
        if (elapsed >= 15)
          rows.push({ ...rows.find((r) => r.clobTokenIds.includes('120'))!, closed: true });
        return Response.json(rows);
      }
      if (url === 'https://clob.polymarket.com/books') {
        const requested = (JSON.parse(String(init?.body)) as { token_id: string }[]).map(
          (r) => r.token_id,
        );
        calls.push(requested);
        return Response.json(
          requested
            .filter((t) => elapsed > 0 || t !== '113')
            .map((t) => ({
              asset_id: t,
              min_order_size: t === '118' ? '20' : '1',
              asks: [
                { size: '100', price: ['119', '121'].includes(t) && elapsed < 60 ? '0.7' : '0.5' },
              ],
            })),
        );
      }
      throw Error('UNEXPECTED_REQUEST');
    });
    // Use a fresh worker cache on each pass, including during a cooldown.
    const tick = async (time: number) => {
      elapsed = time;
      await trialTick(database, config, new AbortController().signal);
    };
    const report = async (stage: 'signals' | 'queue' | 'open') =>
      trialReportSchema.parse(await service.trialReport(account, { wallet, stage }));
    try {
      await tick(0);
      const first = await report('queue');
      expect(first.queued).toBe(tokens.length);
      expect(first.pending?.find((p) => p.token === '112')?.dataRetry).toEqual({
        reason: 'Taxa não confirmada',
        firstAt: base * 1000,
        nextAt: (base + 15) * 1000,
        retries: 0,
      });
      expect(first.pending?.find((p) => p.token === '113')?.waitReason).toBe(
        'Livro de ofertas indisponível',
      );
      expect(first.pending?.find((p) => p.token === '119')?.dataRetry).toBeUndefined();
      await tick(5);
      expect(calls[1]).toEqual(['119']);
      expect((await report('queue')).queued).toBe(tokens.length - 1);
      await tick(25);
      const decided = await report('signals');
      const decision = (token: string) =>
        decided.signals?.find((s) => s.token === token && s.stage !== 'repeat');
      expect(decided.decisions).toEqual({ entered: 3, skipped: 5, repeat: 1, queued: 3 });
      expect(calls.at(-1)).not.toContain('115');
      expect(decision('121')).toMatchObject({
        stage: 'queued',
        queuedAt: (base + 25) * 1000,
        reason: 'Liquidez insuficiente dentro da odd permitida.',
        dataRetry: { retries: 1 },
      });
      expect(decision('121')?.dataRetry?.nextAt).toBeUndefined();
      expect(decision('114')?.reason).toBe('Tipster vendeu antes da entrada');
      expect(decision('114')?.dataRetry?.nextAt).toBeUndefined();
      expect(decision('115')?.reason).toBe('Rodada de Bitcoin encerrada');
      expect(decision('117')?.reason).toBe('Mercado encerrado');
      expect(decision('118')?.reason).toBe('Quantidade abaixo do mínimo do mercado.');
      expect(decision('120')?.reason).toBe('Respostas divergentes para a seleção');
      expect(decision('111')).toMatchObject({
        attempts: 2,
        stage: 'entered',
        signal: (base - 1) * 1000,
        dataRetry: { reason: 'Dados do mercado indisponíveis', retries: 1 },
      });
      expect(decision('111')?.queuedAt).toBeUndefined();
      expect(decision('111')?.dataRetry?.nextAt).toBeUndefined();
      expect(decided.results[0]?.cash).toBeCloseTo(984.7);
      expect(
        (await report('open')).latest.filter(
          (p) => p.entryFee === 0.1 && p.dataRetry?.retries === 1,
        ),
      ).toHaveLength(3);
      await tick(69);
      expect(calls.at(-1)).not.toContain('116');
      await tick(70);
      expect((await report('queue')).pending).toMatchObject([
        { token: '116', dataRetry: { retries: 2, nextAt: (base + 190) * 1000 } },
      ]);
      await tick(190);
      await tick(200);
      expect(calls.filter((c) => c.includes('116'))).toHaveLength(4);
      const final = await report('signals');
      expect(final.decisions).toEqual({ entered: 5, skipped: 6, repeat: 1, queued: 0 });
      expect(final.signals?.find((s) => s.token === '121')).toMatchObject({
        stage: 'entered',
        at: (base + 69) * 1000,
        dataRetry: { retries: 1 },
      });
      expect(final.signals?.find((s) => s.token === '116')).toMatchObject({
        stage: 'skipped',
        attempts: 4,
        reason: 'Dados do mercado indisponíveis · tentativas esgotadas',
      });
      expect(final.results[0]?.cash).toBeCloseTo(974.5);
      const lookup = await database.pool.query(
        "select detail->>'marketRead' as reason from integration.polymarket_trial_signal where user_id=$1 and token='116' and stage='skipped'",
        [uid],
      );
      expect(lookup.rows).toEqual([{ reason: 'unmatched' }]);
      expect(mock.mock.calls.every(([input]) => !String(input).includes('/order'))).toBe(true);
    } finally {
      mock.mockRestore();
      clock.mockRestore();
    }
  });

  it('keeps separate trial cycles after a confirmed exit, including the queue, fees and history', async () => {
    const account = await organizationFor('reentry');
    const uid = account.userId;
    const wallet = '0x' + '8'.repeat(40);
    const base = Math.floor(Date.now() / 1000) - 60;
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 1,
      maxExposure: 6,
    };
    await service.paperState(account, {
      revision: 0,
      state: {
        settings,
        startedAt: (base - 40) * 1000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,roster) values($1,$2)',
      [uid, JSON.stringify([{ wallet, userName: 'Ciclos', groups: ['global'] }])],
    );
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 13,
      siteUrl: 'https://example.test',
    };
    let elapsed = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (base + elapsed) * 1000);
    const trade = (time: number, side = 'BUY', price = 0.5) => ({
      proxy_wallet: wallet,
      token_id: '111',
      timestamp: base + time,
      size: 10,
      id: side + time,
      title: 'Teste',
      event_slug: 'test',
      price,
      side,
      outcome: 'YES',
    });
    const trades = [trade(-1)];
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const page = (data: unknown[]) => Response.json({ pagination: { next_cursor: null }, data });
      if (url.startsWith('https://data-api.polymarket.com/v2/trades?'))
        return page([...trades].reverse());
      if (url.startsWith('https://data-api.polymarket.com/v2/positions?'))
        return page([{ proxy_wallet: wallet, token_id: '111', last_event_at: base + 1 }]);
      if (url.startsWith('https://gamma-api.polymarket.com/markets?'))
        return Response.json([
          {
            closed: elapsed === 12,
            clobTokenIds: '["111","222"]',
            feeSchedule: { rate: 0.04, exponent: 1 },
            resolutionStatus: elapsed === 12 ? 'resolved' : 'proposed',
            outcomePrices: '["1","0"]',
          },
        ]);
      if (url === 'https://clob.polymarket.com/books')
        return Response.json([
          {
            asset_id: '111',
            min_order_size: '1',
            asks: [{ size: elapsed === 4 ? '1' : '100', price: '0.5' }],
            bids: [{ size: '100', price: '0.5' }],
          },
        ]);
      throw Error('UNEXPECTED_REQUEST');
    });
    const tick = async (offset: number) => {
      elapsed = offset;
      await trialTick(database, config, new AbortController().signal);
    };
    const report = async () =>
      trialReportSchema.parse(await service.trialReport(account, { wallet, calendar: '1' }));
    try {
      await tick(0);
      trades.push(trade(1, 'SELL'));
      await tick(2);
      const first = (await report()).latest[0]!;
      expect(first).toMatchObject({ reason: 'Saída do tipster', settled: (base + 2) * 1000 });
      expect(first.pnl).toBeCloseTo(-0.2);
      // A signal in the same second is not proof of a subsequent buy.
      trades.push(trade(2), trade(3));
      await tick(4);
      const queue = await service.trialReport(account, { wallet, stage: 'queue' });
      expect(queue.pending).toMatchObject([
        { cycle: 2, signal: (base + 3) * 1000, previousSettled: first.settled },
      ]);
      expect(queue.results[0]?.cash).toBeCloseTo(999.8);
      trades.push(trade(5, 'SELL'));
      await tick(6);
      expect(await report()).toMatchObject({ queued: 0, matched: 1 });
      trades.push(trade(7, 'BUY', 0.1));
      await tick(8);
      expect((await report()).matched).toBe(1);
      trades.push(trade(9));
      await tick(10);
      trades.push(trade(10));
      await tick(11);
      const open = await report();
      expect(open).toMatchObject({
        matched: 2,
        reentries: { open: 1, closed: 0, cost: 0, net: 0 },
      });
      expect(open.results[0]?.cash).toBeCloseTo(994.7);
      expect(open.latest[0]).toMatchObject({
        cycle: 2,
        previousSettled: first.settled,
        entryFee: 0.1,
      });
      expect(open.latest[0]?.settled).toBeUndefined();
      await expect(
        database.pool.query(
          `insert into integration.polymarket_trial_pick(user_id,wallet,token,cycle,data,stage)
         values ($1,$2,'111',3,'{"cycle":3}','queue')`,
          [uid, wallet],
        ),
      ).rejects.toMatchObject({ code: '23505', constraint: 'trial_one_active_pick' });
      // Resolve both shadow audits. Only the open cycle receives the payout.
      await tick(12);
      trades.push(trade(13));
      await tick(14);
      const closed = await report();
      expect(closed).toMatchObject({
        matched: 2,
        reentries: { open: 0, closed: 1, cost: 5.1, net: 4.9 },
      });
      expect(closed.results[0]?.cash).toBeCloseTo(1004.7);
      expect(closed.results[0]?.fees).toBeCloseTo(0.3);
      expect(closed.latest[1]).toMatchObject({
        at: first.at,
        pnl: first.pnl,
        settled: first.settled,
        reason: first.reason,
      });
      expect(closed.days?.reduce((sum, d) => sum + d.entries, 0)).toBe(2);
      expect(closed.days?.reduce((sum, d) => sum + d.net, 0)).toBeCloseTo(4.7);
      const selected = await service.trialReport(account, {
        wallet,
        category: first.category,
        calendar: '1',
      });
      expect(selected.reentries).toEqual(closed.reentries);
      expect((await service.trialReport(account, { wallet, category: 'Tênis' })).reentries).toEqual(
        { open: 0, closed: 0, cost: 0, net: 0 },
      );
      const reviewed: number[] = [];
      expect(closed.latest.map((p) => p.schedule)).toEqual(['pending', 'pending']);
      for (const { day } of closed.days ?? []) {
        const review = await service.trialReport(account, {
          wallet,
          calendar: '1',
          day,
          review: 'pending',
        });
        reviewed.push(...review.latest.map((p) => p.at));
      }
      expect(reviewed.sort()).toEqual(closed.latest.map((p) => p.at).sort());
      const audit = await database.pool.query(
        `select cycle,data#>>'{lab,officialAt}' as official from integration.polymarket_trial_pick where user_id=$1 order by cycle`,
        [uid],
      );
      expect(audit.rows).toEqual(
        [1, 2].map((cycle) => ({ cycle, official: String((base + 12) * 1000) })),
      );
      const signals = await service.trialReport(account, { wallet, stage: 'signals' });
      expect(signals.decisions).toEqual({ entered: 2, queued: 0, skipped: 1, repeat: 3 });
      expect(signals.signals?.find((s) => s.signal === (base + 3) * 1000)).toMatchObject({
        cycle: 2,
        stage: 'skipped',
        reason: 'Tipster vendeu antes da entrada',
      });
      expect(mock.mock.calls.every(([url]) => !String(url).includes('/order'))).toBe(true);
    } finally {
      mock.mockRestore();
      clock.mockRestore();
    }
  });

  it('audits only technical final refusals in the last hour and separates successful retries', async () => {
    const account = await organizationFor('technical');
    const uid = account.userId;
    const w = wallet(60);
    await service.paperState(account, {
      revision: 0,
      state: {
        settings: { paperUniverse: 1, paperCapital: 1000 },
        startedAt: Date.now() - 7200000,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    await database.pool.query(
      "insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,now()-interval '2 hours')",
      [uid, JSON.stringify([{ wallet: w, userName: 'Teste', groups: [] }])],
    );
    const records = [
      ['skipped', 'Dados do mercado indisponíveis · tentativas esgotadas'],
      ['skipped', 'Prazo encerrado · Livro de ofertas indisponível'],
      ['skipped', 'Taxa não confirmada · consulta recusada'],
      ['skipped', 'Cobertura posterior ainda incompleta'],
      ['skipped', 'Respostas divergentes para a seleção'],
      ['skipped', 'Prazo encerrado · Liquidez insuficiente dentro da odd permitida.'],
      ['skipped', 'Saldo virtual insuficiente'],
      ['skipped', 'Tipster vendeu antes da entrada'],
      ['skipped', 'Odd acima do máximo configurado.'],
      ['entered', null],
      ['queued', 'Dados do mercado indisponíveis'],
      ['queued', 'Liquidez insuficiente dentro da odd permitida.'],
      ['skipped', 'Contrato divergente na reconsulta'],
    ];
    await database.pool.query(
      `insert into integration.polymarket_trial_signal(user_id,wallet,token,signal_at,signal_id,stage,detail)
      select $1,$2,n::text,$3::bigint-case when n=13 then 3700000 else n*1000 end,n::text,e->>0,
      jsonb_build_object('market','Jogo '||n,'reason',e->>1,'dataRetry','{}'::jsonb,'attempts',3,
        'marketRead',case when n=1 then 'failed' end)
      from jsonb_array_elements($4::jsonb) with ordinality x(e,n)`,
      [uid, w, Date.now(), JSON.stringify(records)],
    );
    await database.pool.query(
      `insert into integration.polymarket_trial_cycle(user_id,outcome,elapsed_ms,pages,metadata_failures,book_failures,report_failed,backup,cpu_pct,ram_pct)
      values($1,'pagination',15000,18,0,0,false,'running',84,35),
      ($1,'ok',620,2,0,0,false,'ready',40,75)`,
      [uid],
    );
    const health = trialReportSchema.parse(
      await service.trialReport(account, { health: '1' }),
    ).health!;
    expect(health.hour).toMatchObject({
      normalFailures: 0,
      duringFailures: 1,
      slow: 1,
      peakCpu: 84,
      peakRam: 75,
    });
    expect(health.diagnostics).toMatchObject({
      skipped: 9,
      data: 3,
      failedReads: 1,
      unmatched: 0,
      coverage: 1,
      conflict: 1,
      impacted: 1,
      recovered: 1,
      waiting: 1,
    });
    expect(health.diagnostics!.examples).toHaveLength(5);
    expect(health.diagnostics!.profiles).toEqual([
      {
        name: 'Teste',
        wallet: w,
        decided: 10,
        coverage: 1,
        data: 3,
        conflict: 1,
        waiting: 0,
        recovered: 1,
      },
    ]);
    expect(health.diagnostics!.examples[0]).toMatchObject({
      name: 'Teste',
      market: 'Jogo 1',
      attempts: 3,
    });
  });

  it('isolates trial balances and produces idempotent digests without real orders', async () => {
    const account = await organizationFor('mass');
    const uid = account.userId;
    const roster = ['1', '2'].map((n) => ({
      wallet: '0x' + n.repeat(40),
      userName: 'Tester ' + n,
      groups: ['global'],
    }));
    const settings = {
      paperUniverse: 2,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    const start = Date.now() - 15000;
    await service.paperState(account, {
      revision: 0,
      state: { settings, startedAt: start, entries: [], real: { entries: [], requestedAt: null } },
    });
    await database.pool.query(
      "insert into integration.polymarket_trial(user_id,roster,created_at) values($1,$2,now()-interval '8 minutes')",
      [uid, JSON.stringify(roster)],
    );
    const config = {
      recipientUserId: uid,
      token: 'unused',
      chatId: 13,
      siteUrl: 'https://example.test',
    };
    const signal = new AbortController().signal;
    let closed = false;
    let asset = '123',
      size = '100',
      minimum = '1';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://data-api.polymarket.com/v2/trades?'))
        return Response.json({
          pagination: { next_cursor: null },
          data: roster.map((p) => ({
            proxy_wallet: p.wallet,
            token_id: asset,
            id: 'trade-' + asset,
            size: 10,
            timestamp: Math.floor(start / 1000) + 1,
            title: 'BTC',
            event_slug: 'btc-updown-5m-123',
            price: 0.5,
            side: 'BUY',
            outcome: 'YES',
          })),
        });
      if (url.startsWith('https://gamma-api.polymarket.com/markets?'))
        return Response.json([
          {
            closed,
            clobTokenIds: JSON.stringify([asset, '456']),
            feeSchedule: { rate: 0.04, exponent: 1 },
            resolutionStatus: closed ? 'resolved' : 'proposed',
            outcomePrices: '["0","1"]',
          },
        ]);
      if (url === 'https://clob.polymarket.com/books')
        return Response.json([
          {
            asset_id: asset,
            min_order_size: minimum,
            asks: [{ size, price: '0.5' }],
            bids: [{ size: '12', price: '0.5' }],
          },
        ]);
      throw Error('UNEXPECTED_REQUEST');
    });
    try {
      await trialTick(database, config, signal);
      const first = await service.trialReport(account);
      const healthRequest = async () =>
        trialReportSchema.parse(await service.trialReport(account, { health: '1' })).health!;
      const baseline = await healthRequest();
      expect(baseline).toMatchObject({
        active: true,
        last: { outcome: 'ok', pages: 1 },
        hour: { cycles: 1, failed: 0, partial: 0 },
        recent: { entries: 2, open: 2, priced: 2 },
      });
      expect((await service.trialReport(otherContext, { health: '1' })).health).toBeUndefined();
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      await expect(trialTick(database, config, signal)).rejects.toThrow('TRIAL_PUBLIC_DATA_503');
      const alert = await healthRequest();
      expect(alert.last?.outcome).toBe('feed');
      expect(alert.hour.feeds).toBe(1);
      expect(alert.recent.entries).toBe(2);
      await trialTick(database, config, signal);
      const recovered = await healthRequest();
      expect(recovered.last?.outcome).toBe('ok');
      expect(recovered.incidents[0]?.outcome).toBe('feed');
      expect(recovered.recent.entries).toBe(2);
      await database.pool.query(
        `insert into integration.polymarket_trial_cycle
      (user_id,sampled_at,outcome,elapsed_ms,pages,metadata_failures,book_failures,report_failed,backup)
      values ($1,now()-interval '2 minutes','both',8500,18,0,2,false,'running'),
             ($1,now()-interval '1 minute','ok',700,1,0,0,false,'ready')`,
        [uid],
      );
      const diagnostic = await healthRequest();
      expect(diagnostic.hour).toMatchObject({
        normal: 700,
        during: 8500,
        partial: 1,
        books: 2,
        cursors: 1,
        pagination: 1,
      });
      expect(diagnostic.incidents.some((sample) => sample.outcome === 'both')).toBe(true);
      expect(first.results).toHaveLength(2);
      expect(first.bank).toMatchObject({ priced: 2, open: 2, proceeds: 9.8 });
      expect(first.valuation).toMatchObject({ priced: 2, closedFees: 0 });
      expect(first.valuation?.openNet).toBeCloseTo(-0.4);
      const otherCategory = await service.trialReport(account, { category: 'Futebol' });
      expect(otherCategory.valuation).toMatchObject({ priced: 0, openNet: 0 });
      expect(otherCategory.bank?.priced).toBe(2);
      await database.pool.query(
        `update integration.polymarket_trial_pick set data=jsonb_set(data,'{exitQuote,at}','1') where user_id=$1 and wallet=$2`,
        [uid, first.results[0]!.wallet],
      );
      const partial = await service.trialReport(account);
      expect(partial.valuation?.priced).toBe(1);
      expect(partial.valuation?.openNet).toBeCloseTo(-0.2);
      expect(first.latest[0]?.exitQuote?.proceeds).toBeCloseTo(4.9);
      expect(first.latest[0]?.lab).toMatchObject({ attempts: 1, capacity: 10 });
      expect(first.latest[0]?.lab).not.toHaveProperty('leader');
      expect(first.latest[0]?.lab).not.toHaveProperty('snapshot');
      const experiment = (await service.trialReport(account, { lab: 'day' })).experiment!;
      expect(experiment).toMatchObject({
        total: 2,
        wallets: 2,
        monitored: 2,
        neighbors: 2,
        prior: 0,
      });
      expect(experiment.scenarios.find((s) => s.name === 'unique')?.entries).toBe(1);
      expect(experiment.scenarios.find((s) => s.name === 'pool')?.cash).toBeCloseTo(989.8);
      const impact = (
        await service.trialReport(account, { lab: 'run', compare: roster[0]!.wallet })
      ).experiment!;
      expect(impact.without?.entries).toBe(1);
      expect(impact.without?.cash).toBeCloseTo(994.9);
      expect(
        (await service.trialReport(account, { lab: 'run', compare: '0x' + '8'.repeat(40) }))
          .experiment,
      ).toBeUndefined();
      const dayInBrazil = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
      const todayLab = (await service.trialReport(account, { lab: 'day', day: dayInBrazil }))
        .experiment!;
      expect(todayLab.from).toBeGreaterThanOrEqual(Date.parse(dayInBrazil + 'T00:00:00-03:00'));
      expect(todayLab.until).toBeLessThan(Date.parse(dayInBrazil + 'T00:00:00-03:00') + 86400000);
      expect((await service.trialReport(otherContext, { lab: 'day' })).experiment).toBeUndefined();
      expect(
        (await service.trialReport(account, { lab: 'day', category: 'Tênis' })).experiment?.total,
      ).toBe(0);
      expect(first.results[0]).toMatchObject({
        cash: 994.9,
        open: 1,
        closed: 0,
        fees: 0.1,
        btc: 1,
      });
      expect((await service.trialReport(otherContext)).results).toHaveLength(0);
      closed = true;
      await trialTick(database, config, signal);
      await trialTick(database, config, signal);
      const settled = await service.trialReport(account);
      expect(settled.results).toHaveLength(2);
      const spec = trialReportSchema.parse(
        await service.trialReport(account, { specialties: '1' }),
      ).specialties!;
      expect(spec.total).toMatchObject({ closed: 2, open: 0, net: -10.2, fees: 0.2 });
      expect(spec.rows).toHaveLength(2);
      expect(spec.categories.reduce((sum, col) => sum + col.stats.net, 0)).toBeCloseTo(
        spec.total.net,
      );
      expect(
        (await service.trialReport(otherContext, { specialties: '1' })).specialties,
      ).toBeUndefined();
      expect(
        (await service.trialReport(account, { specialties: '1', freeze: '2001-01-01' }))
          .specialties,
      ).toBeUndefined();
      expect(
        (await service.trialReport(account, { specialties: '1', league: 'inexistente' }))
          .specialties?.rows,
      ).toEqual([]);
      const finished = (await service.trialReport(account, { lab: 'week' })).experiment!;
      expect(finished.base.net).toBeCloseTo(-10.2);
      expect(finished.scenarios.find((s) => s.name === 'pool')?.drawdown).toBeCloseTo(10.2);
      expect(settled.valuation).toMatchObject({ priced: 0, openNet: 0, closedFees: 0.2 });
      expect(settled.results[0]).toMatchObject({ cash: 994.9, open: 0, closed: 1, net: -5.1 });
      expect((await service.paperState(account)).state?.real?.entries).toEqual([]);
      const midnight = Math.floor((Date.now() - 10800000) / 86400000) * 86400000 + 10800000;
      const start = midnight - 3600000;
      await database.pool.query(
        'update integration.polymarket_trial set created_at=to_timestamp($2),last_report=$3 where user_id=$1',
        [uid, start / 1000, midnight - 300000],
      );
      await database.pool.query(
        "update integration.polymarket_trial_pick set opened_at=to_timestamp($2),settled_at=to_timestamp($2),data=data||jsonb_build_object('at',$3::bigint,'settled',$3::bigint) where user_id=$1",
        [uid, (midnight - 1000) / 1000, midnight - 1000],
      );
      const dispatch = () =>
        sendTrialReports(database, config, midnight - 300000, start, midnight, 0, 1000, 2, {
          ...settings,
          telegramChatId: 0,
        });
      await Promise.all([dispatch(), dispatch()]);
      const queued = await database.pool.query(
        "select event_kind,message_text from integration.polymarket_paper_telegram_delivery where user_id=$1 and message_text like '%SIMULAÇÃO%' and message_text like '%Bitcoin%' order by event_kind",
        [uid],
      );
      expect(queued.rows.map((r) => r.event_kind)).toEqual(['daily', 'entry', 'hourly']);
      expect(queued.rows[0]?.message_text).toContain('10,20');
      expect(queued.rows[0]?.message_text).toContain('Calendário do dia');
      const health = (await service.trialReport(account, { validation: '1' })).validation!.health;
      expect(health.map((h) => h.kind).sort()).toEqual(['daily', 'entry', 'hourly']);
      expect(queued.rows[0]?.message_text).toContain('Regras no envio');
      expect(queued.rows[0]?.message_text).toContain(
        '?lab=day&day=' + new Date(midnight - 86400000).toISOString().slice(0, 10),
      );
      expect(
        queued.rows.every((row) =>
          row.message_text.includes('https://example.test/#pm-bot-results?lab=day'),
        ),
      ).toBe(true);
      const wallet = roster[0]!.wallet;
      const scope = { wallet, category: 'Bitcoin · 5 min' };
      const audit = await service.trialReport(account, { ...scope, stage: 'signals' });
      expect(audit.decisions).toEqual({ entered: 1, queued: 0, repeat: 0, skipped: 0 });
      expect(audit.signals).toHaveLength(1);
      expect(audit.signals?.[0]).toMatchObject({ wallet, stage: 'entered', odd: 2 });
      expect(audit.results).toMatchObject([{ wallet, net: -5.1, cash: 994.9 }]);
      expect(
        (await service.trialReport(otherContext, { ...scope, stage: 'signals' })).signals ?? [],
      ).toEqual([]);
      expect((await service.trialReport(account, { wallet, category: 'Futebol' })).latest).toEqual(
        [],
      );
      // An expired queue item must survive in the audit, even with no picks in its category.
      const lost = {
        wallet,
        token: '555',
        name: 'Tester 1',
        category: 'Tênis',
        market: 'Teste',
        side: 'Y',
        price: 0.5,
        signal: Date.now() - 901000,
        waitReason: 'Sem oferta',
      };
      await database.pool.query(
        "insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage)values($1,$2,'555',$3,'queue')",
        [uid, wallet, JSON.stringify(lost)],
      );
      await trialTick(database, config, signal);
      const skipped = await service.trialReport(account, {
        wallet,
        stage: 'skipped',
        search: 'oferta',
      });
      expect(skipped.signals).toMatchObject([
        { wallet, token: '555', reason: 'Prazo encerrado · Sem oferta' },
      ]);
      expect(skipped.signalCategories).toContain('Tênis');
      expect(skipped.queued).toBe(0);
      await database.pool.query(
        `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at)
        select user_id,wallet,i::text,(data-'pnl'-'reason'-'settled'-'received')||jsonb_build_object('token',i::text,'category','Futebol','start','2026-12-14T02:00:00Z'),'open',case when i=1000 then timestamptz '2027-01-01T03:00:00Z' else timestamptz '2027-01-01T02:59:59Z' end
        from integration.polymarket_trial_pick cross join generate_series(1000,1050)i where user_id=$1 and wallet=$2 and token='123'`,
        [uid, wallet],
      );
      const next = await service.trialReport(account, {
        wallet,
        category: 'Futebol',
        page: 2,
        calendar: '1',
        day: '2026-12-13',
      });
      expect(next.latest).toHaveLength(1);
      expect(next.matched).toBe(51);
      expect(next.days).toMatchObject([{ day: '2026-12-13', entries: 51, fallback: 0 }]);
      expect(next.results[0]).toMatchObject({ open: 51, closed: 0, net: 0 });
      expect(next.results[0]?.cash).toBeCloseTo(734.8);
      const football = { wallet, category: 'Futebol' };
      expect((await service.trialReport(account, { ...football, stage: 'open' })).matched).toBe(51);
      expect((await service.trialReport(account, { ...football, stage: 'closed' })).matched).toBe(
        0,
      );
      expect(
        (await service.trialReport(account, { ...football, search: 'no-match-xyz' })).matched,
      ).toBe(0);
      expect(
        (await service.trialReport(account, { ...football, calendar: '1', day: '2026-12-14' }))
          .matched,
      ).toBe(0);
      expect((await service.trialReport(account, { ...football, day: '2026-12-13' })).matched).toBe(
        51,
      );
      const december = { ...football, calendar: '1' as const, month: '2026-12' };
      const inMonth = await service.trialReport(account, { ...december, stage: 'open', page: 2 });
      expect(inMonth.matched).toBe(51);
      expect(inMonth.latest).toHaveLength(1);
      expect(inMonth.days?.[0]?.otherMonths).toEqual([{ month: '2027-01', entries: 1 }]);
      const beyond = await service.trialReport(account, { ...december, page: 3 });
      expect(beyond).toMatchObject({ matched: 51, latest: [] });
      const outside = await service.trialReport(account, { ...december, month: '2027-01' });
      expect(outside).toMatchObject({
        matched: 0,
        latest: [],
        days: [{ day: '2026-12-13', entries: 51 }],
      });
      expect(
        (await service.trialReport(account, { ...december, month: '2027-01', day: '2026-12-13' }))
          .matched,
      ).toBe(51);
      const fullCalendar = await service.trialReport(account, { calendar: '1' });
      expect(fullCalendar.days?.reduce((n, d) => n + d.entries, 0)).toBe(fullCalendar.matched);
      expect(fullCalendar.days?.reduce((n, d) => n + d.closed, 0)).toBe(
        fullCalendar.curve?.reduce((n, p) => n + p.closed, 0),
      );
      expect(fullCalendar.days?.reduce((n, d) => n + d.net, 0)).toBeCloseTo(
        fullCalendar.results.reduce((n, p) => n + p.net, 0),
      );
      const filtered = await service.trialReport(account, scope);
      expect(filtered.results[0]?.cash).toBeCloseTo(734.8);
      expect(filtered.results[0]?.net).toBeCloseTo(-5.1);
      expect(
        (await service.trialReport(account, { wallet: roster[1]!.wallet })).results[0]?.cash,
      ).toBeCloseTo(994.9);
      closed = false;
      asset = '781';
      minimum = '20';
      await trialTick(database, config, signal);
      expect(
        (await service.trialReport(account, { ...scope, stage: 'skipped' })).signals,
      ).toMatchObject([{ token: '781', reason: 'Quantidade abaixo do mínimo do mercado.' }]);
      minimum = '1';
      await trialTick(database, config, signal);
      expect((await service.trialReport(account, scope)).results[0]?.open).toBe(0);
      asset = '782';
      size = '2';
      await trialTick(database, config, signal);
      const waiting = await service.trialReport(account, { ...scope, stage: 'queue' });
      expect(waiting.pending).toMatchObject([
        { token: '782', waitReason: 'Liquidez insuficiente dentro da odd permitida.' },
      ]);
      size = '100';
      await trialTick(database, config, signal);
      const filled = await service.trialReport(account, { ...scope, stage: 'signals' });
      expect(filled.decisions).toEqual({ entered: 2, queued: 0, repeat: 0, skipped: 1 });
      expect(filled.results[0]?.open).toBe(1);
      expect(fetchMock.mock.calls.every(([url]) => !/order\b/.test(String(url)))).toBe(true);
      // Only the exact same token, backed by one verified round, may enrich a legacy row.
      await database.pool.query(
        `update integration.polymarket_trial_pick
        set data=data||case when wallet=$2 then '{"category":"Bitcoin","slug":""}'::jsonb
        else '{"slug":"btc-updown-5m-1797182000"}'::jsonb end
        where user_id=$1 and token='123'`,
        [uid, wallet],
      );
      const enriched = await service.trialReport(account, {
        category: scope.category,
        stage: 'closed',
      });
      expect(enriched.latest.filter((p) => p.token === '123')).toHaveLength(2);
      // A full page after a long outage cannot recover an older sale. Include
      // more pending audits than one rotation and a recent unaffected buy.
      const stale = Date.now() - 1000000;
      await database.pool.query(
        `update integration.polymarket_trial set feed_at=$2 where user_id=$1`,
        [uid, Math.floor(stale / 1000)],
      );
      await database.pool.query(
        `insert into integration.polymarket_trial_pick (user_id,wallet,token,data,stage,opened_at)
         select user_id,wallet,i::text,
           data||jsonb_build_object('token',i::text,'signal',$3::bigint,'at',$3::bigint+1000),
           'open',to_timestamp(($3::bigint+1000)/1000.0)
         from integration.polymarket_trial_pick cross join generate_series(2000,2165)i
         where user_id=$1 and wallet=$2 and token='782' and not (data->'lab'?'incomplete')`,
        [uid, wallet, stale],
      );
      await trialTick(database, config, signal);
      const coverage = await database.pool.query(
        `select count(*)filter(where token::int between 2000 and 2165 and data#>>'{lab,incomplete}'='true')::int missed,
         count(*)filter(where token='782' and not (data->'lab'?'incomplete'))::int recent
         from integration.polymarket_trial_pick where user_id=$1 and wallet=$2`,
        [uid, wallet],
      );
      expect(coverage.rows[0]).toEqual({ missed: 166, recent: 1 });
      // Optional scale test uses only the ephemeral PostgreSQL test database.
      if (process.env.TRIAL_LOAD === '1') {
        const n = 28647;
        await database.pool.query(
          "update integration.polymarket_trial set created_at=now()-interval '1 hour' where user_id=$1",
          [uid],
        );
        await database.pool.query(
          `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
          select $1,w,t,jsonb_build_object('slug','game-'||(i%1625),'wallet',w,'name',w,'token',t,'category','Escala','side','Y','market','Example','signal',ms-5000,'at',ms,'price',0.5,'odd',2,'stake',5,'fees',0.1,'entryFee',0.1,'lab',jsonb_build_object('seen',ms-3000,'minOdd',1.2,'maxOdd',4,'drop',0.15,'attempts',1,'quotes','[]'::jsonb,'credits','[]'::jsonb)) || case when i<=24491 then jsonb_build_object('pnl',case when i%2=0 then 4.9 else -5.1 end,'received',case when i%2=0 then 10 else 0 end,'settled',ms+10000) else '{}'::jsonb end,
          case when i<=24491 then 'closed' else 'open' end,to_timestamp(ms/1000.0),case when i<=24491 then to_timestamp((ms+10000)/1000.0) end
          from (select i,(i%2412)::text as w,(500000+i%6500)::text as t,$2::bigint-12000-i as ms
            from generate_series(1,$3::int)i) q`,
          [uid, Date.now(), n],
        );
        const startAt = Date.now();
        const load = await service.trialReport(account, { lab: 'day', category: 'Escala' });
        expect(load.experiment?.total).toBe(n);
        expect(load.experiment?.wallets).toBe(2412);
        expect(load.experiment?.tokens).toBe(6500);
        const normal = Date.now();
        const report = await service.trialReport(account, { category: 'Escala' });
        expect(report.results).toHaveLength(2412);
        const rssBefore = process.memoryUsage().rss;
        const beforeValidation = Date.now();
        const validation = await service.trialReport(account, {
          validation: '1',
          category: 'Escala',
        });
        expect(validation.validation?.totals.entries).toBe(n);
        expect(validation.validation?.portfolio).toHaveLength(2412);
        expect(validation.validation?.totals).toMatchObject({
          closed: 24491,
          open: 4156,
          mismatch: 0,
        });
        expect(validation.validation?.totals.net).toBeCloseTo(-2454.1);
        expect(validation.validation?.totals.buyFees).toBeCloseTo(2449.1);
        const validationEnd = Date.now(),
          rssEnd = process.memoryUsage().rss;
        const startSpecialties = Date.now();
        const board = trialReportSchema.parse(
          await service.trialReport(account, { specialties: '1' }),
        ).specialties!;
        // The session also includes the two wallets created before the load fixture.
        const scale = board.categories.find((c) => c.category === 'Escala')!.stats;
        expect(board.rows.filter((r) => r.cells.some((c) => c.category === 'Escala'))).toHaveLength(
          2412,
        );
        expect(scale).toMatchObject({ closed: 24491, open: 4156 });
        expect(scale.net).toBeCloseTo(-2454.1);
        expect(scale.fees).toBeCloseTo(n * 0.1);
        const specialtyMs = Date.now() - startSpecialties;
        const all = await service.trialReport(account);
        for (const key of ['net', 'closed', 'open', 'fees', 'exposure', 'cost'] as const) {
          expect(board.total[key]).toBeCloseTo(
            all.results.reduce((sum, t) => sum + (t[key] ?? 0), 0),
          );
        }
        console.info('SPECIALTIES_MS_BYTES', specialtyMs, Buffer.byteLength(JSON.stringify(board)));
        console.info(
          'VALIDATION_START_END_RSS_MiB',
          beforeValidation,
          validationEnd,
          Math.round(rssBefore / 1048576),
          Math.round(rssEnd / 1048576),
        );
        console.info(
          'TRIAL_LOAD_MS',
          normal - startAt,
          beforeValidation - normal,
          validationEnd - beforeValidation,
        );
      }
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('audits five minutes, hour and BRT day, then survives restarts and lost responses', async () => {
    const owner = await organizationFor('report-audit');
    const user = owner.userId;
    const wallet = '0x' + 'b'.repeat(40);
    const hour = 3600000,
      day = hour * 24;
    const cut = Math.floor((Date.now() - 3 * hour) / day) * day + 3 * hour;
    const created = cut - day - hour;
    const settings = {
      paperUniverse: 1,
      paperCapital: 1000,
      stake: 5,
      minOdd: 1.15,
      maxOdd: 3.5,
      maxOddDrop: 0.15,
      autoSell999: 1,
      minExitPrice: 0,
      maxOpen: 0,
      maxExposure: 0,
    };
    await service.paperState(owner, {
      revision: 0,
      state: {
        settings,
        startedAt: created,
        entries: [],
        real: { entries: [], requestedAt: null },
      },
    });
    const config = {
      recipientUserId: user,
      token: 'unused',
      chatId: 17,
      siteUrl: 'https://example.test',
    };
    await database.pool.query(
      'insert into integration.polymarket_trial(user_id,created_at,roster,last_report) values($1,to_timestamp($2::float8/1000),$3,$4)',
      [
        user,
        created,
        JSON.stringify([{ wallet, userName: 'Teste', groups: ['global'] }]),
        cut - 300000,
      ],
    );
    const base = {
      wallet,
      category: 'Tênis',
      name: 'Teste',
      market: 'Partida longa para testar divisão de mensagens '.repeat(3),
      side: 'Casa',
      signal: cut - 1500,
      at: cut - 1000,
      entryFee: 0.1,
      fees: 0.1,
      stake: 5,
      odd: 2,
      price: 0.5,
      slug: 'tennis-match',
    };
    const all = [
      ...Array.from({ length: 40 }, (_, i) => ({ ...base, token: String(i + 1) })),
      {
        ...base,
        token: '41',
        at: cut - day - 1000,
        settled: cut - 500,
        fees: 0.3,
        pnl: 2,
        received: 7.3,
      },
      {
        ...base,
        token: '42',
        at: cut - hour,
        settled: cut - hour,
        fees: 0.1,
        pnl: -5.1,
        received: 0,
      },
      {
        ...base,
        token: '43',
        at: cut - hour - 1000,
        settled: cut,
        fees: 0.2,
        pnl: 3,
        received: 8.2,
      },
      { ...base, token: '44', at: cut },
    ];
    await database.pool.query(
      `insert into integration.polymarket_trial_pick(user_id,wallet,token,data,stage,opened_at,settled_at)
      select $1,x->>'wallet',x->>'token',x,case when x?'settled' then 'closed' else 'open' end,
      to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000)
      from jsonb_array_elements($2::jsonb)x`,
      [user, JSON.stringify(all)],
    );
    const run = () =>
      sendTrialReports(database, config, cut - 300000, created, cut + 30000, 0, 1000, 1);
    await Promise.all([run(), run()]);
    const read = async () =>
      trialReportSchema.parse(await service.trialReport(owner, { health: '1' })).health!.batches!;
    const batches = await read();
    expect(batches.map((b) => b.kind)).toEqual(['daily', 'entry', 'hourly']);
    for (const b of batches) {
      expect(b.incomplete).toBe(false);
      expect(b.audit?.differences).toEqual([]);
      expect(b.audit?.open).toBe(41);
      expect(b.items.length).toBe(b.audit?.parts);
    }
    const daily = batches[0]!.audit!;
    expect(daily).toMatchObject({
      entries: 42,
      closed: 2,
      stake: 210,
      eventCount: 1,
      eventNet: -5.1,
    });
    expect(daily.net).toBeCloseTo(-3.1);
    expect(daily.fees).toBeCloseTo(4.4);
    expect(batches[1]!.audit?.entries).toBe(40);
    expect(batches[1]!.items.length).toBeGreaterThan(1);
    expect(batches[2]!.audit).toMatchObject({ entries: 41, closed: 2, stake: 205 });
    const pending = await service.telegramReceipts(owner, 1);
    const parts = pending.items.length;
    expect(pending.items.every((r) => r.trial?.audit && r.state === 'pending')).toBe(true);
    expect(pending.items[0]).not.toHaveProperty('message_text');
    const sendMessage = vi
      .fn(async (_chat: number, _body: string) => ({ messageId: 123 }))
      .mockRejectedValueOnce(
        new TelegramOperationError('TELEGRAM_RATE_LIMITED', { retryAfterSeconds: 60 }),
      );
    const drain = () =>
      drainPaperTelegram(database, user, { sendMessage }, new AbortController().signal);
    await drain();
    await drain();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]![1]).toContain('Lote ' + daily.id + ' · Parte 1 de ');
    expect(sendMessage.mock.calls[0]![1]).toContain('?tipster=' + wallet);
    const expired = (
      await database.pool.query<{ event_key: string }>(
        `update integration.polymarket_paper_telegram_delivery set delivery_state='sending',next_attempt_at=now()-interval '10 minutes'
     where user_id=$1 and event_kind='hourly' and trial_part=1 returning event_key`,
        [user],
      )
    ).rows[0]!.event_key;
    await database.pool.query(
      "update integration.polymarket_paper_telegram_delivery set next_attempt_at=now() where user_id=$1 and issue_code='rate-limit'",
      [user],
    );
    sendMessage.mockRejectedValueOnce(new Error('unknown response'));
    await drain();
    await run();
    await drain();
    expect(sendMessage).toHaveBeenCalledTimes(parts);
    expect(
      sendMessage.mock.calls.every(
        ([, text]) =>
          text.length <= 4096 && text.includes('Fonte · StakeFrame · Simulação Polymarket'),
      ),
    ).toBe(true);
    const receipts = (await service.telegramReceipts(owner, 1)).items;
    const unknown = receipts.filter((r) => r.state === 'unconfirmed');
    expect(unknown).toHaveLength(2);
    expect(unknown.find((r) => r.key === expired)?.issue).toBe('confirmation-timeout');
    expect(receipts.filter((r) => r.state === 'sent')).toHaveLength(parts - 2);
    expect(await service.retryTelegramReceipt(owner, expired)).toEqual({ queued: false });
    expect(await service.reviewTelegramReceipt(otherContext, expired)).toEqual({ reviewed: false });
    expect(await service.reviewTelegramReceipt(owner, expired)).toEqual({ reviewed: true });
    expect(await service.reviewTelegramReceipt(owner, expired)).toEqual({ reviewed: false });
    const part = (await read()).find((b) => b.kind === 'hourly')!.items[0]!;
    expect(part.state).toBe('unconfirmed');
    expect(part.reviewed).toBeGreaterThan(0);
    await database.pool.query(
      "delete from integration.polymarket_paper_telegram_delivery where user_id=$1 and event_kind='entry' and trial_part=1",
      [user],
    );
    expect((await read()).find((b) => b.kind === 'entry')!.incomplete).toBe(true);
    await drain();
    expect(sendMessage).toHaveBeenCalledTimes(parts);
    // Intentionally move just the embedded entry time. The SQL ledger
    // still has the entry in this window, so a second pass must flag it.
    await database.pool.query(
      `update integration.polymarket_trial_pick set data=jsonb_set(data,'{at}',to_jsonb($2::bigint)) where user_id=$1 and token='44'`,
      [user, cut + 310000],
    );
    await sendTrialReports(database, config, cut, created, cut + 360000, 0, 1000, 1);
    const current = await service.telegramReceipts(owner, 1);
    expect(
      current.items.find((i) => i.trial?.at === cut + 300000)?.trial?.audit?.differences,
    ).toEqual(['Entradas', 'Valor de entrada', 'Taxas']);
  });

  it('isolates Telegram receipts and requeues only a definitive failure once', async () => {
    const key = 'd'.repeat(64);
    await database.pool.query(
      `insert into integration.polymarket_paper_telegram_delivery
      (user_id,event_key,event_kind,position_order_id,delivery_state,attempts,chat_id,message_text)
      values($1,$2,'close','audit-order','failed',2,123456,'sample')`,
      [context.userId, key],
    );
    const list = await service.telegramReceipts(context, 1, 'audit-order');
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      key,
      kind: 'close',
      canRetry: true,
      destination: '•••456',
      orderId: 'audit-order',
    });
    expect(list.items[0]).not.toHaveProperty('message_text');
    const trialKey = 'e'.repeat(64);
    await database.pool.query(
      `insert into integration.polymarket_paper_telegram_delivery
      (user_id,event_key,trial_created,delivery_state,attempts)
      values($1,$2,123,'sent',1)`,
      [context.userId, trialKey],
    );
    const focused = await service.telegramReceipts(context, 1, 'audit-order', true, 'real', key);
    expect(focused).toEqual(list);
    expect(
      (await service.telegramReceipts(context, 1, undefined, false, 'test', key)).items,
    ).toEqual([]);
    expect(
      (await service.telegramReceipts(context, 1, undefined, false, 'test', trialKey)).items[0]
        ?.kind,
    ).toBe('trial-delay');
    expect(
      (await service.telegramReceipts(context, 1, undefined, false, 'real', trialKey)).items,
    ).toEqual([]);
    expect(
      (await service.telegramReceipts(otherContext, 1, undefined, false, undefined, key)).items,
    ).toEqual([]);
    expect(
      (await service.telegramReceipts(context, 1, undefined, true)).items.map((x) => x.key),
    ).toContain(key);
    expect((await service.telegramReceipts(otherContext, 1, undefined, true)).items).toEqual([]);
    expect((await service.telegramReceipts(otherContext, 1, 'audit-order')).items).toEqual([]);
    expect(await service.retryTelegramReceipt(otherContext, key)).toEqual({ queued: false });
    const retry = await Promise.all([
      service.retryTelegramReceipt(context, key),
      service.retryTelegramReceipt(context, key),
    ]);
    expect(retry.filter((x) => x.queued)).toHaveLength(1);
    expect(
      (await service.telegramReceipts(context, 1, undefined, true)).items.map((x) => x.key),
    ).not.toContain(key);
    await database.pool.query(
      "update integration.polymarket_paper_telegram_delivery set delivery_state='unconfirmed' where user_id=$1 and event_key=$2",
      [context.userId, key],
    );
    expect(await service.retryTelegramReceipt(context, key)).toEqual({ queued: false });
  });

  it('permite salvar mais de dez favoritos por usuário', async () => {
    for (let index = 0; index < 12; index += 1)
      await service.addFavorite(context, context.userId, {
        proxyWallet: wallet(100 + index),
        userName: `trader_${index}`,
      });
    const list = await service.listFavorites(context, context.userId);
    expect(list.used).toBe(12);
    expect(list.limit).toBeNull();
  });

  it('sincroniza o estado simulado por conta e rejeita revisão obsoleta', async () => {
    const state = { settings: { stake: 5 }, startedAt: null, entries: [] };
    const initial = await service.paperState(context);
    expect(initial.state).toBeNull();
    const saved = await service.paperState(context, { revision: initial.revision, state });
    expect(saved.saved).toBe(true);
    const stale = await service.paperState(context, {
      revision: initial.revision,
      state: { ...state, startedAt: 1 },
    });
    expect(stale.saved).toBe(false);
    expect(stale.state).toEqual(state);
    expect((await service.paperState(otherContext)).state).toBeNull();
  });

  it('registra somente regras aceitas pela web sem guardar identificadores de destino', async () => {
    const account = await organizationFor('central-history');
    const state = { settings: { stake: 3, telegramChatId: 22 }, startedAt: null, entries: [] };
    await service.paperState(account, { revision: 0, state });
    const next = { ...state, settings: { stake: 4, telegramChatId: 33 } };
    expect((await service.paperState(account, { revision: 1, state: next })).saved).toBe(true);
    expect((await service.paperState(account, { revision: 1, state })).saved).toBe(false);
    await service.paperState(account, { revision: 2, state }, true);
    const trail = await database.pool.query(
      "select web_settings->'changes' as log from core.onboarding_state where user_id=$1",
      [account.userId],
    );
    expect(trail.rows[0].log).toEqual([
      { at: expect.any(Number), rule: 'stake', before: 3, after: 4 },
    ]);
  });
  it('mantém o arquivamento da conta quando o executor atualiza a posição', async () => {
    const owner = await organizationFor('archived-bet');
    const entry = {
      id: 'entry',
      orderId: 'order',
      token: 'token',
      wallet: wallet(13),
      market: 'A x B',
      trader: 'Trader',
      side: 'A',
      at: 1000,
      odd: 2,
      stake: 5,
      shares: 10,
    };
    const annotations = {
      order: {
        label: '',
        sport: '',
        note: 'Revisada',
        signalSource: 'Pomet Chasing' as const,
        archived: true,
        startsAt: '2026-12-10T12:00:00Z',
      },
    };
    const state = { settings: {}, startedAt: null, entries: [] };
    const saved = await service.paperState(owner, {
      revision: 0,
      state: { ...state, real: { requestedAt: 1000, entries: [entry], annotations } },
    });
    expect(saved.saved).toBe(true);

    const updated = await service.paperState(
      owner,
      {
        revision: saved.revision,
        state: { ...state, real: { requestedAt: 1000, entries: [{ ...entry, pnl: 5 }] } },
      },
      true,
    );
    expect(updated).toMatchObject({
      saved: true,
      state: { real: { entries: [{ orderId: 'order', pnl: 5 }], annotations } },
    });
  });

  it('preserva os saldos autenticados quando o usuário salva regras pelo navegador', async () => {
    const owner = await organizationFor('wallet-balances');
    const balances = { checkedAt: 1234, available: 41.5, portfolio: 70 };
    const dailyEquity = {
      wallet: '0x' + 'a'.repeat(40),
      samples: [{ day: '1969-12-31', ...balances }],
    };
    const state = {
      settings: { stake: 5 },
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries: [], balances, dailyEquity },
    };
    const submitted = await service.paperState(owner, { revision: 0, state });
    expect(submitted.saved).toBe(true);
    expect(submitted.state).not.toHaveProperty('real.balances');
    expect(submitted.state).not.toHaveProperty('real.dailyEquity');
    const fromExecutor = await service.paperState(owner, { revision: 1, state }, true);
    expect(fromExecutor.state).toMatchObject({ real: { balances } });
    const edited = await service.paperState(owner, {
      revision: 2,
      state: {
        ...state,
        settings: { stake: 8 },
        real: {
          ...state.real,
          balances: { ...balances, portfolio: 400 },
          dailyEquity: { ...dailyEquity, samples: [] },
        },
      },
    });
    expect(edited).toMatchObject({
      saved: true,
      state: { settings: { stake: 8 }, real: { balances, dailyEquity } },
    });
    expect(await service.paperState(owner)).toMatchObject({ state: { real: { balances } } });
  });

  it('keeps executor decisions on a settings save from an earlier browser version', async () => {
    const owner = await organizationFor('browser-compatible-decisions');
    await database.pool.query(
      'insert into integration.polymarket_paper_executor (user_id,token_hash) values ($1,$2)',
      [owner.userId, '8'.repeat(64)],
    );
    const signal = {
      id: 's1',
      token: '42',
      wallet: wallet(12),
      market: 'A vs B',
      side: 'A',
      trader: 'Tipster',
      at: 12345,
      stake: 5,
      odd: 2,
      reason: 'Saldo insuficiente',
    };
    const state = {
      startedAt: null,
      settings: { stake: 5 },
      entries: [],
      real: { requestedAt: 12300, entries: [] },
    };
    const recorded = {
      blockedSignals: [signal],
      rejected: [{ ...signal, id: 's2', reason: 'Odd fora da faixa' }],
      liquidityQueue: [
        {
          account: wallet(12),
          trade: {
            id: 'queued',
            wallet: signal.wallet,
            timestamp: 20,
            market: signal.market,
            eventSlug: 'a-vs-b',
            tokenId: signal.token,
            outcome: signal.side,
            side: 'BUY' as const,
            price: 0.5,
            quantity: 10,
            tags: [],
            exposure: null,
          },
          queuedAt: 21_000,
          expiresAt: 920_000,
        },
      ],
    };
    await service.paperState(
      owner,
      { revision: 0, state: { ...state, real: { ...state.real, ...recorded } } },
      true,
    );
    const edited = await service.paperState(owner, {
      revision: 1,
      state: { ...state, settings: { stake: 8 } },
    });
    expect(edited).toMatchObject({
      saved: true,
      state: { settings: { stake: 8 }, real: recorded },
    });
    const forged = await service.paperState(owner, {
      revision: 2,
      state: { ...state, real: { ...state.real, liquidityQueue: [] } },
    });
    expect(forged.state?.real?.liquidityQueue).toEqual(recorded.liquidityQueue);
    const paused = await service.paperState(owner, {
      revision: 3,
      state: { ...state, real: { ...state.real, requestedAt: null } },
    });
    expect(paused.state?.real?.liquidityQueue).toBeUndefined();
  });

  it('apenas o executor pode gravar o histórico financeiro sincronizado', async () => {
    const owner = await organizationFor('bankroll-sync');
    const movement = {
      id: randomUUID(),
      kind: 'deposit' as const,
      amount: 25,
      at: 2000,
      transactionHash: '0x' + 'a'.repeat(64),
    };
    const state = {
      settings: { bankrollImportFrom: 1000 },
      startedAt: null,
      entries: [],
      bankroll: {
        initial: 423.12,
        movements: [],
        sync: { wallet: wallet(12), from: 1000, checkedAt: 2500 },
      },
    };
    const browser = await service.paperState(owner, { revision: 0, state });
    expect(browser).toMatchObject({
      revision: 1,
      saved: true,
      state: { bankroll: { initial: 423.12, movements: [] } },
    });
    expect(browser.state).not.toHaveProperty('bankroll.sync');

    await database.pool.query(
      'insert into integration.polymarket_paper_executor (user_id,token_hash) values ($1,$2)',
      [owner.userId, 'b'.repeat(64)],
    );
    const manual = await service.paperState(owner, {
      revision: 1,
      state: {
        ...state,
        settings: {},
        bankroll: { ...state.bankroll, movements: [movement] },
      },
    });
    expect(manual).toMatchObject({
      saved: true,
      revision: 2,
      state: {
        settings: { bankrollImportFrom: 1000 },
        bankroll: { initial: 423.12, movements: [] },
      },
    });
    expect(manual.state).not.toHaveProperty('bankroll.sync');

    const executor = await service.paperState(
      owner,
      { revision: 2, state: { ...state, bankroll: { ...state.bankroll, movements: [movement] } } },
      true,
    );
    expect(executor).toMatchObject({
      revision: 3,
      saved: true,
      state: { bankroll: { ...state.bankroll, movements: [movement] } },
    });

    const updated = await service.paperState(owner, {
      revision: 3,
      state: { startedAt: null, entries: [], settings: { stake: 5 } },
    });
    expect(updated).toMatchObject({
      revision: 4,
      saved: true,
      state: {
        settings: { stake: 5, bankrollImportFrom: 1000 },
        bankroll: { ...state.bankroll, movements: [movement] },
      },
    });
  });

  it('autentica o executor com o hash exato e registra a última consulta', async () => {
    const hash = '1'.repeat(64);
    await database.pool.query(
      'insert into integration.polymarket_paper_executor (user_id,token_hash) values ($1,$2)',
      [context.userId, hash],
    );
    expect(await service.authenticatePaperExecutor('2'.repeat(64), true)).toBeNull();
    expect(await service.paperExecutorStatus(otherContext.userId)).toBeNull();
    expect(await service.botUptime(otherContext)).toEqual({
      status: 'unconfigured',
      minutes: null,
    });
    expect(await service.authenticatePaperExecutor(hash, true)).toEqual(context);
    expect((await service.paperExecutorStatus(context.userId))?.lastSeenAt).toBeTruthy();
    const snapshot = await service.paperState(context);
    const state = {
      settings: {},
      entries: [],
      startedAt: null,
      real: { requestedAt: Date.now() - 48 * 3_600_000, entries: [] },
    };
    await service.paperState(context, { revision: snapshot.revision, state });
    await database.pool.query(
      `update integration.polymarket_paper_executor set online_since=now()-interval '1 day 2 hours 3 minutes'
       where user_id=$1`,
      [context.userId],
    );
    await service.authenticatePaperExecutor(hash, true);
    expect(await service.botUptime(context)).toEqual({ status: 'online', minutes: 1563 });
    await database.pool.query(
      `update integration.polymarket_paper_executor set last_seen_at=now()-interval '3 minutes'
       where user_id=$1`,
      [context.userId],
    );
    expect(await service.botUptime(context)).toEqual({ status: 'offline', minutes: null });
    await service.authenticatePaperExecutor(hash, true);
    expect(await service.botUptime(context)).toEqual({ status: 'online', minutes: 0 });
    await service.paperState(context, {
      revision: snapshot.revision + 1,
      state: { ...state, real: { requestedAt: null, entries: [] } },
    });
    expect(await service.botUptime(context)).toEqual({ status: 'paused', minutes: null });
  });

  it('cada conta tem sua própria lista', async () => {
    for (let index = 0; index < POLYMARKET_FAVORITES_LIMIT; index += 1)
      await service.addFavorite(otherContext, otherContext.userId, {
        proxyWallet: wallet(300 + index),
        userName: `outro_${index}`,
      });
    const other = await service.listFavorites(otherContext, otherContext.userId);
    expect(other.used).toBe(POLYMARKET_FAVORITES_LIMIT);
    // E o usuário cheio continua cheio: as listas NÃO se misturam.
    expect((await service.listFavorites(context, context.userId)).used).toBe(12);
  });

  it('re-favoritar devolve o MESMO registro, e a lista não cresce', async () => {
    const before = await service.listFavorites(context, context.userId);
    const again = await service.addFavorite(context, context.userId, {
      proxyWallet: before.favorites[0]!.proxyWallet,
      userName: 'outro nome',
    });
    expect(again.created).toBe(false);
    expect(again.favorite.id).toBe(before.favorites[0]!.id);
    // O nome NÃO foi sobrescrito: o que a origem publicou é o que fica.
    expect(again.favorite.userName).toBe(before.favorites[0]!.userName);
    expect((await service.listFavorites(context, context.userId)).used).toBe(before.used);
  });

  it('salva Esportes e e-sports e a pausa individual do favorito', async () => {
    const current = await service.listFavorites(context, context.userId);
    const favorite = current.favorites[0]!;
    expect(
      await service.setFavoriteTipCategory(
        context,
        context.userId,
        favorite.proxyWallet,
        'SPORTS_AND_ESPORTS',
        true,
      ),
    ).toBe(true);
    const saved = await service.listFavorites(context, context.userId);
    expect(saved.favorites.find((item) => item.id === favorite.id)?.tipCategory).toBe(
      'SPORTS_AND_ESPORTS',
    );
    expect(saved.favorites.find((item) => item.id === favorite.id)?.alertsPaused).toBe(true);
    await service.setFavoriteTipCategory(
      context,
      context.userId,
      favorite.proxyWallet,
      favorite.tipCategory ?? 'ALL',
      false,
    );
  });

  it('remover o que não está nos favoritos é recusa, não sucesso silencioso', async () => {
    await expect(
      service.removeFavorite(context, context.userId, wallet(999)),
    ).rejects.toMatchObject({ code: 'FAVORITE_NOT_FOUND' });
  });

  // -------------------------------------------------------------------------
  // 2) Favoritar não ativa alerta
  // -------------------------------------------------------------------------
  it('favoritar NENHUM usuário cria configuração de alerta', async () => {
    const fresh = await organizationFor('fresh');
    await service.addFavorite(fresh, fresh.userId, {
      proxyWallet: wallet(400),
      userName: 'somente favorito',
    });
    // A configuração ausente responde o PADRÃO do produto, e o padrão é
    // DESLIGADO. A linha na tabela também não existe — nada foi criado.
    const config = await service.alertConfig(fresh, fresh.userId);
    expect(config.enabled).toBe(false);
    const rows = await database.pool.query<{ n: string }>(
      `select count(*)::text as n from integration.polymarket_alert_config
        where "organization_id"=$1 and user_id=$2`,
      [fresh.organizationId, fresh.userId],
    );
    expect(Number(rows.rows[0]!.n)).toBe(0);
  });

  it('a configuração grava é RELIDA do banco, com o limiar canônico', async () => {
    const user = await organizationFor('config');
    const saved = await service.saveAlertConfig(user, user.userId, {
      enabled: true,
      threshold: '2500.75',
      dailyLimit: 3,
    });
    expect(saved.enabled).toBe(true);
    // O `numeric(38, 18)` volta com a escala CHEIA; a leitura canonicaliza, e
    // o valor continua sendo o que foi gravado.
    expect(saved.threshold).toBe('2500.75');
    expect(saved.dailyLimit).toBe(3);
    expect(saved.windowMinutes).toBe(ALERT_WINDOW_MINUTES);
    const reread = await service.alertConfig(user, user.userId);
    expect(reread.threshold).toBe(canonicalDecimalToken('2500.750000000000000000'));
  });

  it('o CHECK do banco IMPEDE um limiar não positivo e uma janela fora do card', async () => {
    const user = await organizationFor('check');
    await expect(
      service.saveAlertConfig(user, user.userId, { enabled: true, threshold: '0' }),
    ).rejects.toMatchObject({ code: 'ALERT_CONFIG_INVALID' });
    // A janela é FIXA no banco: um INSERT direto para 15 é recusado.
    await expect(
      directInsert(
        user,
        `insert into integration.polymarket_alert_config
           (user_id,enabled,threshold,daily_limit,window_minutes)
         values ($1,false,1000,10,15)`,
        [user.userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  // -------------------------------------------------------------------------
  // 3) A janela de 5 min, a linha de base e o líquido
  // -------------------------------------------------------------------------
  it('a PRIMEIRA leitura de um favorito é linha de base e NÃO alerta', async () => {
    const user = await organizationFor('base');
    const org = systemOrganizationContext(user.organizationId);
    await service.saveAlertConfig(user, user.userId, { enabled: true, threshold: '1' });
    await preferencesQuiet(org, user.userId);
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'base' });

    await ingest('1000');
    const first = await service.runAlertsOnce(org, user.userId, at('2026-09-29T12:01:00.000Z'));
    expect(first.observed).toBe(1);
    // Limiar de 1 e mesmo assim nada: não há leitura ANTERIOR, então não há
    // delta. O volume acumulado NÃO é atividade.
    expect(first.enqueued).toBe(0);
  });

  /**
   * A preferência de silêncio do usuário, com a janela VAZIA (00:00→00:00),
   * que é a forma da F2-10 dizer "nunca silencioso".
   *
   * A escrita passa pelo contexto da organização: `notification.preference`
   * também tem `organization_id DEFAULT current_setting(...)`, então um INSERT
   * pelo pool sem contexto seria recusado por NOT NULL — e o teste estaria
   * provando a ausência de contexto em vez da regra de silêncio.
   */
  async function preferencesQuiet(org: OrganizationContext, userId: string): Promise<void> {
    await directInsert(
      org,
      `insert into notification.preference
         (user_id,timezone,quiet_hours_start,quiet_hours_end,topics)
       values ($1,'America/Sao_Paulo',0,0,'{}'::jsonb)
       on conflict ("organization_id","user_id") do update set
         quiet_hours_start=0, quiet_hours_end=0`,
      [userId],
    );
  }

  it('o DELTA da janela seguinte dispara, e a MESMA janela não', async () => {
    const user = await organizationFor('delta');
    const org = systemOrganizationContext(user.organizationId);
    await service.saveAlertConfig(user, user.userId, { enabled: true, threshold: '1000' });
    await preferencesQuiet(org, user.userId);
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'delta' });

    // Janela 12:00–12:05: primeira leitura, linha de base com volume 1000.
    await ingest('1000', '1000', '2026-09-29T12:00:00.000Z');
    await service.runAlertsOnce(org, user.userId, at('2026-09-29T12:01:00.000Z'));
    // Mesmo volume na MESMA janela: delta zero, e o job é idempotente.
    await service.runAlertsOnce(org, user.userId, at('2026-09-29T12:04:00.000Z'));

    // A origem passa a publicar 2000 em 12:05. O passe das 12:06 observa a
    // janela 12:05–12:10 e o delta contra a linha de base de 12:00 é
    // exatamente 1000 — o limiar do card.
    await ingest('2000', '1000', '2026-09-29T12:05:00.000Z');
    const fired = await service.runAlertsOnce(org, user.userId, at('2026-09-29T12:06:00.000Z'));
    expect(fired.enqueued).toBe(1);
    expect(fired.maxLatencyMs).toBeLessThanOrEqual(ALERT_LATENCY_TARGET_MS);
    // A latência MEDIDA: a janela reportada é a 12:00–12:05 (a que fechou), o
    // alerta saiu às 12:06, então 60 s — o intervalo real do worker, dentro do
    // alvo de 5 min.
    expect(fired.maxLatencyMs).toBe(60_000);

    const queued = await database.pool.query<{ n: string; scheduled_for: Date }>(
      `select count(*)::text as n, max("scheduled_for") as "scheduled_for"
         from notification.outbox
        where "organization_id"=$1 and "user_id"=$2 and topic='polymarket_activity'`,
      [org.organizationId, user.userId],
    );
    expect(Number(queued.rows[0]!.n)).toBe(1);
  });

  it('o MESMO trader na MESMA janela é alertado UMA vez (dedupe do banco)', async () => {
    const user = await organizationFor('dedupe');
    const org = systemOrganizationContext(user.organizationId);
    await service.saveAlertConfig(user, user.userId, { enabled: true, threshold: '1' });
    await preferencesQuiet(org, user.userId);
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'dedupe' });

    // A linha de base do trader é gravada na janela 13:00–13:05 com volume 1000.
    await ingest('1000', '1000', '2026-09-29T13:00:00.000Z');
    await service.runAlertsOnce(org, user.userId, at('2026-09-29T13:01:00.000Z'));
    // Na janela 13:05–13:10 o volume observado é 2000, e o delta contra a
    // janela 13:00 é exatamente 1000 (o limiar). Três passes dentro da MESMA
    // janela de observação produzem a MESMA chave de dedupe: o primeiro
    // dispara e os outros dois colidem com a chave única.
    await ingest('2000', '1000', '2026-09-29T13:05:00.000Z');
    const first = await service.runAlertsOnce(org, user.userId, at('2026-09-29T13:06:00.000Z'));
    const second = await service.runAlertsOnce(org, user.userId, at('2026-09-29T13:07:00.000Z'));
    const third = await service.runAlertsOnce(org, user.userId, at('2026-09-29T13:08:00.000Z'));
    expect(first.enqueued).toBe(1);
    expect(second.enqueued).toBe(0);
    expect(third.enqueued).toBe(0);
    const rows = await database.pool.query<{ n: string }>(
      `select count(*)::text as n from notification.outbox
        where "organization_id"=$1 and "user_id"=$2 and topic='polymarket_activity'`,
      [org.organizationId, user.userId],
    );
    expect(Number(rows.rows[0]!.n)).toBe(1);
  });

  it('a COTA DIÁRIA é contada no dia LOCAL e para de enfileirar', async () => {
    const user = await organizationFor('quota');
    const org = systemOrganizationContext(user.organizationId);
    // Cota de DOIS por dia, e silêncio NUNCA (00:00–00:00 = janela vazia).
    await service.saveAlertConfig(user, user.userId, {
      enabled: true,
      threshold: '1',
      dailyLimit: 2,
    });
    await preferencesQuiet(org, user.userId);
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'cota' });

    // Seis janelas de 5 min com alta de 1000 em cada: só DUAS entram. Cada
    // iteração observa a janela anterior, e o volume novo é ingerido ANTES do
    // passe — o instante de observação é declarado, nunca o relógio da máquina.
    let enqueued = 0;
    let skipped = 0;
    await ingest('1000', '1000', '2026-09-29T14:00:00.000Z');
    await service.runAlertsOnce(org, user.userId, at('2026-09-29T14:01:00.000Z'));
    for (let step = 1; step <= 6; step += 1) {
      const minute = 14 * 60 + step * 5;
      const hour = String(Math.floor(minute / 60)).padStart(2, '0');
      const rest = String(minute % 60).padStart(2, '0');
      const windowStart = `2026-09-29T${hour}:${rest}:00.000Z`;
      await ingest(String(1000 * (step + 1)), '1000', windowStart);
      const result = await service.runAlertsOnce(
        org,
        user.userId,
        at(`2026-09-29T${hour}:${rest}:01.000Z`),
      );
      enqueued += result.enqueued;
      skipped += result.skipped;
    }
    expect(enqueued).toBe(2);
    expect(skipped).toBeGreaterThan(0);
    // A cota é do dia LOCAL: 14:00Z é 11:00 em São Paulo, o mesmo dia civil.
    const counted = await database.pool.query<{ n: string }>(
      `select count(*)::text as n from notification.outbox
        where "organization_id"=$1 and "user_id"=$2 and topic='polymarket_activity'
          and ("scheduled_for" at time zone 'America/Sao_Paulo')::date = '2026-09-29'`,
      [org.organizationId, user.userId],
    );
    expect(Number(counted.rows[0]!.n)).toBe(2);
  });

  it('QUIET HOURS adiam o alerta em vez de descartar', async () => {
    const user = await organizationFor('quiet');
    const org = systemOrganizationContext(user.organizationId);
    await service.saveAlertConfig(user, user.userId, { enabled: true, threshold: '1' });
    // Silêncio o dia INTEIRO: a janela circular 00:00→1439 cobre todas as
    // horas do dia, e o alerta tem de ser ADIADO, nunca descartado.
    await directInsert(
      org,
      `insert into notification.preference
         (user_id,timezone,quiet_hours_start,quiet_hours_end,topics)
       values ($1,'America/Sao_Paulo',0,1439,'{}'::jsonb)
       on conflict ("organization_id","user_id") do update set
         quiet_hours_start=0, quiet_hours_end=1439`,
      [user.userId],
    );
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'quiet' });

    await ingest('1000', '1000', '2026-09-29T15:00:00.000Z');
    await service.runAlertsOnce(org, user.userId, at('2026-09-29T15:01:00.000Z'));
    await ingest('2000', '1000', '2026-09-29T15:05:00.000Z');
    // A janela reportada é 15:00–15:05 e o alerta sai às 15:06, já no silêncio:
    // ele tem de ser ADIADO, nunca descartado.
    const result = await service.runAlertsOnce(org, user.userId, at('2026-09-29T15:06:00.000Z'));
    // O alerta FOI enfileirado (descartar seria perder informação) e ficou
    // `deferred`: a decisão registra o adiamento para a auditoria.
    expect(result.enqueued).toBe(1);
    expect(result.deferred).toBe(1);
    // E ele está `pending`, nunca `delivered`: silêncio adia entrega, não marca
    // o alerta como entregue.
    const rows = await database.pool.query<{ state: string }>(
      `select state from notification.outbox
        where "organization_id"=$1 and "user_id"=$2 and topic='polymarket_activity'`,
      [org.organizationId, user.userId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.state).toBe('pending');
  });

  it('silêncio que NÃO tem saída mantém o instante: adiar para sempre seria esconder', () => {
    // Com o silêncio cobrindo o dia inteiro, `outsideQuietHours` varre 48 h e
    // não encontra minuto fora da janela. A FUNÇÃO DA F2-10 devolve o instante
    // original de propósito, e o job reavalia no passe seguinte — um alerta
    // adiado indefinidamente seria o mesmo que um alerta descartado, só mais
    // difícil de notar.
    const instant = at('2026-09-29T15:06:00.000Z');
    const outside = outsideQuietHours(instant, {
      timezone: 'America/Sao_Paulo',
      quietHoursStart: 0,
      quietHoursEnd: 1439,
    });
    expect(outside).toBe(instant);
  });

  it('alerta DESLIGADO não observa nem grava nada', async () => {
    const user = await organizationFor('off');
    const org = systemOrganizationContext(user.organizationId);
    await service.addFavorite(user, user.userId, { proxyWallet: OBSERVED, userName: 'off' });
    const result = await service.runAlertsOnce(org, user.userId, at('2026-09-29T16:01:00.000Z'));
    expect(result).toEqual({ observed: 0, enqueued: 0, skipped: 0, deferred: 0, maxLatencyMs: 0 });
    const rows = await database.pool.query<{ n: string }>(
      `select count(*)::text as n from integration.polymarket_activity_window
        where "organization_id"=$1 and user_id=$2`,
      [org.organizationId, user.userId],
    );
    expect(Number(rows.rows[0]!.n)).toBe(0);
  });

  it('o job de UM tenant não vê o favorito de OUTRO', async () => {
    const mine = await organizationFor('iso-a');
    const theirs = await organizationFor('iso-b');
    await service.saveAlertConfig(mine, mine.userId, { enabled: true, threshold: '1' });
    await preferencesQuiet(systemOrganizationContext(mine.organizationId), mine.userId);
    // O favorito de A; o job roda no contexto de B, que não o tem.
    await service.addFavorite(mine, mine.userId, { proxyWallet: OBSERVED, userName: 'iso' });
    const other = await service.runAlertsOnce(
      systemOrganizationContext(theirs.organizationId),
      theirs.userId,
      at('2026-09-29T17:01:00.000Z'),
    );
    expect(other.observed).toBe(0);
    expect((await service.listFavorites(theirs, theirs.userId)).used).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 4) O Composite Score: versão, recusa e paralelo
  // -------------------------------------------------------------------------
  it('o score é VERSIONADO: duas execuções gravam 1 e 2, sem sobrescrever', async () => {
    const first = await service.runScore(at('2026-09-29T12:00:00.000Z'));
    const second = await service.runScore(at('2026-09-29T12:05:00.000Z'));
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    const rows = await database.pool.query<{ version: string; score: string | null }>(
      `select version::text as version, score::text as score
         from integration.polymarket_score_run order by version asc`,
    );
    // As DUAS versões coexistem: é isso que torna o histórico confiável.
    expect(rows.rows.map((row) => row.version)).toEqual(['1', '2']);
    // E a completude gravada pela F2-14 é a que a versão carrega.
    expect(rows.rows[0]!.score).not.toBeNull();
  });

  it('com a série TRUNCADA, a versão é gravada COM a recusa', async () => {
    const store = createPolymarketStore(database);
    const seriesId = await store.upsertSeries({
      window: WINDOW,
      windowFrom: at('2026-04-01T00:00:00Z'),
      windowTo: at('2026-09-29T00:00:00Z'),
      backfillFrom: '2026-04-01',
    });
    await store.closeSeries({
      seriesId,
      window: WINDOW,
      status: 'truncated',
      cursor: 0,
      quantity: 1,
      pages: 1,
      failedPages: 0,
      errors: [],
    });
    const run = await service.runScore(at('2026-09-29T12:10:00.000Z'));
    expect(run.eligible).toBe(false);
    const row = (
      await database.pool.query<{
        score: string | null;
        eligible: boolean;
        reason: string;
        series_status: string;
        traders: number;
        digest: string;
      }>(
        `select score::text as score,eligible,reason,"series_status",traders,digest
           from integration.polymarket_score_run where version=$1`,
        [run.version],
      )
    ).rows[0]!;
    // A avaliação ACONTECEU e foi recusada: existe versão, com motivo, e o
    // score é `null` (não zero, que seria um score que ninguém calculou).
    expect(row.score).toBeNull();
    expect(row.eligible).toBe(false);
    expect(row.reason).toContain('truncada ou incompleta');
    expect(row.series_status).toBe('truncated');
    expect(row.digest).toBe('0'.repeat(64));
    const observed = await database.pool.query<{ n: number }>(
      `select count(*)::int n from integration.polymarket_trader
       where category='OVERALL' and time_period='MONTH' and order_by='PNL'`,
    );
    expect(row.traders).toBe(observed.rows[0]!.n);
    expect(row.traders).toBeGreaterThan(0);
    // Devolve a série para `complete` para não afetar os testes seguintes.
    await store.closeSeries({
      seriesId,
      window: WINDOW,
      status: 'complete',
      cursor: 0,
      quantity: 1,
      pages: 1,
      failedPages: 0,
      errors: [],
    });
  });

  it('o CHECK do banco RECUSA um score sem motivo de recusa', async () => {
    // A invariante é ilegível se não for o banco que a impõe: `eligible = false`
    // com `reason = null` seria um score recusado que ninguém sabe por quê.
    await expect(
      database.pool.query(
        `insert into integration.polymarket_score_run
           (category,time_period,order_by,version,series_status,score,eligible,reason,components,traders,digest,computed_at)
         values ('OVERALL','MONTH','PNL',999,'truncated',null,false,null,'[]'::jsonb,1,$1,now())`,
        ['d'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('a versão do score é ÚNICA por janela: o índice único decide', async () => {
    await expect(
      database.pool.query(
        `insert into integration.polymarket_score_run
           (category,time_period,order_by,version,series_status,score,eligible,reason,components,traders,digest,computed_at)
         values ('OVERALL','MONTH','PNL',1,'complete',0.5,true,null,'[]'::jsonb,1,$1,now())`,
        ['e'.repeat(64)],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('a 0029 está no journal, em ordem e com idx coerente', async () => {
    // O número é RESERVADO para esta tarefa: se outra branch tivesse tomado a
    // 0029, este teste falharia com a tag errada em vez de deixar a colisão
    // passar despercebida.
    const journal = JSON.parse(
      readFileSync(
        new URL('../../packages/db/migrations/meta/_journal.json', import.meta.url),
        'utf8',
      ),
    ) as { entries: { idx: number; tag: string }[] };
    // A 0029 NÃO é mais a última: a STK-F2-17 acrescenta a 0030 depois dela.
    // A asserção é sobre a POSIÇÃO DECLARADA no `idx` e sobre a coerência do
    // journal inteiro, que é o que a 0029 pediu — e não sobre "é a última
    // entrada", que quebraria a cada migração seguinte e obrigaria este teste
    // a ser editado a cada card novo. É o mesmo critério que a 0025 e a 0027
    // já usam.
    const favorites = journal.entries.findIndex(
      (entry) => entry.tag === '0029_polymarket_favorites',
    );
    expect(favorites).toBeGreaterThan(0);
    expect(journal.entries[favorites]!.idx).toBe(favorites);
    // Nenhuma entrada fora da sua posição: é o que torna confiável o replay de
    // prefixo do migrador.
    expect(journal.entries.every((entry, index) => entry.idx === index)).toBe(true);
  });
});
