import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// IMPORTANTE: a rota resolve '@stakeframe/db' pelo exports do pacote (dist).
// O harness importa o MESMO arquivo dist para que `instanceof FinanceError`
// se comporte como em produção (src × dist são classes diferentes).
import {
  createDatabase,
  createFinanceService,
  createImportService,
  requireDatabaseUrl,
  type Database,
  type FinanceService,
  type ImportService,
  type OrganizationContext,
} from '../../packages/db/dist/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';
import { createApp } from '../../apps/api/src/app.js';
import type { OwnerAuth } from '../../apps/api/src/auth.js';

// STK-G0-19-R10 — ATOMICIDADE das ações de rascunho: efeito (inbox), auditoria,
// outbox e RECIBO na MESMA transação/cliente; concorrência com a mesma chave
// converge; recibo adulterado falha fechado e sanitizado; schema/migração 0013
// alinhados (jsonb, checks, PK, RLS) e upgrade 0012→0013 replay limpo.

const source = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(source, { statementTimeoutMs: 30_000 });
const image = readFileSync(new URL('../fixtures/ai/synthetic-ticket.png', import.meta.url));
let database: Database;
let finance: FinanceService;
let imports: ImportService;
let tenantContext: OrganizationContext;
let app: ReturnType<typeof createApp>;
let name: string;
const session = { cookie: 'session=fake', origin: 'https://stakeframe.test' };
const houseId = async (house = 'Bet365') =>
  (await finance.workspace(tenantContext)).catalog.find((c) => c.name === house)!.id;
const upload = async () =>
  (
    await imports.upload(tenantContext, randomUUID(), {
      image: image.toString('base64'),
      caption: 'Tipster\nBet365',
    })
  ).id;
const draftExtraction = {
  reference: 'FICTICIO',
  placedAtText: '17/09/2026 10:00',
  currency: 'BRL',
  stake: '100.00',
  odds: '2.00',
  potentialReturn: null,
  freebet: null,
  selections: [
    {
      event: 'A x B',
      sport: 'Futebol',
      market: 'Resultado',
      selection: 'A',
      odds: null,
      eventDateText: null,
    },
  ],
  warnings: [],
};
const seedExtraction = (id: string) =>
  database.pool.query('update integration.inbox set extraction=$2::jsonb where id=$1', [
    id,
    JSON.stringify({ extraction: draftExtraction }),
  ]);
async function bindTelegram(id: string) {
  await database.pool.query(
    'update integration.inbox set telegram_chat_id=42,telegram_source_message_id=901,telegram_processing_message_id=900,telegram_result_message_id=902,telegram_sync_state=$2 where id=$1',
    [id, 'pending'],
  );
}
const inboxRow = async (id: string) =>
  (
    await database.pool.query<{ version: number; book_origin: string | null }>(
      'select version, bet_origin as book_origin from integration.inbox where id=$1',
      [id],
    )
  ).rows[0]!;
const count = async (query: string, params: unknown[]) =>
  Number((await database.pool.query<{ n: string }>(query, params)).rows[0]!.n);
const auditCount = (id: string) =>
  count(
    "select count(*)::text as n from finance.audit where type='import.draft_update' and entity_id=$1",
    [id],
  );
const outboxCount = (id: string) =>
  count('select count(*)::text as n from integration.telegram_outbox where inbox_id=$1', [id]);
const receiptCount = (key: string) =>
  count('select count(*)::text as n from integration.import_action_receipt where key=$1', [key]);

beforeEach(async () => {
  name = `stk_action_atomic_${randomUUID().replaceAll('-', '')}`;
  if (!/^stk_action_atomic_[a-f0-9]{32}$/.test(name)) throw new Error('INVALID_TEST_DATABASE');
  await admin.pool.query(`CREATE DATABASE "${name}"`);
  const url = new URL(source);
  url.pathname = `/${name}`;
  database = createDatabase(url.toString());
  finance = createFinanceService(database);
  await migrateLocalDatabase(database);
  await database.pool.query(
    "insert into auth.\"user\"(id,name,email) values('fixture-owner','Fixture Owner','fixture-owner@stk.test') on conflict (id) do nothing",
  );
  tenantContext = await finance.ensureContext('fixture-owner');
  imports = createImportService(database);
  await finance.command(tenantContext, randomUUID(), {
    type: 'bankroll.initialize',
    reserve: '500.00',
    balances: [{ bookmakerId: await houseId(), amount: '500.00' }],
    unitPercent: '1.00',
    expectedVersion: (await finance.workspace(tenantContext)).version,
  });
  const getOwner = vi.fn(async (headers: Headers) =>
    headers.get('cookie')?.includes('session=fake')
      ? { user: { id: 'fixture-owner' }, status: 'active' }
      : null,
  );
  app = createApp({
    checkDatabase: database.check,
    ownerAuth: { origin: 'https://stakeframe.test', getOwner } as unknown as OwnerAuth,
    finance,
    imports,
  });
});
afterEach(async () => {
  await app?.close();
  await database?.close();
  if (/^stk_action_atomic_[a-f0-9]{32}$/.test(name))
    await admin.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
});
afterAll(async () => {
  await admin.close();
});

describe('atomicidade das ações de rascunho (R10)', () => {
  it('reverts inbox, audit and outbox when the receipt write fails — and a later retry applies', async () => {
    const id = await upload();
    await seedExtraction(id);
    await bindTelegram(id);
    await database.pool.query(
      "create or replace function integration.fixture_fail_receipt() returns trigger language plpgsql as $$ begin if NEW.actor = 'FIXTURE_RECEIPT_FAIL' then raise exception 'TEST_FORCED_RECEIPT_FAILURE'; end if; return NEW; end $$; drop trigger if exists fixture_fail_receipt on integration.import_action_receipt; create trigger fixture_fail_receipt before insert on integration.import_action_receipt for each row execute function integration.fixture_fail_receipt();",
    );
    const key = randomUUID();
    await expect(
      imports.applyBookmaker(
        tenantContext,
        id,
        { version: 1, bookmakerId: await houseId('Superbet') },
        'FIXTURE_RECEIPT_FAIL',
        key,
      ),
    ).rejects.toThrow(/TEST_FORCED_RECEIPT_FAILURE|INVALID/);
    expect((await inboxRow(id)).version).toBe(1);
    expect(await auditCount(id)).toBe(0);
    expect(await outboxCount(id)).toBe(0);
    expect(await receiptCount(key)).toBe(0);
    // Retry legítimo (mesma intenção, falha anterior não deixou resíduo).
    const retried = await imports.applyBookmaker(
      tenantContext,
      id,
      { version: 1, bookmakerId: await houseId('Superbet') },
      'web',
      key,
    );
    expect(retried.version).toBe(2);
    expect((await inboxRow(id)).version).toBe(2);
    expect(await auditCount(id)).toBe(1);
    expect(await outboxCount(id)).toBe(1);
    expect(await receiptCount(key)).toBe(1);
  });

  it('converges two concurrent calls with the same key and body into one effect and the same result', async () => {
    const id = await upload();
    await seedExtraction(id);
    await bindTelegram(id);
    const key = randomUUID();
    const input = { version: 1, bookmakerId: await houseId('Superbet') };
    const [first, second] = await Promise.all([
      imports.applyBookmaker(tenantContext, id, input, 'web', key),
      imports.applyBookmaker(tenantContext, id, input, 'web', key),
    ]);
    expect(first).toEqual(second);
    expect(first.version).toBe(2);
    expect((await inboxRow(id)).version).toBe(2);
    expect(await auditCount(id)).toBe(1);
    expect(await outboxCount(id)).toBe(1);
    expect(await receiptCount(key)).toBe(1);
  });

  it('conflicts on the same key with a different body and still demands the current version for new keys', async () => {
    const id = await upload();
    await seedExtraction(id);
    const key = randomUUID();
    const superbet = await houseId('Superbet');
    const bet365 = await houseId();
    const applied = await imports.applyBookmaker(
      tenantContext,
      id,
      { version: 1, bookmakerId: superbet },
      'web',
      key,
    );
    expect(applied.version).toBe(2);
    await expect(
      imports.applyBookmaker(tenantContext, id, { version: 1, bookmakerId: bet365 }, 'web', key),
    ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    // Chave nova continua exigindo a versão atual.
    await expect(
      imports.applyBookmaker(
        tenantContext,
        id,
        { version: 1, bookmakerId: bet365 },
        'web',
        randomUUID(),
      ),
    ).rejects.toThrow('VERSION_CONFLICT');
    expect((await inboxRow(id)).version).toBe(2);
  });

  it('covers origin and event on the draft path with the same atomic guarantees', async () => {
    // Origin (corpo repetido byte a byte para o replay do mesmo pedido).
    {
      const id = await upload();
      await seedExtraction(id);
      await bindTelegram(id);
      const key = randomUUID();
      const applied = await imports.applyOrigin(
        tenantContext,
        id,
        { version: 1, kind: 'real' },
        'web',
        key,
      );
      expect(applied.version).toBe(2);
      const replay = await imports.applyOrigin(
        tenantContext,
        id,
        { version: 1, kind: 'real' },
        'web',
        key,
      );
      expect(replay).toEqual(applied);
      expect(await receiptCount(key)).toBe(1);
      expect((await inboxRow(id)).version).toBe(2);
      expect(await auditCount(id)).toBe(1);
    }
    // Event (mesma seleção e MESMO instante no pedido e no replay).
    {
      const id = await upload();
      await seedExtraction(id);
      await bindTelegram(id);
      const key = randomUUID();
      const selectionId = randomUUID();
      const eventAt = new Date().toISOString();
      const applied = await imports.applyEvent(
        tenantContext,
        id,
        { version: 1, selectionId, eventAt },
        'web',
        key,
      );
      expect(applied.version).toBe(2);
      const replay = await imports.applyEvent(
        tenantContext,
        id,
        { version: 1, selectionId, eventAt },
        'web',
        key,
      );
      expect(replay).toEqual(applied);
      expect(await receiptCount(key)).toBe(1);
      expect((await inboxRow(id)).version).toBe(2);
      expect(await auditCount(id)).toBe(1);
    }
  });

  it('receives the receipt on a retry after a lost response without duplicating effects (integrated)', async () => {
    const id = await upload();
    await seedExtraction(id);
    await bindTelegram(id);
    const key = randomUUID();
    const payload = { version: 1, bookmakerId: await houseId('Superbet') };
    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${id}/bookmaker`,
      headers: { ...session, 'content-type': 'application/json', 'idempotency-key': key },
      payload,
    });
    expect(first.statusCode).toBe(200);
    // A resposta se perdeu: o cliente repete o MESMO pedido (versão já antiga).
    const retry = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${id}/bookmaker`,
      headers: { ...session, 'content-type': 'application/json', 'idempotency-key': key },
      payload,
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect((await inboxRow(id)).version).toBe(2);
    expect(await auditCount(id)).toBe(1);
    expect(await outboxCount(id)).toBe(1);
    expect(await receiptCount(key)).toBe(1);
  });

  it('fails closed and sanitized when the stored receipt is adulterated', async () => {
    const id = await upload();
    await seedExtraction(id);
    const key = randomUUID();
    await imports.applyOrigin(tenantContext, id, { version: 1, kind: 'real' }, 'web', key);
    await database.pool.query(
      'update integration.import_action_receipt set result=\'"garbage"\'::jsonb where key=$1',
      [key],
    );
    await expect(
      imports.applyOrigin(tenantContext, id, { version: 1, kind: 'real' }, 'web', key),
    ).rejects.toThrow('INVALID_FINANCIAL_OPERATION');
    expect((await inboxRow(id)).version).toBe(2);
  });

  it('keeps receipts isolated by organization (RLS)', async () => {
    const id = await upload();
    await seedExtraction(id);
    const key = randomUUID();
    await imports.applyOrigin(tenantContext, id, { version: 1, kind: 'real' }, 'web', key);
    await database.pool.query(
      "insert into auth.\"user\"(id,name,email) values('fixture-other','Fixture Other','fixture-other@stk.test') on conflict (id) do nothing",
    );
    const otherContext = await finance.ensureContext('fixture-other');
    const seen = await database.pool.query(
      'select 1 from integration.import_action_receipt where organization_id=$1 and key=$2',
      [otherContext.organizationId, key],
    );
    expect(seen.rowCount).toBe(0);
  });
});

describe('schema, migration e upgrade da 0013 (R10)', () => {
  it('declares the receipt table in the drizzle schema with jsonb result and checks', async () => {
    const { importActionReceipt } = await import('../../packages/db/src/inbox-schema.js');
    const table = importActionReceipt as unknown as Record<symbol, unknown>;
    expect(table[Symbol.for('drizzle:Name')]).toBe('import_action_receipt');
    const columns = table[Symbol.for('drizzle:Columns')] as Record<string, { name: string }>;
    const names = Object.values(columns).map((column) => column.name);
    for (const expected of [
      'organization_id',
      'key',
      'action',
      'actor',
      'hash',
      'result',
      'created_at',
      'updated_at',
    ])
      expect(names).toContain(expected);
  });

  it('matches migration 0013: jsonb result, sha256/actor checks, composite pk and RLS', async () => {
    const column = (
      await database.pool.query<{ data_type: string }>(
        "select data_type from information_schema.columns where table_schema='integration' and table_name='import_action_receipt' and column_name='result'",
      )
    ).rows[0]!;
    expect(column.data_type).toBe('jsonb');
    const checks = (
      await database.pool.query<{ conname: string }>(
        "select conname from pg_constraint where conrelid='integration.import_action_receipt'::regclass and contype='c'",
      )
    ).rows.map((row) => row.conname);
    expect(checks).toContain('import_action_receipt_action_check');
    expect(checks.some((entry) => entry.includes('hash'))).toBe(true);
    expect(checks.some((entry) => entry.includes('actor'))).toBe(true);
    const pk = (
      await database.pool.query<{ conname: string }>(
        "select conname from pg_constraint where conrelid='integration.import_action_receipt'::regclass and contype='p'",
      )
    ).rows[0]!;
    expect(pk.conname).toBe('import_action_receipt_pk');
    const rls = (
      await database.pool.query<{ relrowsecurity: boolean }>(
        "select relrowsecurity from pg_class where oid='integration.import_action_receipt'::regclass",
      )
    ).rows[0]!;
    expect(rls.relrowsecurity).toBe(true);
  });

  it('upgrades a database at 0012 state to 0014 cleanly', async () => {
    await database.pool.query(
      'alter table if exists integration.polymarket_paper_telegram_delivery drop column if exists trial_created, drop column if exists trial_window, drop column if exists trial_part',
    );
    await database.pool.query(
      `drop trigger if exists sync_trial_pick_fact on integration.polymarket_trial_pick;
      drop function if exists integration.sync_trial_pick_fact();
      drop view if exists integration.trial_pick_fields;
      drop table if exists integration.trial_pick_fact`,
    );
    await database.pool.query(
      'drop table if exists integration.trial_capital_market, integration.polymarket_trial_cycle, integration.polymarket_trial_cohort, integration.polymarket_trial_clutch, integration.polymarket_trial_signal, integration.polymarket_trial_pick, integration.polymarket_trial',
    );
    await database.pool.query('drop table integration.import_action_receipt');
    await database.pool.query('alter table finance.settings drop column daily_limit_percent');
    await database.pool.query('alter table core.onboarding_state drop column web_settings');
    // A receipt é criada na 0013 e alterada na 0014; a 0015 também é removida
    // para que o migrador replaye uma sequência contígua a partir da 0013.
    // Todas as migrations posteriores entram no replay (0018 account_deletion,
    // 0020 admin_panel_audit, 0021 telegram_link); os objetos delas também são
    // removidos, e a contagem de marcadores vem do journal — assim uma nova
    // migration nunca precisa ser ajustada à mão aqui.
    const journal = JSON.parse(
      readFileSync(
        new URL('../../packages/db/migrations/meta/_journal.json', import.meta.url),
        'utf8',
      ),
    ) as { entries: { tag: string }[] };
    const after0012 = journal.entries.length - 12;
    await database.pool.query('drop table if exists core.account_deletion');
    await database.pool.query('drop type if exists core.account_deletion_state');
    // STK-F2-11: a tabela primeiro, porque o trigger depende da função — dropar
    // a função antes deixaria a auditoria órfã e a 0020 não reaplicaria.
    await database.pool.query('drop table if exists core.admin_panel_access');
    await database.pool.query('drop function if exists core.immutable_admin_audit()');
    // STK-F2-04: as três tabelas e os dois enums do deep link/vínculo. A 0021
    // recria exatamente este estado, então o replay a exercita de verdade.
    for (const table of ['telegram_link_request', 'telegram_link', 'telegram_bot'])
      await database.pool.query(`drop table if exists core.${table}`);
    for (const type of ['telegram_link_request_state', 'telegram_link_state'])
      await database.pool.query(`drop type if exists core.${type}`);
    await database.pool.query(
      'alter table finance.bet drop constraint if exists bet_organization_id_ticket_number_idx, drop constraint if exists bet_ticket_number_positive',
    );
    await database.pool.query('alter table finance.bet drop column if exists ticket_number');
    await database.pool.query(
      'alter table finance.bet drop constraint if exists bet_completion_state, drop constraint if exists bet_complete_fields, drop column if exists completion_state',
    );
    await database.pool.query('alter table finance.bet alter column bookmaker_id set not null');
    await database.pool.query(
      'alter table finance.settings drop column if exists next_ticket_number',
    );
    // A 0021 (freebets + notificações) também replaya: os objetos dela são
    // removidos para que a cadeia volte a um prefixo contíguo da 0013.
    await database.pool.query('drop schema if exists notification cascade');
    await database.pool.query('alter table finance.freebet drop column if exists requirements');
    await database.pool.query('alter table finance.freebet drop column if exists updated_at');
    await database.pool.query('alter table finance.freebet drop column if exists revoked_at');
    // STK-F2-09: a 0026 cria o lote e o seu recibo, e os dois são removidos
    // para que o replay a exercite de verdade. A FK de `finance.bet` é
    // removida antes (é o que segura o drop), e as COLUNAS ficam: removê-las
    // exigiria a aposta que as referencia, e o replay precisa provar que
    // `ADD COLUMN IF NOT EXISTS` sobre uma tabela já povoada é inofensivo —
    // que é exatamente o que a migração promete.
    await database.pool.query(
      'alter table finance.bet drop constraint if exists bet_import_batch_id_fk',
    );
    await database.pool.query('drop table if exists integration.import_batch_receipt');
    await database.pool.query('drop table if exists integration.import_batch');
    await database.pool.query('drop table if exists integration.dot_bet_access');
    await database.pool.query('drop table if exists integration.polymarket_recommendation_summary');
    // O limite de marcadores removidos acompanha a contagem de entradas do
    // journal a partir do índice 12 (migrações posteriores à 0012) — cresce a
    // cada migração nova, sem constante escrita à mão.
    await database.pool.query(
      'delete from drizzle.__drizzle_migrations where created_at in (select created_at from drizzle.__drizzle_migrations order by created_at desc limit $1)',
      [after0012],
    );
    await migrateLocalDatabase(database);
    const exists = (
      await database.pool.query<{ n: string }>(
        "select count(*)::text as n from information_schema.tables where table_schema='integration' and table_name='import_action_receipt'",
      )
    ).rows[0]!;
    expect(Number(exists.n)).toBe(1);
  });

  it('refuses a request without the idempotency-key with a stable sanitized 400', async () => {
    const id = await upload();
    await seedExtraction(id);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${id}/bookmaker`,
      headers: { ...session, 'content-type': 'application/json' },
      payload: { version: 1, bookmakerId: await houseId() },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  });
});
