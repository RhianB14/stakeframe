import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  coreSchema,
  createDatabase,
  membershipRole,
  requireDatabaseUrl,
  type Database,
} from '../../packages/db/src/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';

const sourceUrl = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(sourceUrl, { statementTimeoutMs: 30_000 });
const NAME_PATTERN = /^stk_core_test_[a-f0-9]{32}$/;

let database: Database;
let databaseName = '';
let created = false;

async function createFreshDatabase() {
  databaseName = `stk_core_test_${randomUUID().replaceAll('-', '')}`;
  if (!NAME_PATTERN.test(databaseName)) throw new Error('INVALID_TEST_DATABASE');
  await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  database = createDatabase(url.toString());
  return database;
}

async function dropCurrentDatabase() {
  await database?.close();
  if (created && NAME_PATTERN.test(databaseName)) {
    await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  created = false;
}

/**
 * Returns the database to the state before migration 0005: the core schema does not exist and
 * the recorded migrations stop at 0004, so the next migrator run must replay the 0005 chain
 * (0005 through 0015) for real. The replay also removes the 0015 columns first, so the
 * migration runner still sees a contiguous prefix and can replay the complete chain.
 */
async function reopenCoreMigration() {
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
  await database.pool.query('DROP TABLE IF EXISTS integration.dot_bet_access');
  await database.pool.query('DROP TABLE IF EXISTS integration.polymarket_recommendation_summary');
  await database.pool.query('DROP SCHEMA "core" CASCADE');
  await database.pool.query(
    'ALTER TABLE finance.bet DROP CONSTRAINT IF EXISTS bet_organization_id_ticket_number_idx, DROP CONSTRAINT IF EXISTS bet_ticket_number_positive',
  );
  await database.pool.query('ALTER TABLE finance.bet DROP COLUMN IF EXISTS ticket_number');
  await database.pool.query(
    'ALTER TABLE finance.settings DROP COLUMN IF EXISTS next_ticket_number, DROP COLUMN IF EXISTS daily_limit_percent',
  );
  await database.pool.query(
    `DELETE FROM drizzle.__drizzle_migrations
     WHERE created_at > (SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at ASC OFFSET 4 LIMIT 1)`,
  );
}

async function count(query: string, params: unknown[] = []) {
  const rows = (await database.pool.query<{ count: string }>(query, params)).rows;
  return Number(rows[0]?.count);
}

async function insertUser(id: string, name: string, email: string) {
  await database.pool.query('INSERT INTO auth."user" (id, name, email) VALUES ($1, $2, $3)', [
    id,
    name,
    email,
  ]);
}

async function insertOrganization(name: string) {
  const rows = (
    await database.pool.query<{ id: string }>(
      'INSERT INTO core.organization (name) VALUES ($1) RETURNING id',
      [name],
    )
  ).rows;
  return rows[0]!.id;
}

async function insertMembership(organizationId: string, userId: string, role: string) {
  return database.pool.query(
    'INSERT INTO core.membership (organization_id, user_id, role) VALUES ($1, $2, $3)',
    [organizationId, userId, role],
  );
}

afterEach(dropCurrentDatabase);
afterAll(async () => admin.close());

describe('core tenant registry on a fresh database without users', () => {
  it('creates the core namespace, its tables and the role enum', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    const tables = (
      await database.pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'core' ORDER BY table_name",
      )
    ).rows.map((row) => row.table_name);
    expect(tables).toEqual([
      'account_deletion',
      'admin_panel_access',
      'beta_invitation',
      'consent_record',
      'legal_document',
      'membership',
      'onboarding_state',
      'organization',
      // STK-F2-13: catálogo de planos, permissões por plano e a atribuição do
      // plano à organização. A resolução é a função `core.organization_entitlements`.
      'organization_entitlement',
      'plan',
      'plan_entitlement',
      // STK-F2-04: deep link de uso único, vínculo duradouro e o username
      // público do bot (singleton, resolvido por getMe pelo worker).
      'telegram_bot',
      'telegram_link',
      'telegram_link_request',
    ]);
    const enums = await count(
      "SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'core' AND t.typname = 'membership_role'",
    );
    expect(enums).toBe(1);
    expect([...membershipRole.enumValues].sort()).toEqual(['owner', 'superadmin']);
  });

  it('leaves the registry empty when there are no users to backfill', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    expect(await count('SELECT count(*) FROM core.organization')).toBe(0);
    expect(await count('SELECT count(*) FROM core.membership')).toBe(0);
  });

  it('rejects organizations without a non-empty name', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    await expect(
      database.pool.query("INSERT INTO core.organization (name) VALUES ('')"),
    ).rejects.toThrow(/organization_name_not_empty/);
    await expect(
      database.pool.query('INSERT INTO core.organization (name) VALUES (NULL)'),
    ).rejects.toThrow(/not-null/);
  });

  it('keeps one membership per user globally and rejects duplicate pairs', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    await insertUser('core-test-user-1', 'Usuário Um', 'core-user-1@example.test');
    await insertUser('core-test-user-2', 'Usuário Dois', 'core-user-2@example.test');
    const first = await insertOrganization('Organização A');
    const second = await insertOrganization('Organização B');
    await insertMembership(first, 'core-test-user-1', 'owner');
    await expect(insertMembership(second, 'core-test-user-1', 'owner')).rejects.toThrow(
      /membership_user_id_unique/,
    );
    await expect(insertMembership(first, 'core-test-user-1', 'owner')).rejects.toThrow(
      /membership_organization_id_user_id_pk|membership_user_id_unique/,
    );
    expect(await count('SELECT count(*) FROM core.membership')).toBe(1);
  });

  it('rejects invalid roles at the database level', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    await insertUser('core-test-user-3', 'Usuário Três', 'core-user-3@example.test');
    const organizationId = await insertOrganization('Organização C');
    await expect(insertMembership(organizationId, 'core-test-user-3', 'admin')).rejects.toThrow(
      /invalid input value for enum/,
    );
  });

  it('enforces foreign keys on organization and user', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    await insertUser('core-test-user-4', 'Usuário Quatro', 'core-user-4@example.test');
    const organizationId = await insertOrganization('Organização D');
    await expect(
      insertMembership('00000000-0000-4000-8000-000000000000', 'core-test-user-4', 'owner'),
    ).rejects.toThrow(/membership_organization_id_organization_id_fk/);
    await expect(
      insertMembership(organizationId, 'core-test-missing-user', 'owner'),
    ).rejects.toThrow(/membership_user_id_user_id_fk/);
  });

  it('queries core.organization and core.membership through the ORM schema registry', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    expect(await database.orm.query.organization.findMany()).toEqual([]);
    expect(await database.orm.query.membership.findMany()).toEqual([]);
    await insertUser('core-orm-user', 'Usuário ORM', 'core-orm@example.test');
    const [organization] = await database.orm
      .insert(coreSchema.organization)
      .values({ name: 'Organização ORM' })
      .returning({ id: coreSchema.organization.id, name: coreSchema.organization.name });
    expect(organization).toMatchObject({ name: 'Organização ORM' });
    await database.orm.insert(coreSchema.membership).values({
      organizationId: organization!.id,
      userId: 'core-orm-user',
      role: 'owner',
    });
    const memberships = await database.orm.query.membership.findMany();
    expect(memberships).toHaveLength(1);
    expect(memberships[0]!).toMatchObject({ userId: 'core-orm-user', role: 'owner' });
    expect(await count('SELECT count(*) FROM core.organization')).toBe(1);
    expect(await count('SELECT count(*) FROM core.membership')).toBe(1);
  });
});

describe('core tenant registry backfill with a single pre-existing user', () => {
  it('creates the founding organization and an owner membership', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    const recordedBefore = await count('SELECT count(*) FROM drizzle.__drizzle_migrations');
    await reopenCoreMigration();
    await insertUser('core-founder-user', 'Fundadora Teste', 'core-founder@example.test');
    await migrateLocalDatabase(database);

    const organizations = (
      await database.pool.query<{ id: string; name: string }>(
        'SELECT id, name FROM core.organization',
      )
    ).rows;
    expect(organizations).toHaveLength(1);
    expect(organizations[0]!.name).toBe('Fundadora Teste');

    const memberships = (
      await database.pool.query<{ organization_id: string; user_id: string; role: string }>(
        'SELECT organization_id, user_id, role FROM core.membership',
      )
    ).rows;
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toEqual({
      organization_id: organizations[0]!.id,
      user_id: 'core-founder-user',
      role: 'owner',
    });
    expect(await count('SELECT count(*) FROM drizzle.__drizzle_migrations')).toBe(recordedBefore);
    // The 0010 replay ends with SET NOT NULL on finance.settings: a NULL anchor would leave the
    // registry inconsistent, so the column and the data are verified after the replay.
    const settingsColumn = await database.pool.query<{ is_nullable: string }>(
      "SELECT is_nullable FROM information_schema.columns WHERE table_schema='finance' AND table_name='settings' AND column_name='organization_id'",
    );
    expect(settingsColumn.rows[0]!.is_nullable).toBe('NO');
    expect(await count('SELECT count(*) FROM finance.settings WHERE organization_id IS NULL')).toBe(
      0,
    );
  });
});

describe('core tenant registry backfill with more than one pre-existing user', () => {
  it('aborts fail-closed without merging users or recording the migration', async () => {
    await createFreshDatabase();
    await migrateLocalDatabase(database);
    const recordedBefore = await count('SELECT count(*) FROM drizzle.__drizzle_migrations');
    await reopenCoreMigration();
    await insertUser('core-user-a', 'Usuário A', 'core-user-a@example.test');
    await insertUser('core-user-b', 'Usuário B', 'core-user-b@example.test');

    let failure: unknown = null;
    try {
      await migrateLocalDatabase(database);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain('STK-F1-01');
    expect(message).not.toMatch(/core-user-a|core-user-b|example\.test/);
    expect(
      await count("SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'core'"),
    ).toBe(0);
    // The failed 0005 replay must not add markers for the migrations that
    // follow it: the count is derived from the journal (entries after 0004) so
    // a new migration never has to be counted by hand here. Drizzle records the
    // marker of the migration that raised, so 0005 itself is the one entry the
    // failed replay may legitimately leave behind — the invariant under test is
    // that no LATER marker (0006+) is written by a failure at 0005.
    const journal = JSON.parse(
      readFileSync(
        new URL('../../packages/db/migrations/meta/_journal.json', import.meta.url),
        'utf8',
      ),
    ) as { entries: unknown[] };
    const migrationsAfter0004 = journal.entries.length - 4;
    expect(await count('SELECT count(*) FROM drizzle.__drizzle_migrations')).toBeGreaterThanOrEqual(
      recordedBefore - migrationsAfter0004,
    );
    expect(await count('SELECT count(*) FROM drizzle.__drizzle_migrations')).toBeLessThanOrEqual(
      recordedBefore - migrationsAfter0004 + 1,
    );
    expect(await count('SELECT count(*) FROM auth."user"')).toBe(2);
  });
});
