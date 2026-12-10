import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { FinanceError, type ReportService } from '@stakeframe/db';
import type { OrganizationContext } from '@stakeframe/db';
import {
  apiErrorSchema,
  reportQuerySchema,
  reportDetailQuerySchema,
  reportSchema,
  reportBetPageSchema,
  reportOptionsSchema,
  financialTimelineQuerySchema,
  financialTimelineSchema,
  analyticsDashboardSchema,
  analyticsSplitsSchema,
} from '@stakeframe/shared';
import type { OwnerAuth } from './auth.js';
import type { TelegramSessionGate } from './telegram-session-routes.js';
import { ownerSessionSecurity } from './openapi.js';
import { sendApiError } from './api-errors.js';

export function registerReportRoutes(
  app: FastifyInstance,
  auth: OwnerAuth | undefined,
  service: ReportService | undefined,
  miniApp?: TelegramSessionGate,
) {
  const contexts = new WeakMap<FastifyRequest, OrganizationContext>();
  const authorize = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!auth) return sendApiError(request, reply, 503, 'AUTH_NOT_CONFIGURED');
    const owner = await auth.getOwner(fromNodeHeaders({ cookie: request.headers.cookie }));
    if (!owner) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    if (owner.status === 'consent_required')
      return sendApiError(request, reply, 403, 'CONSENT_REQUIRED');
    if (!service) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
    // The organization always comes from the authenticated user — never from the client.
    contexts.set(request, await service.ensureContext(owner.user.id));
  };
  const execute = async (
    request: FastifyRequest,
    reply: FastifyReply,
    action: () => Promise<unknown>,
  ) => {
    try {
      return reply.send(await action());
    } catch (error) {
      if (error instanceof FinanceError)
        return sendApiError(
          request,
          reply,
          error.code === 'INVALID_FINANCIAL_OPERATION' ? 400 : 409,
          error.code,
        );
      throw error;
    }
  };
  const base = { tags: ['Análises'], security: ownerSessionSecurity };
  const errors = {
    400: apiErrorSchema,
    401: apiErrorSchema,
    409: apiErrorSchema,
    500: apiErrorSchema,
    503: apiErrorSchema,
    default: apiErrorSchema,
  };
  const rateRows = z.array(
    z.object({
      date: z.iso.date(),
      base: z.literal('BRL'),
      quote: z.enum(['USD', 'MXN', 'EUR']),
      rate: z.number().positive(),
    }),
  );
  type RateRows = z.infer<typeof rateRows>;
  let cachedRates: { rows: RateRows; expires: number } | undefined;
  let fetching: Promise<RateRows> | undefined;
  async function loadRates() {
    const response = await fetch(
      'https://api.frankfurter.dev/v2/rates?base=BRL&quotes=USD,EUR,MXN',
      {
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!response.ok) throw new Error('FX_UNAVAILABLE');
    const rows = rateRows.parse(await response.json());
    if (new Set(rows.map((row) => row.quote)).size !== 3) throw new Error('FX_INCOMPLETE');
    cachedRates = { rows, expires: Date.now() + 60 * 60_000 };
    return rows;
  }
  app.get(
    '/api/v1/reports/exchange-rates',
    {
      onRequest: (request, reply) =>
        miniApp && typeof request.headers['x-telegram-init-data'] === 'string'
          ? miniApp.authorizeMiniApp(request, reply)
          : authorize(request, reply),
      schema: {
        ...base,
        operationId: 'getDisplayExchangeRates',
        summary: 'Consultar câmbio de referência da banca',
        response: { 200: rateRows, ...errors },
      },
    },
    async (request, reply) => {
      if (cachedRates && cachedRates.expires > Date.now()) return cachedRates.rows;
      fetching ??= loadRates().finally(() => {
        fetching = undefined;
      });
      try {
        return await fetching;
      } catch {
        return sendApiError(request, reply, 503, 'REPORT_SERVICE_UNAVAILABLE');
      }
    },
  );
  app.get(
    '/api/v1/reports',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getPerformanceReport',
        summary: 'Analisar resultados por data do último evento',
        querystring: reportQuerySchema,
        response: { 200: reportSchema, ...errors },
      },
    },
    (request, reply) =>
      execute(request, reply, () =>
        service!.report(contexts.get(request)!, reportQuerySchema.parse(request.query)),
      ),
  );
  // STK-F2-02 — dashboard analítico: agregação única e curta (ROI, P&L, yield,
  // N + aviso de baixa amostra), com cache curto em memória no serviço.
  app.get(
    '/api/v1/dashboard',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getAnalyticsDashboard',
        summary: 'Consultar ROI, P&L, yield e N juntos com aviso de baixa amostra',
        querystring: reportQuerySchema,
        response: { 200: analyticsDashboardSchema, ...errors },
      },
    },
    (request, reply) =>
      execute(request, reply, () =>
        service!.dashboard(contexts.get(request)!, reportQuerySchema.parse(request.query)),
      ),
  );
  // STK-F2-03 — os 12 splits: mesma sessão, autorização e RLS dos relatórios,
  // com os mesmos filtros combináveis aplicados a cada dimensão.
  app.get(
    '/api/v1/analytics/splits',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getAnalyticsSplits',
        summary: 'Comparar ROI, P&L, yield e N nas 12 dimensões',
        querystring: reportQuerySchema,
        response: { 200: analyticsSplitsSchema, ...errors },
      },
    },
    (request, reply) =>
      execute(request, reply, () =>
        service!.splits(contexts.get(request)!, reportQuerySchema.parse(request.query)),
      ),
  );
  app.get(
    '/api/v1/analytics/financial-timeline',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getFinancialTimeline',
        summary: 'Consultar movimentações financeiras por data efetiva',
        querystring: financialTimelineQuerySchema,
        response: { 200: financialTimelineSchema, ...errors },
      },
    },
    (request, reply) =>
      execute(request, reply, () =>
        service!.financialTimeline(
          contexts.get(request)!,
          financialTimelineQuerySchema.parse(request.query),
        ),
      ),
  );
  app.get(
    '/api/v1/reports/bets',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getPerformanceBets',
        summary: 'Detalhar as apostas incluídas nos indicadores',
        querystring: reportDetailQuerySchema,
        response: { 200: reportBetPageSchema, ...errors },
      },
    },
    (request, reply) =>
      execute(request, reply, () =>
        service!.bets(contexts.get(request)!, reportDetailQuerySchema.parse(request.query)),
      ),
  );
  app.get(
    '/api/v1/reports/options',
    {
      onRequest: authorize,
      schema: {
        ...base,
        operationId: 'getReportOptions',
        summary: 'Consultar esportes disponíveis nas análises',
        response: { 200: reportOptionsSchema, ...errors },
      },
    },
    (request, reply) => execute(request, reply, () => service!.options(contexts.get(request)!)),
  );
  for (const kind of ['csv', 'json'] as const) {
    app.get(
      `/api/v1/exports/${kind}`,
      {
        onRequest: authorize,
        schema: {
          ...base,
          operationId: kind === 'csv' ? 'exportFilteredBets' : 'exportStructuredHistory',
          summary:
            kind === 'csv'
              ? 'Exportar todas as apostas do filtro em CSV'
              : 'Exportar histórico estruturado privado em JSON',
          ...(kind === 'csv' ? { querystring: reportQuerySchema } : {}),
          response: { ...errors },
        },
      },
      async (request, reply) => {
        try {
          const query = kind === 'csv' ? reportQuerySchema.parse(request.query) : undefined;
          const stream = await service!.export(kind, contexts.get(request)!, query);
          const filename =
            kind === 'csv'
              ? `stakeframe-apostas-${query!.from}-${query!.to}.csv`
              : 'stakeframe-historico.json';
          reply.type(
            kind === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
          );
          reply.header('content-disposition', `attachment; filename="${filename}"`);
          const disconnect = () => {
            if (!stream.destroyed) stream.destroy();
          };
          reply.raw.once('close', disconnect);
          stream.once('close', () => reply.raw.off('close', disconnect));
          return reply.send(stream);
        } catch (error) {
          if (error instanceof FinanceError)
            return sendApiError(
              request,
              reply,
              error.code === 'INVALID_FINANCIAL_OPERATION' ? 400 : 409,
              error.code,
            );
          throw error;
        }
      },
    );
  }
}
