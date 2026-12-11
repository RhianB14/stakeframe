import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  FinanceError,
  type Database,
  type FinanceService,
  type OrganizationContext,
  type PolymarketAlertsService,
} from '@stakeframe/db';
import {
  apiErrorSchema,
  betQuerySchema,
  commandHeadersSchema,
  commandResultSchema,
  displayedGameTime,
  dotAccessCodeSchema,
  dotAccessCreatedSchema,
  dotAccessStatusSchema,
  dotBetsSchema,
  dotBotBetsSchema,
  dotBotEditSchema,
  dotManualEditSchema,
  pageQuerySchema,
  positionEntryTime,
} from '@stakeframe/shared';
import { z } from 'zod';
import type { OwnerAuth } from './auth.js';
import { sendApiError } from './api-errors.js';
import { ownerSessionSecurity } from './openapi.js';

const base = '/api/v1/dot-bets';
const cookieName = 'stakeframe-dot-bets';
// Chrome caps persistent cookies at 400 days. Each authenticated request refreshes
// the browser's cookie. The server-side access itself has no expiration date.
const cookieMaxAge = 400 * 24 * 60 * 60;
const newSecret = () => randomBytes(32).toString('hex');
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const responseErrors = { default: apiErrorSchema };
const saved = z.object({ saved: z.boolean() });
type Grant = {
  user_id: string;
  organization_id: string;
  grant_id: string;
  expires_at: Date | null;
  activated: boolean;
};

export function registerDotBetRoutes(
  app: FastifyInstance,
  auth?: OwnerAuth,
  database?: Database,
  finance?: FinanceService,
  polymarket?: PolymarketAlertsService,
) {
  const contexts = new WeakMap<FastifyRequest, { context: OrganizationContext; grant: Grant }>();
  const originAllowed = (request: FastifyRequest) =>
    request.headers.origin === auth?.origin && request.headers['sec-fetch-site'] !== 'cross-site';
  const cookie = (token: string) =>
    `${cookieName}=${token}; Path=${base}; Max-Age=${cookieMaxAge}; HttpOnly; SameSite=Strict` +
    (auth?.origin.startsWith('https:') ? '; Secure' : '');

  const ownerContexts = new WeakMap<FastifyRequest, OrganizationContext>();
  const ownerGate = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!auth || !database || !finance)
      return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
    if (request.method !== 'GET' && !originAllowed(request))
      return sendApiError(request, reply, 403, 'ORIGIN_NOT_ALLOWED');
    const owner = await auth.getOwner(fromNodeHeaders({ cookie: request.headers.cookie }));
    if (!owner) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    if (owner.status === 'consent_required')
      return sendApiError(request, reply, 403, 'CONSENT_REQUIRED');
    if (owner.organization.role !== 'owner' && owner.organization.role !== 'superadmin')
      return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    ownerContexts.set(request, await finance.ensureContext(owner.user.id));
  };
  const delegateGate = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!auth || !database || !finance)
      return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
    if (request.method !== 'GET' && !originAllowed(request))
      return sendApiError(request, reply, 403, 'ORIGIN_NOT_ALLOWED');
    const token = new RegExp(`(?:^|;\\s*)${cookieName}=([a-f0-9]{64})(?:;|$)`).exec(
      request.headers.cookie ?? '',
    )?.[1];
    if (!token) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    const { rows } = await database.pool.query<Grant>(
      'select user_id, organization_id, grant_id from integration.dot_bet_access where secret_hash=$1 and activated',
      [hash(token)],
    );
    const grant = rows[0];
    if (!grant) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    const account = await auth.resolveAccess(grant.user_id, {
      expiresAt: '',
    });
    if (
      account?.status !== 'ok' ||
      account.organization.id !== grant.organization_id ||
      (account.organization.role !== 'owner' && account.organization.role !== 'superadmin')
    )
      return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    reply.header('Set-Cookie', cookie(token));
    contexts.set(request, {
      grant,
      context: {
        userId: grant.user_id,
        organizationId: grant.organization_id,
        role: account.organization.role,
      },
    });
  };

  const tags = ['Apostas'];
  const dotSecurity = [{ dotBetSession: [] }];
  const manage = '/api/v1/account/dot-bet-access';

  app.get(
    manage,
    {
      onRequest: ownerGate,
      schema: {
        tags,
        operationId: 'getDotBetAccess',
        security: ownerSessionSecurity,
        response: { 200: dotAccessStatusSchema, ...responseErrors },
      },
    },
    async (request) => {
      const { userId, organizationId } = ownerContexts.get(request)!;
      const { rows } = await database!.pool.query<Grant>(
        'select expires_at, activated from integration.dot_bet_access where user_id=$1 and organization_id=$2 and (activated or expires_at > now())',
        [userId, organizationId],
      );
      return {
        expiresAt: rows[0]?.expires_at?.toISOString() ?? null,
        activated: rows[0]?.activated ?? false,
      };
    },
  );
  app.post(
    manage,
    {
      onRequest: ownerGate,
      schema: {
        tags,
        operationId: 'createDotBetAccess',
        security: ownerSessionSecurity,
        response: { 200: dotAccessCreatedSchema, ...responseErrors },
      },
    },
    async (request) => {
      const { userId, organizationId } = ownerContexts.get(request)!;
      const code = newSecret();
      const { rows } = await database!.pool.query<Grant>(
        `insert into integration.dot_bet_access (user_id, organization_id, grant_id, secret_hash, expires_at)
       values ($1, $2, $3, $4, now() + interval '7 days')
       on conflict (user_id) do update set organization_id=excluded.organization_id,
         grant_id=excluded.grant_id, secret_hash=excluded.secret_hash, activated=false,
         expires_at=excluded.expires_at returning expires_at`,
        [userId, organizationId, randomUUID(), hash(code)],
      );
      return { code, expiresAt: rows[0]!.expires_at!.toISOString(), activated: false };
    },
  );
  app.delete(
    manage,
    {
      onRequest: ownerGate,
      schema: {
        tags,
        operationId: 'revokeDotBetAccess',
        security: ownerSessionSecurity,
        response: { 200: saved, ...responseErrors },
      },
    },
    async (request) => {
      const { userId, organizationId } = ownerContexts.get(request)!;
      await database!.pool.query(
        'delete from integration.dot_bet_access where user_id=$1 and organization_id=$2',
        [userId, organizationId],
      );
      return { saved: true };
    },
  );

  app.post(
    base + '/session',
    {
      bodyLimit: 512,
      schema: {
        tags,
        operationId: 'redeemDotBetCode',
        body: dotAccessCodeSchema,
        response: { 200: dotAccessStatusSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      if (!auth || !database || !finance)
        return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      if (!originAllowed(request)) return sendApiError(request, reply, 403, 'ORIGIN_NOT_ALLOWED');
      const code = dotAccessCodeSchema.parse(request.body).code;
      const token = newSecret();
      const result = await database.pool.query(
        `update integration.dot_bet_access set secret_hash=$2, activated=true, expires_at=null
       where secret_hash=$1 and not activated and expires_at > now()`,
        [hash(code), hash(token)],
      );
      if (result.rowCount !== 1) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
      reply.header('Set-Cookie', cookie(token));
      return { expiresAt: null, activated: true };
    },
  );
  app.get(
    base + '/manual',
    {
      onRequest: delegateGate,
      schema: {
        tags,
        operationId: 'listDotManualBets',
        security: dotSecurity,
        querystring: betQuerySchema,
        response: { 200: dotBetsSchema, ...responseErrors },
      },
    },
    async (request) => {
      const { context } = contexts.get(request)!;
      return finance!.dotBets(context, betQuerySchema.parse(request.query));
    },
  );
  app.post(
    base + '/manual',
    {
      onRequest: delegateGate,
      bodyLimit: 65_536,
      schema: {
        tags,
        operationId: 'editDotManualBet',
        security: dotSecurity,
        headers: commandHeadersSchema,
        body: dotManualEditSchema,
        response: { 200: commandResultSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      const { context, grant } = contexts.get(request)!;
      const key = commandHeadersSchema.parse(request.headers)['idempotency-key'];
      try {
        return await finance!.command({ ...context, userId: 'dot:' + grant.grant_id }, key, {
          ...dotManualEditSchema.parse(request.body),
          type: 'bet.update',
          reason: 'Edição delegada ao Dot',
        });
      } catch (error) {
        if (!(error instanceof FinanceError)) throw error;
        return sendApiError(
          request,
          reply,
          error.code === 'NOT_FOUND'
            ? 404
            : error.code === 'INVALID_FINANCIAL_OPERATION'
              ? 400
              : 409,
          error.code,
        );
      }
    },
  );
  app.get(
    base + '/polymarket',
    {
      onRequest: delegateGate,
      schema: {
        tags,
        operationId: 'listDotPolymarketBets',
        security: dotSecurity,
        querystring: pageQuerySchema,
        response: { 200: dotBotBetsSchema, ...responseErrors },
      },
    },
    async (request, reply) => {
      if (!polymarket) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const { state } = await polymarket.paperState(contexts.get(request)!.context);
      const { page, pageSize } = pageQuerySchema.parse(request.query);
      const entries = (state?.real?.entries ?? []).filter((entry) => !entry.reason);
      const items = entries
        .sort((a, b) => positionEntryTime(b) - positionEntryTime(a))
        .slice((page - 1) * pageSize, page * pageSize)
        .map((row) => {
          const edit = state?.real?.annotations?.[row.orderId];
          return {
            orderId: row.orderId,
            label: edit?.label ?? '',
            sport: edit?.sport ?? '',
            recordedSport: row.sport ?? '',
            note: edit?.note ?? '',
            startsAt: edit?.startsAt ?? null,
            eventStartsAt: displayedGameTime(row.timing, edit?.startsAt)?.startsAt ?? null,
            eventDate: row.eventDate ?? null,
            market: row.market,
            side: row.side,
            placedAt: positionEntryTime(row),
          };
        });
      return { items, total: entries.length };
    },
  );
  app.post(
    base + '/polymarket',
    {
      onRequest: delegateGate,
      schema: {
        tags,
        operationId: 'editDotPolymarketBet',
        security: dotSecurity,
        body: dotBotEditSchema,
        response: { 200: saved, ...responseErrors },
      },
    },
    async (request, reply) => {
      if (!polymarket) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const { context } = contexts.get(request)!;
      const { orderId, sport, ...edit } = dotBotEditSchema.parse(request.body);
      for (let attempt = 0; attempt < 3; attempt++) {
        const { state, revision } = await polymarket.paperState(context);
        if (!state?.real?.entries.some((row) => row.orderId === orderId && !row.reason))
          return sendApiError(request, reply, 404, 'NOT_FOUND');
        const annotation = state.real.annotations?.[orderId];
        const result = await polymarket.paperState(context, {
          revision,
          state: {
            ...state,
            real: {
              ...state.real,
              annotations: {
                ...state.real.annotations,
                [orderId]: { ...annotation, ...edit, sport: sport ?? annotation?.sport ?? '' },
              },
            },
          },
        });
        if (result.saved) return { saved: true };
      }
      return { saved: false };
    },
  );
}
