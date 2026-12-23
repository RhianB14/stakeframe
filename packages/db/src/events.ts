import { createHash } from 'node:crypto';
import {
  calendarPageSchema,
  eventSearchSchema,
  eventSearchInputSchema,
  eventCandidateSchema,
  eventSearchStatusSchema,
  saoPauloDate,
  type CalendarQuery,
  type EventSearchInput,
  type EventProvider,
  type EventCandidate,
  type FinanceCommand,
} from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import type { Database } from './index.js';
import { FinanceError, validateEventDate } from './finance-core.js';
import { betEventDateSql } from './report-query.js';
import {
  createTenantContext,
  type OrganizationContext,
  type WithOrganizationTransactionOptions,
} from './tenant-context.js';

export const EVENT_LIMITS = {
  thesportsdb: { daily: 60, monthly: 1500, minute: 10 },
  tavily: { daily: 20, monthly: 600, minute: 10 },
} as const;
export type EventSearchConfig = Record<EventProvider, boolean>;
export function readEventSearchConfig(env: NodeJS.ProcessEnv): EventSearchConfig {
  function flag(name: string) {
    if (env[name] !== undefined && !['true', 'false'].includes(env[name]!))
      throw new Error('INVALID_EVENT_SEARCH_CONFIGURATION');
    return env[name] === 'true';
  }
  return { thesportsdb: flag('THESPORTSDB_ENABLED'), tavily: flag('TAVILY_ENABLED') };
}
export function eventFingerprint(event: string, sport: string | null) {
  return createHash('sha256')
    .update(JSON.stringify([event.trim(), sport?.trim() ?? null]))
    .digest('hex');
}
type SearchRow = {
  id: string;
  actor: string;
  hash: string;
  selection_id: string;
  provider: EventProvider;
  query: string;
  event_fingerprint: string;
  date_hint: string | null;
  state: string;
  candidates: unknown;
  error_code: string | null;
  cached_from: string | null;
  created_at: Date;
};
function searchDto(row: SearchRow) {
  return eventSearchSchema.parse({
    id: row.id,
    selectionId: row.selection_id,
    provider: row.provider,
    query: row.query,
    dateHint: row.date_hint,
    state: row.state,
    candidates: row.candidates,
    errorCode: row.error_code,
    cached: !!row.cached_from,
    createdAt: row.created_at.toISOString(),
  });
}
type SelectionRow = {
  id: string;
  bet_id: string;
  event: string;
  sport: string | null;
  market: string;
  selection: string;
  odds: string | null;
  event_date: string | null;
  event_at: Date | null;
  date_status: string;
  date_source: string;
  date_evidence: unknown;
  schedule_status: string;
  reference: string;
  bookmaker: string;
  tipster_id: string | null;
  tipster_name: string | null;
  bet_state: string;
};
function calendarDto(row: SelectionRow) {
  return {
    selection: {
      id: row.id,
      event: row.event,
      sport: row.sport,
      market: row.market,
      selection: row.selection,
      odds: row.odds,
      eventDate: row.event_date,
      eventAt: row.event_at?.toISOString() ?? null,
      dateStatus: row.date_status,
    },
    betId: row.bet_id,
    betReference: row.reference,
    tipsterId: row.tipster_id,
    tipsterName: row.tipster_name,
    bookmaker: row.bookmaker,
    betState: row.bet_state,
    dateSource: row.date_source,
    dateEvidence: row.date_evidence,
    scheduleStatus: row.schedule_status,
  };
}
/**
 * Provider usage is global infrastructure: the local limits exist to protect the real
 * TheSportsDB/Tavily quota, which is shared by every organization — counting per organization
 * would let tenants silently multiply the external limit. This read therefore intentionally
 * spans all organizations (a documented exception to the per-organization predicate rule).
 * Queue, cache, results, calendar and history over the same data stay organization-scoped.
 */
async function usage(client: Pick<PoolClient, 'query'>, provider: EventProvider) {
  return (
    await client.query<{ daily: number; monthly: number; minute: number }>(
      `
    select count(*) filter(where started_at >= date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')::int as daily,
      count(*)::int as monthly,
      count(*) filter(where started_at > now()-interval '1 minute')::int as minute
    from integration.event_search where provider=$1 and started_at >= date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'`,
      [provider],
    )
  ).rows[0]!;
}
export function createEventService(
  database: Database,
  config: EventSearchConfig = { thesportsdb: false, tavily: false },
) {
  const tenant = createTenantContext(database);
  const transaction = <T>(
    context: OrganizationContext,
    action: (client: PoolClient) => Promise<T>,
    options: WithOrganizationTransactionOptions = {},
  ) => tenant.withOrganizationTransaction(context, action, options);
  // Reads use a repeatable-read snapshot (never read only: SET LOCAL is rejected there);
  // writes stay read committed so concurrent duplicate-key serialization works.
  const read = <T>(context: OrganizationContext, action: (client: PoolClient) => Promise<T>) =>
    transaction(context, action, { isolation: 'repeatable read' });
  return {
    /** Returns the authenticated user's organization context (provisioning on first use). */
    ensureContext(userId: string) {
      return tenant.ensureOrganizationMembership(userId);
    },
    calendar(context: OrganizationContext, query: CalendarQuery) {
      if (
        query.from > query.to ||
        (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000 > 366
      )
        throw new FinanceError('INVALID_FINANCIAL_OPERATION');
      return read(context, async (client) => {
        const dimensions = [
          query.calendarTipster?.toLowerCase() ?? null,
          query.calendarSport?.trim() ?? null,
        ];
        const filters = [...dimensions, query.betState ?? null];
        const args = [...filters, query.from, query.to, query.view];
        const byTipster = `($1::text is null or coalesce(b.tipster_id::text,'none')=$1)`;
        const bySport = `coalesce(nullif(lower(trim(s.sport)),''),'__none__')=lower($2::text)`;
        const base = `where s.organization_id=current_setting($$app.organization_id$$, true)::uuid
          and ${byTipster} and ($2::text is null or ${bySport}) and ($3::text is null or b.state=$3)`;
        const filter = `${base} and
          (case when $6='pending' then s.event_date is null or s.schedule_status='postponed'
            else s.event_date between $4::date and $5::date and s.schedule_status<>'postponed' end)`;
        const totals = (
          await client.query<{ total: number; bets: number }>(
            `
          select count(*)::int as total,count(distinct b.id)::int as bets
          from finance.selection s join finance.bet b on b.id=s.bet_id and b.organization_id=s.organization_id ${filter}`,
            args,
          )
        ).rows[0]!;
        const pending = (
          await client.query<{ count: number }>(
            `select count(*)::int as count
          from finance.selection s join finance.bet b on b.id=s.bet_id and b.organization_id=s.organization_id
          ${base} and (s.event_date is null or s.schedule_status='postponed')`,
            filters,
          )
        ).rows[0]!.count;
        // Match a sport at ticket level after deriving the date from every leg.
        // A mixed ticket contributes once, on its last game, even when that game is another sport.
        const days = (
          await client.query<{
            date: string;
            profit: string | null;
            profit_units: string | null;
            volume: string | null;
            realized_cost: string;
            cash_profit: string;
          }>(
            `
          with event_dates as (
            select bet_id, ${betEventDateSql} as event_date
            from finance.selection s
            where organization_id=current_setting($$app.organization_id$$, true)::uuid
            group by bet_id
            having $2::text is null or bool_or(${bySport})
          ), tickets as (
            select b.id, d.event_date, b.stake, b.unit_amount,
              (b.freebet_id is null or f.amount <> b.stake) as cash
            from finance.bet b join event_dates d on d.bet_id=b.id
            left join finance.freebet f on f.id=b.freebet_id and f.organization_id=b.organization_id
            where b.organization_id=current_setting($$app.organization_id$$, true)::uuid
              and b.state<>'cancelled' and ${byTipster}
              and d.event_date between $3::date and $4::date
          ), realized as (
            select s.bet_id, sum(s.real_principal_closed) as cost,
              sum(s.return_amount-s.real_principal_closed) as profit
            from finance.settlement s join tickets t on t.id=s.bet_id
            left join finance.settlement_reversal r on r.settlement_id=s.id and r.organization_id=s.organization_id
            where s.organization_id=current_setting($$app.organization_id$$, true)::uuid
              and r.settlement_id is null
            group by s.bet_id
          )
          select t.event_date::text as date,
            sum(r.profit)::numeric(31,2)::text as profit,
            case when bool_and(r.profit is null or (t.unit_amount is not null and t.unit_amount>0))
              then sum(r.profit/nullif(t.unit_amount,0))::numeric(35,6)::text end as profit_units,
            case when count(t.stake)=count(*) then sum(t.stake)::numeric(31,2)::text end as volume,
            coalesce(sum(r.cost) filter(where t.cash),0)::numeric(31,2)::text as realized_cost,
            coalesce(sum(r.profit) filter(where t.cash),0)::numeric(31,2)::text as cash_profit
          from tickets t left join realized r on r.bet_id=t.id
          group by 1 order by 1`,
            [...dimensions, query.from, query.to],
          )
        ).rows;
        const rows = (
          await client.query<SelectionRow>(
            `
          select s.*,s.event_date::text as event_date,b.reference,b.state as bet_state,c.name as bookmaker,
            b.tipster_id,t.name as tipster_name
          from finance.selection s join finance.bet b on b.id=s.bet_id and b.organization_id=s.organization_id
          join finance.catalog c on c.id=b.bookmaker_id and c.organization_id=b.organization_id
          left join finance.catalog t on t.id=b.tipster_id and t.organization_id=b.organization_id
          ${filter} order by s.event_date nulls last,s.event_at nulls last,s.event,b.id,s.position,s.id limit $7 offset $8`,
            [...args, query.pageSize, (query.page - 1) * query.pageSize],
          )
        ).rows;
        return calendarPageSchema.parse({
          items: rows.map(calendarDto),
          dailyResults: days
            .filter((item) => item.profit !== null)
            .map((item) => ({
              date: item.date,
              profit: item.profit,
              profitUnits: item.profit_units,
            })),
          dailyInvestment: days.map((item) => ({
            date: item.date,
            volume: item.volume,
            realizedCost: item.realized_cost,
            cashProfit: item.cash_profit,
          })),
          total: totals.total,
          distinctBets: totals.bets,
          pendingSelections: pending,
          page: query.page,
          pageSize: query.pageSize,
        });
      });
    },
    async selection(context: OrganizationContext, id: string) {
      return read(context, async (client) => {
        const row = (
          await client.query<SelectionRow>(
            `select s.*,s.event_date::text as event_date,
        b.reference,b.state as bet_state,c.name as bookmaker,b.tipster_id,t.name as tipster_name
        from finance.selection s
        join finance.bet b on b.id=s.bet_id and b.organization_id=s.organization_id
        join finance.catalog c on c.id=b.bookmaker_id and c.organization_id=b.organization_id
        left join finance.catalog t on t.id=b.tipster_id and t.organization_id=b.organization_id
        where s.organization_id=current_setting($$app.organization_id$$, true)::uuid and s.id=$1`,
            [id],
          )
        ).rows[0];
        if (!row) throw new FinanceError('NOT_FOUND');
        return calendarDto(row);
      });
    },
    async status(context: OrganizationContext) {
      return read(context, async (client) => {
        const providers = [];
        for (const provider of ['thesportsdb', 'tavily'] as const) {
          const used = await usage(client, provider);
          providers.push({
            provider,
            enabled: config[provider],
            dailyUsed: used.daily,
            dailyLimit: EVENT_LIMITS[provider].daily,
            monthlyUsed: used.monthly,
            monthlyLimit: EVENT_LIMITS[provider].monthly,
          });
        }
        return eventSearchStatusSchema.parse({ providers });
      });
    },
    async search(context: OrganizationContext, id: string) {
      return read(context, async (client) => {
        const row = (
          await client.query<SearchRow>(
            'select * from integration.event_search where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1',
            [id],
          )
        ).rows[0];
        if (!row) throw new FinanceError('NOT_FOUND');
        return searchDto(row);
      });
    },
    async searches(context: OrganizationContext, selectionId: string) {
      return read(context, async (client) => {
        const rows = (
          await client.query<SearchRow>(
            'select * from integration.event_search where organization_id=current_setting($$app.organization_id$$, true)::uuid and selection_id=$1 order by created_at desc,id desc limit 20',
            [selectionId],
          )
        ).rows;
        return rows.map(searchDto);
      });
    },
    request(context: OrganizationContext, key: string, input: EventSearchInput) {
      const command = eventSearchInputSchema.parse(input);
      const hash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
      return transaction(context, async (client) => {
        await client.query('select pg_advisory_xact_lock(783420096)');
        const previous = (
          await client.query<SearchRow>(
            'select * from integration.event_search where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1',
            [key],
          )
        ).rows[0];
        if (previous) {
          if (previous.actor !== context.userId || previous.hash !== hash)
            throw new FinanceError('IDEMPOTENCY_CONFLICT');
          return searchDto(previous);
        }
        if (!config[command.provider]) throw new Error('EVENT_PROVIDER_DISABLED');
        const selection = (
          await client.query<{ event: string; sport: string | null }>(
            'select event,sport from finance.selection where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1',
            [command.selectionId],
          )
        ).rows[0];
        if (!selection) throw new FinanceError('NOT_FOUND');
        const fingerprint = eventFingerprint(selection.event, selection.sport);
        const cached = command.refresh
          ? undefined
          : (
              await client.query<SearchRow>(
                // The cache is organization-scoped: a completed search of another tenant can
                // never be reused, so `cached_from` always points inside the same organization.
                `select * from integration.event_search
          where organization_id=current_setting($$app.organization_id$$, true)::uuid
          and provider=$1 and event_fingerprint=$2 and date_hint is not distinct from $3::text
          and state='complete' and cached_from is null and completed_at > now()-interval '24 hours'
          order by completed_at desc limit 1`,
                [command.provider, fingerprint, command.dateHint],
              )
            ).rows[0];
        if (!cached) {
          const active = (
            await client.query<{ count: number }>(
              "select count(*)::int as count from integration.event_search where organization_id=current_setting($$app.organization_id$$, true)::uuid and state in ('pending','processing')",
            )
          ).rows[0]!.count;
          if (active >= 100) throw new Error('EVENT_QUEUE_FULL');
        }
        const query = selection.event;
        const row = (
          await client.query<SearchRow>(
            `insert into integration.event_search
          (id,actor,hash,selection_id,provider,query,event_fingerprint,date_hint,state,candidates,cached_from,completed_at)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,case when $11::uuid is null then null else now() end) returning *`,
            [
              key,
              context.userId,
              hash,
              command.selectionId,
              command.provider,
              query,
              fingerprint,
              command.dateHint,
              cached ? 'complete' : 'pending',
              JSON.stringify(cached?.candidates ?? []),
              cached?.id ?? null,
            ],
          )
        ).rows[0]!;
        return searchDto(row);
      });
    },
    /** Workers iterate organizations and pass the matching context (never a client value). */
    claim(context: OrganizationContext) {
      return transaction(context, async (client) => {
        await client.query('select pg_advisory_xact_lock(783420096)');
        // An interrupted external call is never retried automatically or charged again.
        await client.query(
          "update integration.event_search set state='failed',error_code='EVENT_OUTCOME_UNCERTAIN',completed_at=now() where organization_id=current_setting($$app.organization_id$$, true)::uuid and state='processing' and started_at < now()-interval '5 minutes'",
        );
        const enabled = (['thesportsdb', 'tavily'] as const).filter((provider) => config[provider]);
        for (const provider of enabled) {
          const used = await usage(client, provider);
          if (used.minute >= EVENT_LIMITS[provider].minute) continue;
          const row = (
            await client.query<SearchRow>(
              "select * from integration.event_search where organization_id=current_setting($$app.organization_id$$, true)::uuid and state='pending' and provider=$1 order by created_at,id for update skip locked limit 1",
              [provider],
            )
          ).rows[0];
          if (!row) continue;
          if (
            used.daily >= EVENT_LIMITS[provider].daily ||
            used.monthly >= EVENT_LIMITS[provider].monthly
          ) {
            await client.query(
              "update integration.event_search set state='failed',error_code='EVENT_QUOTA_REACHED',completed_at=now() where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1",
              [row.id],
            );
            continue;
          }
          await client.query(
            "update integration.event_search set state='processing',started_at=now() where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1",
            [row.id],
          );
          return searchDto({ ...row, state: 'processing' });
        }
        return null;
      });
    },
    async complete(context: OrganizationContext, id: string, candidates: EventCandidate[]) {
      if (candidates.length > 5) throw new Error('INVALID_EVENT_CANDIDATES');
      const parsed = candidates.map((item) => eventCandidateSchema.parse(item));
      await tenant.withOrganizationTransaction(context, async (client) => {
        await client.query(
          "update integration.event_search set state='complete',candidates=$2,completed_at=now() where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1 and state='processing'",
          [id, JSON.stringify(parsed)],
        );
      });
    },
    async fail(context: OrganizationContext, id: string, code: string) {
      const allowed = [
        'EVENT_RATE_LIMITED',
        'EVENT_CONNECTION_FAILED',
        'EVENT_INVALID_RESPONSE',
        'EVENT_PROVIDER_UNAVAILABLE',
      ];
      await tenant.withOrganizationTransaction(context, async (client) => {
        await client.query(
          "update integration.event_search set state='failed',error_code=$2,completed_at=now() where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1 and state='processing'",
          [id, allowed.includes(code) ? code : 'EVENT_CONNECTION_FAILED'],
        );
      });
    },
  };
}
export type EventService = ReturnType<typeof createEventService>;

export async function updateEvent(
  client: PoolClient,
  command: Extract<FinanceCommand, { type: 'event.update' }>,
) {
  validateEventDate(command);
  if (
    command.scheduleStatus === 'postponed' &&
    (command.eventDate || command.eventAt || command.dateStatus !== 'pending')
  )
    throw new FinanceError('INVALID_FINANCIAL_OPERATION');
  const before = (
    await client.query<SelectionRow>(
      'select *,event_date::text as event_date from finance.selection where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1 for update',
      [command.selectionId],
    )
  ).rows[0];
  if (!before) throw new FinanceError('NOT_FOUND');
  let evidence: EventCandidate | null = null;
  if (command.candidateId) {
    const row = (
      await client.query<{ candidate: unknown }>(
        `select candidate from integration.event_search s,
      lateral jsonb_array_elements(s.candidates) candidate where s.organization_id=current_setting($$app.organization_id$$, true)::uuid and s.selection_id=$1 and s.state='complete'
      and s.event_fingerprint=$2 and candidate->>'id'=$3 order by s.created_at desc limit 1`,
        [before.id, eventFingerprint(before.event, before.sport), command.candidateId],
      )
    ).rows[0];
    if (!row) throw new FinanceError('STATE_CONFLICT');
    evidence = eventCandidateSchema.parse(row.candidate);
  }
  await client.query(
    `update finance.selection set event_date=$2,event_at=$3,date_status=$4,
    schedule_status=$5,date_source=$6,date_evidence=$7 where organization_id=current_setting($$app.organization_id$$, true)::uuid and id=$1`,
    [
      before.id,
      command.eventDate ?? (command.eventAt ? saoPauloDate(new Date(command.eventAt)) : null),
      command.eventAt,
      command.dateStatus,
      command.scheduleStatus,
      evidence?.provider ?? 'manual',
      JSON.stringify(evidence),
    ],
  );
  // Use the bet entity for the append-only audit and the attachment retention grace period.
  return { id: before.bet_id, before };
}
