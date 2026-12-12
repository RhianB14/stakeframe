import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest';
import {
  createDatabase,
  createFinanceService,
  requireDatabaseUrl,
  type Database,
  type FinanceService,
  type OrganizationContext,
} from '../../packages/db/dist/index.js';
import { migrateLocalDatabase } from '../../packages/db/src/migrate.js';
import {
  saoPauloDate,
  type FinanceCommand,
  type SelectionInput,
} from '../../packages/shared/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import type { OwnerAuth } from '../../apps/api/src/auth.js';

const source = requireDatabaseUrl(process.env.TEST_DATABASE_URL);
const admin = createDatabase(source, { statementTimeoutMs: 30_000 });
let database: Database;
let service: FinanceService;
let tenantContext: OrganizationContext;
let name: string;
let created = false;
const now = () => new Date().toISOString();
const selection: SelectionInput = {
  event: 'Time A x Time B',
  sport: 'Futebol',
  market: 'Gols',
  selection: 'Mais de 2,5',
  odds: null,
  eventDate: null,
  eventAt: null,
  dateStatus: 'pending',
};
type CommandInput = FinanceCommand extends infer C
  ? C extends FinanceCommand
    ? Omit<C, 'expectedVersion'>
    : never
  : never;
async function command(input: CommandInput) {
  return service.command(tenantContext, randomUUID(), {
    ...input,
    expectedVersion: (await service.workspace(tenantContext)).version,
  } as FinanceCommand);
}
async function initialized(includeSecondBookmaker = false) {
  const workspace = await service.workspace(tenantContext);
  const bookmaker = workspace.catalog.find((item) => item.name === 'Bet365')!;
  const secondBookmaker = includeSecondBookmaker
    ? workspace.catalog.find((item) => item.kind === 'bookmaker' && item.id !== bookmaker.id)
    : undefined;
  if (includeSecondBookmaker && !secondBookmaker) throw new Error('SECOND_BOOKMAKER_UNAVAILABLE');
  await command({
    type: 'bankroll.initialize',
    reserve: '500.00',
    balances: [
      { bookmakerId: bookmaker.id, amount: '500.00' },
      ...(secondBookmaker ? [{ bookmakerId: secondBookmaker.id, amount: '500.00' }] : []),
    ],
    unitPercent: '1.00',
  });
  const updated = await service.workspace(tenantContext);
  return {
    bookmakerId: bookmaker.id,
    secondBookmakerId: secondBookmaker?.id,
    house: updated.accounts.find((account) => account.bookmakerId === bookmaker.id)!.id,
    reserve: updated.accounts.find((account) => account.kind === 'reserve')!.id,
  };
}
async function createBet(
  bookmakerId: string,
  extra: Partial<Extract<FinanceCommand, { type: 'bet.create' }>> = {},
) {
  return command({
    type: 'bet.create',
    bookmakerId,
    tipsterId: null,
    stake: '100.00',
    odds: '1.85',
    placedAt: now(),
    freebetId: null,
    reference: '',
    selections: [selection],
    allowMissingUnit: false,
    ...extra,
  });
}
beforeEach(async () => {
  name = `stk_finance_test_${randomUUID().replaceAll('-', '')}`;
  if (!/^stk_finance_test_[a-f0-9]{32}$/.test(name)) throw new Error('INVALID_TEST_DATABASE');
  await admin.pool.query(`CREATE DATABASE "${name}"`);
  created = true;
  const url = new URL(source);
  url.pathname = `/${name}`;
  database = createDatabase(url.toString());
  await migrateLocalDatabase(database);
  service = createFinanceService(database);
  await database.pool.query(
    "insert into auth.\"user\"(id,name,email) values('fixture-owner','Fixture Owner','fixture-owner@stk.test') on conflict (id) do nothing",
  );
  tenantContext = await service.ensureContext('fixture-owner');
});
afterEach(async () => {
  await database?.close();
  if (created && /^stk_finance_test_[a-f0-9]{32}$/.test(name))
    await admin.pool.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  created = false;
});
afterAll(async () => admin.close());

describe('financial core with PostgreSQL', () => {
  it('reads, edits, checks versions and clears the general bankroll daily threshold', async () => {
    const { bookmakerId } = await initialized();
    await createBet(bookmakerId);
    const ownerAuth = {
      origin: 'http://127.0.0.1:8088',
      getOwner: async () => ({
        user: { id: 'fixture-owner', name: 'Fixture Owner' },
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
    } as unknown as OwnerAuth;
    const app = createApp({ checkDatabase: database.check, ownerAuth, finance: service });
    const url = '/api/v1/bankroll/rules';
    try {
      const initial = await app.inject(url);
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toMatchObject({
        dailyLimit: null,
        remainingToday: null,
        usedToday: '100.00',
      });
      const version = initial.json().version;
      const put = (
        dailyLimitPercent: string | null,
        expectedVersion: number,
        origin = ownerAuth.origin,
      ) =>
        app.inject({
          url,
          method: 'PUT',
          headers: { origin },
          payload: { dailyLimitPercent, expectedVersion },
        });
      expect((await put('10', version, 'https://other.test')).statusCode).toBe(403);
      expect((await put('101', version)).statusCode).toBe(400);
      const saved = await put('12.5', version);
      expect(saved.statusCode).toBe(200);
      expect((await app.inject(url)).json()).toMatchObject({
        dailyLimit: '125.00',
        dailyLimitPercent: '12.50',
        remainingToday: '25.00',
      });
      expect((await put('1', version)).statusCode).toBe(409);
      expect((await put(null, saved.json().version)).json()).toMatchObject({
        dailyLimit: null,
        remainingToday: null,
      });
    } finally {
      await app.close();
    }
  });
  it('freezes the São Paulo rollover once and excludes late backdated cash from its base', async () => {
    const month = saoPauloDate(new Date()).slice(0, 7);
    const boundary = new Date(`${month}-01T00:00:00-03:00`);
    const before = new Date(boundary.getTime() - 1).toISOString();
    const after = new Date(boundary.getTime() + 1).toISOString();
    const client = await database.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        "update finance.settings set initialized=true,unit_percent='2.00',opened_at=$1",
        [before],
      );
      const accounts = (
        await client.query<{ id: string; kind: string }>(
          "select id,kind from finance.account where kind in ('reserve','exposure','counter')",
        )
      ).rows;
      const account = (kind: string) => accounts.find((value) => value.kind === kind)!.id;
      for (const entry of [
        {
          effective: before,
          created: before,
          postings: [
            [account('reserve'), '900.00'],
            [account('exposure'), '100.00'],
            [account('counter'), '-1000.00'],
          ],
        },
        {
          effective: before,
          created: after,
          postings: [
            [account('reserve'), '500.00'],
            [account('counter'), '-500.00'],
          ],
        },
        {
          effective: after,
          created: before,
          postings: [
            [account('reserve'), '250.00'],
            [account('counter'), '-250.00'],
          ],
        },
      ]) {
        const id = randomUUID();
        await client.query(
          "insert into finance.journal(organization_id,id,kind,effective_at,created_at,actor,reason) values($4,$1,'fixture',$2,$3,'fixture','Rollover fixture')",
          [id, entry.effective, entry.created, tenantContext.organizationId],
        );
        for (const [accountId, amount] of entry.postings)
          await client.query(
            'insert into finance.posting(organization_id,journal_id,account_id,amount) values($4,$1,$2,$3)',
            [id, accountId, amount, tenantContext.organizationId],
          );
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await Promise.all([
      service.ensureCurrentUnit(tenantContext),
      service.ensureCurrentUnit(tenantContext),
    ]);
    const workspace = await service.workspace(tenantContext);
    expect(workspace.units).toEqual([
      { month, amount: '20.00', base: '1000.00', percent: '2.00', source: 'automatic' },
    ]);
    expect(workspace.bankroll).toBe('1750.00');
    expect(workspace.version).toBe(2);
    expect(
      (
        await database.pool.query(
          "select count(*)::int as count from finance.audit where type='unit.automatic'",
        )
      ).rows[0]?.count,
    ).toBe(1);
    await database.pool.query("update finance.settings set unit_percent='3.00'");
    await service.ensureCurrentUnit(tenantContext);
    expect((await service.workspace(tenantContext)).units[0]?.amount).toBe('20.00');
  });
  it('conserves the bankroll through transfers and separates cashflows from winnings', async () => {
    const { house, reserve } = await initialized();
    expect((await service.workspace(tenantContext)).bankroll).toBe('1000.00');
    await command({
      type: 'money.move',
      kind: 'transfer',
      accountId: reserve,
      targetAccountId: house,
      amount: '200.00',
      effectiveAt: now(),
      reason: 'Transferência de teste',
    });
    expect((await service.workspace(tenantContext)).bankroll).toBe('1000.00');
    await command({
      type: 'money.move',
      kind: 'deposit',
      accountId: reserve,
      targetAccountId: null,
      amount: '100.00',
      effectiveAt: now(),
      reason: 'Aporte de teste',
    });
    await command({
      type: 'money.move',
      kind: 'withdrawal',
      accountId: house,
      targetAccountId: null,
      amount: '50.00',
      effectiveAt: now(),
      reason: 'Retirada de teste',
    });
    expect((await service.workspace(tenantContext)).bankroll).toBe('1050.00');
    const journals = await service.journal(tenantContext, { page: 1, pageSize: 20 });
    expect(journals.items.map((item) => item.kind)).toContain('deposit');
    expect(
      (
        await database.pool.query(
          'select journal_id from finance.posting group by journal_id having sum(amount)<>0',
        )
      ).rowCount,
    ).toBe(0);
  });
  it('makes repeated and concurrent mutations idempotent and rejects stale versions', async () => {
    const { reserve } = await initialized();
    const workspace = await service.workspace(tenantContext);
    const key = randomUUID();
    const input: FinanceCommand = {
      type: 'money.move',
      kind: 'deposit',
      accountId: reserve,
      targetAccountId: null,
      amount: '25.00',
      effectiveAt: now(),
      reason: 'Aporte repetido',
      expectedVersion: workspace.version,
    };
    const [a, b] = await Promise.all([
      service.command(tenantContext, key, input),
      service.command(tenantContext, key, input),
    ]);
    expect(a).toEqual(b);
    expect((await service.workspace(tenantContext)).bankroll).toBe('1025.00');
    await expect(
      service.command(tenantContext, key, { ...input, amount: '26.00' }),
    ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    await expect(service.command(tenantContext, randomUUID(), input)).rejects.toThrow(
      'VERSION_CONFLICT',
    );
  });
  it('moves real stake into exposure and closes it only once', async () => {
    const { bookmakerId } = await initialized();
    const bet = await createBet(bookmakerId);
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '1000.00',
      available: '900.00',
      exposure: '100.00',
    });
    await command({
      type: 'bet.settle',
      id: bet.id,
      outcome: 'win',
      closedPrincipal: '100.00',
      returnAmount: '185.00',
      settledAt: now(),
      reason: 'Resultado conferido',
    });
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '1085.00',
      exposure: '0.00',
    });
    expect((await service.bet(tenantContext, bet.id)).bet).toMatchObject({
      profit: '85.00',
      returnAmount: '185.00',
      state: 'settled',
      latestOutcome: 'win',
      stakeUnits: '10.000000',
    });
    await expect(
      command({
        type: 'bet.settle',
        id: bet.id,
        outcome: 'win',
        closedPrincipal: '100.00',
        returnAmount: '185.00',
        settledAt: now(),
        reason: 'Repetição de resultado',
      }),
    ).rejects.toThrow('STATE_CONFLICT');
  });
  it('allocates tenant ticket numbers from one and normalizes event separators', async () => {
    const { bookmakerId } = await initialized();
    const first = await createBet(bookmakerId, {
      selections: [{ ...selection, event: 'Corinthians - Palmeiras' }],
    });
    const second = await createBet(bookmakerId, {
      selections: [{ ...selection, event: 'Flamengo versus Fluminense' }],
    });
    expect((await service.bet(tenantContext, first.id)).bet).toMatchObject({
      ticketNumber: 1,
      ticketKind: 'simple',
      latestOutcome: null,
      selections: [{ event: 'Corinthians x Palmeiras' }],
    });
    expect((await service.bet(tenantContext, second.id)).bet).toMatchObject({
      ticketNumber: 2,
      selections: [{ event: 'Flamengo x Fluminense' }],
    });
  });
  it('classifies BetBuild and multiple tickets in the bets list', async () => {
    const { bookmakerId } = await initialized();
    const betbuild = await createBet(bookmakerId, {
      selections: [
        { ...selection, market: 'Resultado final', selection: 'Time A' },
        { ...selection, market: 'Total de gols', selection: 'Mais de 2,5' },
      ],
    });
    const multiple = await createBet(bookmakerId, {
      selections: [
        { ...selection, event: 'Time A x Time B' },
        { ...selection, event: 'Time C x Time D' },
      ],
    });

    const page = await service.bets(tenantContext, { page: 1, pageSize: 25 });
    expect(page.items.find((item) => item.id === betbuild.id)).toMatchObject({
      ticketKind: 'betbuild',
      latestOutcome: null,
    });
    expect(page.items.find((item) => item.id === multiple.id)).toMatchObject({
      ticketKind: 'multiple',
      latestOutcome: null,
    });
  });
  it('filters market type before pagination and keeps page totals and summaries on the same cohort', async () => {
    const { bookmakerId } = await initialized();
    for (let index = 0; index < 105; index += 1) {
      await createBet(bookmakerId, {
        stake: '1.00',
        selections: [{ ...selection, market: 'Resultado', selection: `Pick ${index}` }],
      });
    }
    for (let index = 0; index < 4; index += 1) {
      await createBet(bookmakerId, {
        stake: '1.00',
        selections: [{ ...selection, market: 'Total de gols', selection: `Pick ${index}` }],
      });
    }

    const firstPage = await service.bets(tenantContext, {
      page: 1,
      pageSize: 100,
      marketType: 'Resultado',
    });
    const secondPage = await service.bets(tenantContext, {
      page: 2,
      pageSize: 100,
      marketType: 'Resultado',
    });
    expect(firstPage).toMatchObject({ total: 105, summary: { count: 105, stake: '105.00' } });
    expect(firstPage.items).toHaveLength(100);
    expect(secondPage.items).toHaveLength(5);
    expect(
      [...firstPage.items, ...secondPage.items].every((bet) =>
        bet.selections.some((item) => item.market === 'Resultado'),
      ),
    ).toBe(true);
  });
  it('audits all financial corrections, recalculates the target month unit, and blocks edits after settlement history', async () => {
    const { bookmakerId, secondBookmakerId } = await initialized(true);
    if (!secondBookmakerId) throw new Error('SECOND_BOOKMAKER_UNAVAILABLE');
    const month = saoPauloDate(new Date()).slice(0, 7);
    const previousMonthDate = new Date(`${month}-01T00:00:00.000Z`);
    previousMonthDate.setUTCMonth(previousMonthDate.getUTCMonth() - 1);
    const previousMonth = previousMonthDate.toISOString().slice(0, 7);
    const targetPlacedAt = `${previousMonth}-15T12:00:00.000Z`;
    await command({
      type: 'unit.set',
      month: previousMonth,
      amount: '12.00',
      reason: 'Unidade histórica para correção',
    });
    const bet = await createBet(bookmakerId);
    const before = (await service.bet(tenantContext, bet.id)).bet;
    await command({
      type: 'bet.update',
      id: bet.id,
      tipsterId: null,
      reference: before.reference ?? '',
      reason: 'Corrigir valor e cotação conferidos',
      bookmakerId: secondBookmakerId,
      stake: '125.00',
      odds: '2.20',
      placedAt: targetPlacedAt,
      selections: before.selections,
    });
    const updated = (await service.bet(tenantContext, bet.id)).bet;
    expect(updated).toMatchObject({
      bookmakerId: secondBookmakerId,
      stake: '125.00',
      odds: '2.2000',
      unitMonth: previousMonth,
      unitAmount: '12.00',
    });
    expect(updated.placedAt).toBe(targetPlacedAt);
    const journal = await service.journal(tenantContext, { page: 1, pageSize: 100 });
    const correction = journal.items.find((entry) => entry.kind === 'bet_stake_correction');
    const accounts = (await service.workspace(tenantContext)).accounts;
    expect(correction?.postings).toHaveLength(3);
    expect(correction?.postings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: accounts.find((account) => account.bookmakerId === bookmakerId)!.id,
          amount: '100.00',
        }),
        expect.objectContaining({
          accountId: accounts.find((account) => account.bookmakerId === secondBookmakerId)!.id,
          amount: '-125.00',
        }),
        expect.objectContaining({ amount: '25.00' }),
      ]),
    );
    expect(correction?.postings.reduce((sum, posting) => sum + Number(posting.amount), 0)).toBe(0);
    expect(correction?.reason).toContain('Corrigir valor e cotação conferidos');

    const settled = await createBet(bookmakerId);
    const settlement = await command({
      type: 'bet.settle',
      id: settled.id,
      outcome: 'win',
      closedPrincipal: '100.00',
      returnAmount: '200.00',
      settledAt: now(),
      reason: 'Resultado confirmado',
    });
    const settledBet = (await service.bet(tenantContext, settled.id)).bet;
    await expect(
      command({
        type: 'bet.update',
        id: settled.id,
        tipsterId: null,
        reference: settledBet.reference ?? '',
        reason: 'Não deve reescrever histórico liquidado',
        stake: '110.00',
        selections: settledBet.selections,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await command({
      type: 'settlement.reverse',
      id: settlement.id,
      effectiveAt: now(),
      reason: 'Estorno integral confirmado para teste de histórico',
    });
    const reversedBet = (await service.bet(tenantContext, settled.id)).bet;
    expect(reversedBet).toMatchObject({ state: 'open', remaining: '100.00' });
    await expect(
      command({
        type: 'bet.update',
        id: settled.id,
        tipsterId: null,
        reference: reversedBet.reference ?? '',
        reason: 'Não deve reescrever histórico revertido',
        bookmakerId: secondBookmakerId,
        stake: '110.00',
        selections: reversedBet.selections,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('tracks partial cashout principal independently from payout and reverses without deleting history', async () => {
    const { bookmakerId } = await initialized();
    const bet = await createBet(bookmakerId);
    const partial = await command({
      type: 'bet.settle',
      id: bet.id,
      outcome: 'partial_cashout',
      closedPrincipal: '40.00',
      returnAmount: '25.00',
      settledAt: now(),
      reason: 'Cashout parcial conferido',
    });
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '985.00',
      exposure: '60.00',
    });
    const final = await command({
      type: 'bet.settle',
      id: bet.id,
      outcome: 'cashout',
      closedPrincipal: '60.00',
      returnAmount: '80.00',
      settledAt: now(),
      reason: 'Cashout final conferido',
    });
    expect((await service.bet(tenantContext, bet.id)).bet.profit).toBe('5.00');
    await command({
      type: 'settlement.reverse',
      id: partial.id,
      effectiveAt: now(),
      reason: 'Correção do primeiro cashout',
    });
    const detail = await service.bet(tenantContext, bet.id);
    expect(detail.bet).toMatchObject({ state: 'open', remaining: '40.00', profit: '20.00' });
    expect(detail.settlements).toHaveLength(2);
    expect(detail.settlements.find((row) => row.id === partial.id)?.reversed).toBe(true);
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '1020.00',
      exposure: '40.00',
    });
    await expect(
      command({
        type: 'bet.update',
        id: bet.id,
        tipsterId: null,
        reference: detail.bet.reference ?? '',
        reason: 'Não deve reescrever histórico após reversão parcial',
        stake: '110.00',
        selections: detail.bet.selections,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await command({
      type: 'settlement.reverse',
      id: final.id,
      effectiveAt: now(),
      reason: 'Reabrir principal final mantendo histórico de reversão',
    });
    const reopened = (await service.bet(tenantContext, bet.id)).bet;
    expect(reopened).toMatchObject({ state: 'open', remaining: '100.00' });
    await expect(
      command({
        type: 'bet.update',
        id: bet.id,
        tipsterId: null,
        reference: reopened.reference ?? '',
        reason: 'Não deve reescrever histórico com reversão parcial',
        stake: '110.00',
        selections: reopened.selections,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('keeps freebet principal out of the bank and credits only real payout', async () => {
    const { bookmakerId } = await initialized();
    const credit = await command({
      type: 'freebet.create',
      bookmakerId,
      amount: '20.00',
      expiresOn: '2099-12-31',
      stakeReturned: false,
      note: 'Crédito fictício',
    });
    const bet = await createBet(bookmakerId, {
      stake: '20.00',
      odds: '3.00',
      freebetId: credit.id,
    });
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '1000.00',
      exposure: '0.00',
      available: '1000.00',
    });
    await command({
      type: 'bet.settle',
      id: bet.id,
      outcome: 'win',
      closedPrincipal: '20.00',
      returnAmount: '40.00',
      settledAt: now(),
      reason: 'Freebet ganha conferida',
    });
    expect((await service.workspace(tenantContext)).bankroll).toBe('1040.00');
    expect((await service.bet(tenantContext, bet.id)).bet.profit).toBe('40.00');
    expect((await service.bet(tenantContext, bet.id)).bet.freebetStakeReturned).toBe(false);
    await expect(createBet(bookmakerId, { stake: '20.00', freebetId: credit.id })).rejects.toThrow(
      'INVALID_FINANCIAL_OPERATION',
    );
  });
  it('refuses expired promotional credits and conflicting re-use after a void', async () => {
    const { bookmakerId } = await initialized();
    const expired = await command({
      type: 'freebet.create',
      bookmakerId,
      amount: '20.00',
      expiresOn: '2000-01-01',
      stakeReturned: false,
      note: '',
    });
    await expect(createBet(bookmakerId, { stake: '20.00', freebetId: expired.id })).rejects.toThrow(
      'INVALID_FINANCIAL_OPERATION',
    );
    const credit = await command({
      type: 'freebet.create',
      bookmakerId,
      amount: '20.00',
      expiresOn: '2099-12-31',
      stakeReturned: false,
      note: '',
    });
    const bet = await createBet(bookmakerId, { stake: '20.00', freebetId: credit.id });
    const settlement = await command({
      type: 'bet.settle',
      id: bet.id,
      outcome: 'void',
      closedPrincipal: '20.00',
      returnAmount: '0.00',
      settledAt: now(),
      reason: 'Anulação promocional',
    });
    await createBet(bookmakerId, { stake: '20.00', freebetId: credit.id });
    await expect(
      command({
        type: 'settlement.reverse',
        id: settlement.id,
        effectiveAt: now(),
        reason: 'Tentativa após reutilização',
      }),
    ).rejects.toThrow('STATE_CONFLICT');
  });
  it('flags insufficient cash without inventing a deposit', async () => {
    const { bookmakerId } = await initialized();
    await createBet(bookmakerId, { stake: '700.00' });
    expect(await service.workspace(tenantContext)).toMatchObject({
      bankroll: '1000.00',
      available: '300.00',
      exposure: '700.00',
      warnings: ['NEGATIVE_BALANCE'],
    });
    expect(
      (await service.journal(tenantContext, { page: 1, pageSize: 20 })).items.map(
        (row) => row.kind,
      ),
    ).not.toContain('deposit');
  });
  it('freezes the current unit and requires review for absent historical units', async () => {
    const { bookmakerId, reserve } = await initialized();
    const month = saoPauloDate(new Date()).slice(0, 7);
    await command({
      type: 'money.move',
      kind: 'deposit',
      accountId: reserve,
      targetAccountId: null,
      amount: '1000.00',
      effectiveAt: now(),
      reason: 'Aporte no meio do mês',
    });
    await command({ type: 'settings.update', unitPercent: '2.00' });
    expect(
      (await service.workspace(tenantContext)).units.find((unit) => unit.month === month)?.amount,
    ).toBe('10.00');
    await expect(createBet(bookmakerId, { placedAt: '2020-01-15T12:00:00-03:00' })).rejects.toThrow(
      'UNIT_REQUIRED',
    );
    const pending = await createBet(bookmakerId, {
      placedAt: '2020-01-15T12:00:00-03:00',
      allowMissingUnit: true,
    });
    expect((await service.bet(tenantContext, pending.id)).bet.unitAmount).toBeNull();
    await command({
      type: 'unit.set',
      month: '2020-01',
      amount: '5.00',
      reason: 'Unidade histórica conferida',
    });
    const historic = await createBet(bookmakerId, { placedAt: '2020-01-16T12:00:00-03:00' });
    expect((await service.bet(tenantContext, historic.id)).bet.unitAmount).toBe('5.00');
    expect((await service.bet(tenantContext, pending.id)).bet.unitAmount).toBeNull();
  });
  it('marks mixed historical unit aggregates unavailable without losing the missing-unit count', async () => {
    const { bookmakerId } = await initialized();
    await createBet(bookmakerId, {
      placedAt: '2020-01-16T12:00:00-03:00',
      allowMissingUnit: true,
    });
    await command({
      type: 'unit.set',
      month: '2020-01',
      amount: '5.00',
      reason: 'Unidade histórica conferida',
    });
    await createBet(bookmakerId, { placedAt: '2020-01-15T12:00:00-03:00' });

    const page = await service.bets(tenantContext, { page: 1, pageSize: 25 });
    expect(page.summary).toMatchObject({
      count: 2,
      missingUnitBets: 1,
      stake: '200.00',
      profit: '0.00',
      stakeUnits: null,
      profitUnits: null,
    });
  });
  it('rolls back invalid event dates and preserves partial dates without invented times', async () => {
    const { bookmakerId } = await initialized();
    await expect(
      createBet(bookmakerId, {
        selections: [
          {
            ...selection,
            eventDate: '2026-09-01',
            eventAt: '2026-09-02T15:00:00-03:00',
            dateStatus: 'confirmed',
          },
        ],
      }),
    ).rejects.toThrow('INVALID_FINANCIAL_OPERATION');
    expect((await service.workspace(tenantContext)).exposure).toBe('0.00');
    const bet = await createBet(bookmakerId, {
      selections: [{ ...selection, eventDate: '2026-09-01', dateStatus: 'confirmed' }],
    });
    expect((await service.bet(tenantContext, bet.id)).bet.selections[0]).toMatchObject({
      eventDate: '2026-09-01',
      eventAt: null,
    });
  });
  it('enforces immutable balanced journals at the database boundary', async () => {
    const { reserve } = await initialized();
    const journal = (await service.journal(tenantContext, { page: 1, pageSize: 10 })).items[0]!;
    await expect(
      database.pool.query('update finance.journal set reason=$2 where id=$1', [
        journal.id,
        'Apagar trilha',
      ]),
    ).rejects.toThrow('FINANCIAL_HISTORY_IMMUTABLE');
    await expect(
      database.pool.query(
        'insert into finance.posting(journal_id,account_id,amount) values($1,$2,1)',
        [journal.id, reserve],
      ),
    ).rejects.toThrow('JOURNAL_ALREADY_CLOSED');
    const client = await database.pool.connect();
    try {
      await client.query('begin');
      const id = randomUUID();
      await client.query(
        "insert into finance.journal(organization_id,id,kind,effective_at,actor,reason) values($2,$1,'test',now(),'fixture','unbalanced')",
        [id, tenantContext.organizationId],
      );
      await client.query(
        'insert into finance.posting(organization_id,journal_id,account_id,amount) values($3,$1,$2,1)',
        [id, reserve, tenantContext.organizationId],
      );
      await expect(client.query('commit')).rejects.toThrow('JOURNAL_NOT_BALANCED');
      await client.query('rollback');
    } finally {
      client.release();
    }
  });
  it('blocks anonymous and cross-origin financial writes before invoking business commands', async () => {
    const getOwner = vi.fn().mockResolvedValue(null);
    const ownerAuth = { origin: 'http://127.0.0.1:8088', getOwner } as unknown as OwnerAuth;
    const app = createApp({ checkDatabase: database.check, ownerAuth, finance: service });
    try {
      expect((await app.inject('/api/v1/workspace')).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/commands',
            headers: { origin: 'https://untrusted.example' },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      getOwner.mockResolvedValue({
        user: { id: 'fixture-owner', name: 'Fixture Owner' },
        expiresAt: new Date(Date.now() + 1000).toISOString(),
      });
      expect((await app.inject('/api/v1/workspace')).statusCode).toBe(200);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/commands',
        headers: { origin: ownerAuth.origin, 'idempotency-key': randomUUID() },
        payload: {
          type: 'catalog.create',
          expectedVersion: 1,
          kind: 'tipster',
          name: 'Teste',
          aliases: [],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(
        (await service.workspace(tenantContext)).catalog.some((item) => item.name === 'Teste'),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });
});
