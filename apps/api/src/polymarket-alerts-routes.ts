import { createHash } from 'node:crypto';
import { createPublicClient, erc20Abi, formatUnits, http } from 'viem';
import { polygon } from 'viem/chains';
import { AssetType, createSecureClient } from '@polymarket/client';
import { fetchBalanceAllowance } from '@polymarket/client/actions';
import { privateKey } from '@polymarket/client/viem';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import {
  PolymarketAlertsError,
  createPolymarketMarketTags,
  type PolymarketAlertsService,
  type PolymarketRecommendationStore,
  type PolymarketTradeStore,
} from '@stakeframe/db';
import type { FreebetService, OrganizationContext } from '@stakeframe/db';
import {
  ALERT_DEFAULT_THRESHOLD,
  ALERT_WINDOW_MINUTES,
  apiErrorSchema,
  favoriteCopyChangeSchema,
  favoriteCopyRuleSchema,
  identifyCopySport,
  polymarketAlertConfigInputSchema,
  polymarketAlertConfigSchema,
  polymarketAlertLimitsSchema,
  polymarketFavoriteCreatedSchema,
  polymarketFavoriteInputSchema,
  polymarketFavoriteRemovedSchema,
  polymarketFavoritesResponseSchema,
  polymarketWalletSchema,
  polymarketTradeFeedSchema,
  polymarketRegionCheckSchema,
  polymarketWalletVerificationSchema,
  polymarketWalletBalanceSchema,
  polymarketPaperBooksInputSchema,
  polymarketPaperBooksSchema,
  polymarketPaperResolutionsSchema,
  telegramReceiptPageSchema,
  telegramReceiptRetrySchema,
  telegramReceiptReviewSchema,
  polymarketPaperStateSchema,
  trialReportSchema,
  trialQuerySchema,
  trialScheduleEditSchema,
  trialScheduleResultSchema,
  clutchBatchSchema,
  polymarketBotUptimeSchema,
  polymarketProfitQuerySchema,
  polymarketProfitSchema,
  polymarketPaperStateUpdateSchema,
  polymarketTradeAlertSchema,
  polymarketTipCategorySettingSchema,
  recommendationCompareQuerySchema,
  recommendationComparisonSchema,
  recommendationCopySchema,
  recommendationFiltersSchema,
  recommendationListQuerySchema,
  recommendationListSchema,
  recommendationLookupResultSchema,
  recommendationLookupSchema,
  recommendationOptionsSchema,
  summarizeRecommendationBot,
  type PolymarketFavorite,
} from '@stakeframe/shared';
import type { OwnerAuth } from './auth.js';
import { ownerSessionSecurity } from './openapi.js';
import { sendApiError } from './api-errors.js';
import { createGameSchedule } from './polymarket-schedule.js';
import { createProfitReader } from './polymarket-profit.js';

const collateralAddress = '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB';
const polygonUsdcAddress = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359';
const polygonClient = createPublicClient({
  chain: polygon,
  transport: http(undefined, { timeout: 5000, retryCount: 0 }),
});

function favoriteForBrowser({
  copyEnabledAt: _executorTimestamp,
  ...favorite
}: PolymarketFavorite) {
  return favorite;
}

/**
 * STK-F2-16 — favoritos e configuração de alertas de atividade Polymarket.
 *
 * O gate é o MESMO das demais rotas privadas (sessão + origem + consentimento) e
 * a organização vem SEMPRE do usuário autenticado, nunca do corpo: um cliente
 * que mandasse `userId` ou `organizationId` veria os favoritos e a cota diária
 * de outra conta. O usuário também vem do contexto — é ele quem tem o fuso, as
 * quiet hours e a cota.
 *
 * O que estas rotas NÃO fazem, e a ausência é estrutural:
 *
 *  - Não expõem o Composite Score. Não existe rota de leitura, nem
 *    `score=true` na query, nem campo opcional na resposta. O score é gravado
 *    pelo job silencioso e nenhuma linha deste arquivo o menciona.
 *  - Não ligam alerta ao favoritar. `POST /favorites` grava o favorito e nada
 *    mais; a ativação é `PUT /alerts/config`, uma chamada separada. Um cliente
 *    que favorite sem chamar a segunda recebe a lista com `alertEnabled: false`,
 *    e a tela escreve que nenhum alerta está ativo.
 *
 * Os erros usam os códigos estáveis de `apiErrorCodeSchema`. O excedente do
 * limite de 10 é `FAVORITES_LIMIT_REACHED` (409), porque o estado é de
 * conflito com um limite do produto, e não de requisição inválida: o pedido é
 * bem formado e o que falta é vaga.
 */
export function registerPolymarketAlertsRoutes(
  app: FastifyInstance,
  auth: OwnerAuth | undefined,
  service: PolymarketAlertsService | undefined,
  finance: FreebetService | undefined,
  /**
   * STK-F2-16: o nome publicado pela origem para uma carteira, lido das MESMAS
   * tabelas que a tela de ranking lê. É injetado em vez de lido aqui porque a
   * rota é a camada HTTP e a leitura é dado: injetar mantém o SQL de produto em
   * um único lugar (`polymarketRankingStore`) e permite ao teste montar um
   * leitor sem abrir conexão.
   *
   * Devolve `''` quando a carteira não está mais na janela ingerida, e isso é
   * um resultado legítimo: um favorito sem nome continua válido e a tela mostra
   * a carteira pública, que é o identificador honesto.
   */
  traderName: (proxyWallet: string) => Promise<string> = async () => '',
  trades?: PolymarketTradeStore,
  recommendations?: PolymarketRecommendationStore,
) {
  const marketTags = createPolymarketMarketTags();
  const fillGameTimes = createGameSchedule();
  const readProfit = createProfitReader();
  const contexts = new WeakMap<FastifyRequest, OrganizationContext>();
  const executorRequests = new WeakSet<FastifyRequest>();
  const errors = {
    400: apiErrorSchema,
    401: apiErrorSchema,
    403: apiErrorSchema,
    404: apiErrorSchema,
    409: apiErrorSchema,
    500: apiErrorSchema,
    503: apiErrorSchema,
    default: apiErrorSchema,
  };
  const authorize = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!auth) return sendApiError(request, reply, 503, 'AUTH_NOT_CONFIGURED');
    if (
      request.method !== 'GET' &&
      (request.headers.origin !== auth.origin || request.headers['sec-fetch-site'] === 'cross-site')
    )
      return sendApiError(request, reply, 403, 'ORIGIN_NOT_ALLOWED');
    const owner = await auth.getOwner(fromNodeHeaders({ cookie: request.headers.cookie }));
    if (!owner) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    if (owner.status === 'consent_required')
      return sendApiError(request, reply, 403, 'CONSENT_REQUIRED');
    if (!service || !finance) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
    // O contexto do tenant é provisionado no primeiro uso, como nas demais
    // rotas privadas; o `userId` do contexto é o dono dos favoritos.
    contexts.set(request, await finance.ensureContext(owner.user.id));
  };
  const authorizePaper = async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) return authorize(request, reply);
    const token = /^Bearer ([0-9a-f]{64})$/.exec(header)?.[1];
    if (!token || !service) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    const heartbeat =
      request.method === 'GET' && request.routeOptions.url === '/api/v1/polymarket/paper-state';
    const context = await service.authenticatePaperExecutor(
      createHash('sha256').update(token).digest('hex'),
      heartbeat,
    );
    if (!context) return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
    contexts.set(request, context);
    executorRequests.add(request);
  };

  const execute = async (
    request: FastifyRequest,
    reply: FastifyReply,
    action: () => Promise<unknown>,
  ) => {
    try {
      return reply.send(await action());
    } catch (error) {
      if (error instanceof PolymarketAlertsError) {
        const status =
          error.code === 'FAVORITE_NOT_FOUND'
            ? 404
            : error.code === 'ALERT_CONFIG_INVALID' || error.code === 'FAVORITE_INVALID'
              ? 400
              : 409;
        return sendApiError(request, reply, status, error.code);
      }
      throw error;
    }
  };
  const common = { tags: ['Integrações'], security: ownerSessionSecurity };
  const walletParams = z.object({ proxyWallet: polymarketWalletSchema });

  async function measureRecommendation<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: 'ranking' | 'options',
    read: () => Promise<T>,
  ) {
    reply.header('Cache-Control', 'no-store');
    const start = performance.now();
    let failed = true;
    try {
      const result = await read();
      failed = false;
      return result;
    } finally {
      const durationMs = Math.round(performance.now() - start);
      reply.header('Server-Timing', operation + ';dur=' + durationMs);
      if (failed || durationMs > 2000)
        request.log.warn({ operation, durationMs, failed }, 'POLYMARKET_RECOMMENDATION_READ');
    }
  }

  app.get(
    '/api/v1/polymarket/recommendations',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'listPolymarketRecommendations',
        summary: 'Listar históricos calculados de tipsters da Polymarket',
        querystring: recommendationListQuerySchema,
        response: { 200: recommendationListSchema, ...errors },
      },
    },
    async (request, reply) => {
      if (!recommendations) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const context = contexts.get(request)!;
      const filters = recommendationListQuerySchema.parse(request.query);
      return measureRecommendation(request, reply, 'ranking', async () => {
        const { favorites } = await service!.listFavorites(context, context.userId);
        return recommendations.list(filters, favorites);
      });
    },
  );

  app.get(
    '/api/v1/polymarket/recommendations/options',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPolymarketRecommendationOptions',
        summary: 'Consultar modalidades, ligas e mercados do catálogo de tipsters',
        querystring: recommendationFiltersSchema,
        response: { 200: recommendationOptionsSchema, ...errors },
      },
    },
    async (request, reply) => {
      if (!recommendations) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const filters = recommendationFiltersSchema.parse(request.query);
      return measureRecommendation(request, reply, 'options', () =>
        recommendations.choices(filters),
      );
    },
  );

  app.post(
    '/api/v1/polymarket/recommendations/lookup',
    {
      onRequest: authorize,
      bodyLimit: 1024,
      schema: {
        ...common,
        operationId: 'queuePolymarketRecommendationLookup',
        summary: 'Solicitar análise de uma carteira pública',
        body: recommendationLookupSchema,
        response: { 200: recommendationLookupResultSchema, ...errors },
      },
    },
    async (request, reply) => {
      if (!recommendations) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const { wallet } = recommendationLookupSchema.parse(request.body);
      return { queued: await recommendations.requestWallet(wallet, await traderName(wallet)) };
    },
  );

  app.put(
    '/api/v1/polymarket/recommendations/:proxyWallet/copy',
    {
      onRequest: authorize,
      bodyLimit: 1024,
      schema: {
        ...common,
        operationId: 'setPolymarketRecommendationCopy',
        summary: 'Ativar ou pausar a cópia de um tipster acompanhado',
        params: walletParams,
        body: recommendationCopySchema,
        response: { 200: recommendationCopySchema, ...errors },
      },
    },
    async (request, reply) => {
      const context = contexts.get(request)!;
      const { proxyWallet } = walletParams.parse(request.params);
      const setting = recommendationCopySchema.parse(request.body);
      if (setting.active) {
        await service!.addFavorite(context, context.userId, {
          proxyWallet,
          userName: await traderName(proxyWallet),
        });
      }
      if (!(await service!.setFavoriteCopyPaused(context, proxyWallet, !setting.active))) {
        return sendApiError(request, reply, 404, 'FAVORITE_NOT_FOUND');
      }
      return setting;
    },
  );

  app.get(
    '/api/v1/polymarket/recommendations/compare',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'comparePolymarketRecommendations',
        summary: 'Comparar o histórico público e as execuções reais em até quatro carteiras',
        querystring: recommendationCompareQuerySchema,
        response: { 200: recommendationComparisonSchema, ...errors },
      },
    },
    async (request, reply) => {
      if (!recommendations) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      reply.header('Cache-Control', 'no-store');
      const context = contexts.get(request)!;
      const { wallets: selected, ...filters } = recommendationCompareQuerySchema.parse(
        request.query,
      );
      const wallets = [...new Set(selected.toLowerCase().split(','))];
      const now = Date.now();
      const [{ favorites }, snapshot] = await Promise.all([
        service!.listFavorites(context, context.userId),
        service!.paperState(context),
      ]);
      const real = polymarketPaperStateSchema.parse(snapshot).state?.real;
      const tokens = [
        ...new Set(
          [...(real?.entries ?? []), ...(real?.rejected ?? []), ...(real?.blockedSignals ?? [])]
            .filter((row) => wallets.includes(row.wallet.toLowerCase()))
            .map((row) => row.token),
        ),
      ];
      const [items, markets] = await Promise.all([
        recommendations.compare(filters, favorites, wallets, now),
        recommendations.classifyMarkets(tokens),
      ]);
      return {
        items: items.map((item) => ({
          ...item,
          bot: summarizeRecommendationBot(
            real,
            item.wallet,
            filters,
            (token) => markets.get(token),
            now,
          ),
        })),
      };
    },
  );

  app.post(
    '/api/v1/polymarket/verify-wallet',
    {
      onRequest: authorize,
      bodyLimit: 1024,
      schema: {
        ...common,
        operationId: 'verifyPolymarketWallet',
        summary: 'Validar sessão da carteira com leitura autenticada',
        response: { 200: polymarketWalletVerificationSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const credentials = z
        .object({
          wallet: z.string().regex(/^0x[0-9a-f]{40}$/i),
          key: z.string().regex(/^0x[0-9a-f]{64}$/i),
        })
        .safeParse(request.body);
      if (!credentials.success) return { status: 'invalid' };
      try {
        const client = await createSecureClient({
          wallet: credentials.data.wallet,
          signer: privateKey(credentials.data.key as `0x${string}`),
        });
        if (client.account.wallet.toLowerCase() !== credentials.data.wallet.toLowerCase()) {
          return { status: 'unverified' };
        }
        await fetchBalanceAllowance(
          client,
          { assetType: AssetType.COLLATERAL },
          {
            signal: AbortSignal.timeout(7000),
          },
        );
        return {
          status: 'verified',
          wallet: client.account.wallet,
          signer: client.account.signer,
          walletType: client.account.walletType,
        };
      } catch {
        return { status: 'unverified' };
      }
    },
  );

  const balanceParams = z.object({ wallet: z.string().regex(/^0x[0-9a-f]{40}$/i) });
  const balanceQuery = z.object({ asset: z.enum(['pUSD', 'USDC']).default('pUSD') });
  app.get(
    '/api/v1/polymarket/wallets/:wallet/balance',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'readPolymarketWalletBalance',
        summary: 'Consultar saldo público de pUSD ou USDC da carteira',
        params: balanceParams,
        querystring: balanceQuery,
        response: { 200: polymarketWalletBalanceSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { wallet } = balanceParams.parse(request.params);
      const { asset } = balanceQuery.parse(request.query);
      const token = {
        address: asset === 'USDC' ? polygonUsdcAddress : collateralAddress,
        abi: erc20Abi,
      } as const;
      try {
        const [balance, decimals] = await Promise.all([
          polygonClient.readContract({
            ...token,
            functionName: 'balanceOf',
            args: [wallet.toLowerCase() as `0x${string}`],
          }),
          polygonClient.readContract({ ...token, functionName: 'decimals' }),
        ]);
        return { asset, balance: formatUnits(balance, decimals) };
      } catch {
        return { asset, balance: null };
      }
    },
  );

  app.get(
    '/api/v1/polymarket/execution-region',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'checkPolymarketExecutionRegion',
        summary: 'Verificar disponibilidade de ordens a partir do servidor',
        response: { 200: polymarketRegionCheckSchema, ...errors },
      },
    },
    async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        const response = await fetch('https://polymarket.com/api/geoblock', {
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        });
        if (response.ok) {
          const result = z
            .object({
              blocked: z.boolean(),
              country: z.string().regex(/^[A-Z]{2}$/),
            })
            .safeParse(await response.json());
          if (result.success) {
            return {
              status: result.data.blocked ? 'blocked' : 'allowed',
              country: result.data.country,
            };
          }
        }
      } catch {
        // A failed lookup cannot confirm that orders are available.
      }
      return { status: 'unavailable', country: null };
    },
  );

  app.get(
    '/api/v1/polymarket/paper-trial',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPaperTrial',
        querystring: trialQuerySchema,
        response: { 200: trialReportSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return trialReportSchema.parse(
        await service!.trialReport(contexts.get(request)!, trialQuerySchema.parse(request.query)),
      );
    },
  );
  app.post(
    '/api/v1/polymarket/paper-trial/schedule',
    {
      onRequest: authorize,
      bodyLimit: 1024,
      schema: {
        ...common,
        operationId: 'editTrialSchedule',
        body: trialScheduleEditSchema,
        response: { 200: trialScheduleResultSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return service!.editTrialSchedule(
        contexts.get(request)!,
        trialScheduleEditSchema.parse(request.body),
      );
    },
  );
  app.post(
    '/api/v1/polymarket/paper-trial/clutch',
    {
      onRequest: async (request, reply) => {
        if (!request.headers.authorization?.startsWith('Bearer '))
          return sendApiError(request, reply, 401, 'UNAUTHENTICATED');
        return authorizePaper(request, reply);
      },
      bodyLimit: 16384,
      schema: {
        ...common,
        operationId: 'ingestClutchTrial',
        security: [{ paperExecutor: [] }],
        body: clutchBatchSchema,
        response: {
          200: z.object({ accepted: z.boolean(), needsWallets: z.boolean() }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return service!.clutchBatch(contexts.get(request)!, clutchBatchSchema.parse(request.body));
    },
  );
  const receiptKey = z.object({ key: z.string().regex(/^[a-f0-9]{64}$/) });
  const receiptsQuery = z.object({
    mode: z.enum(['real', 'test']).optional(),
    key: receiptKey.shape.key.optional(),
    issues: z.enum(['1']).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    orderId: z.string().min(1).max(256).optional(),
  });
  app.get(
    '/api/v1/polymarket/telegram-receipts',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'listPolymarketTelegramReceipts',
        querystring: receiptsQuery,
        response: { 200: telegramReceiptPageSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { page, orderId, issues, mode, key } = receiptsQuery.parse(request.query);
      return service!.telegramReceipts(
        contexts.get(request)!,
        page,
        orderId,
        issues === '1',
        mode,
        key,
      );
    },
  );
  app.post(
    '/api/v1/polymarket/telegram-receipts/:key/review',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'reviewPolymarketTelegramReceipt',
        params: receiptKey,
        response: { 200: telegramReceiptReviewSchema, ...errors },
      },
    },
    async (request) =>
      service!.reviewTelegramReceipt(contexts.get(request)!, receiptKey.parse(request.params).key),
  );
  app.post(
    '/api/v1/polymarket/telegram-receipts/:key/retry',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'retryPolymarketTelegramReceipt',
        params: receiptKey,
        response: { 200: telegramReceiptRetrySchema, ...errors },
      },
    },
    async (request) =>
      service!.retryTelegramReceipt(contexts.get(request)!, receiptKey.parse(request.params).key),
  );
  app.get(
    '/api/v1/polymarket/bot-uptime',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPolymarketBotUptime',
        response: { 200: polymarketBotUptimeSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return service!.botUptime(contexts.get(request)!);
    },
  );
  app.get(
    '/api/v1/polymarket/portfolio-pnl',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPolymarketPortfolioPnl',
        querystring: polymarketProfitQuerySchema,
        response: { 200: polymarketProfitSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { period } = polymarketProfitQuerySchema.parse(request.query);
      const { state } = await service!.paperState(contexts.get(request)!);
      const sync = state?.bankroll?.sync;
      const wallet = polymarketWalletSchema.safeParse(sync?.wallet.toLowerCase());
      if (!wallet.success || sync?.issue === 'wallet-changed')
        return sendApiError(request, reply, 503, 'REPORT_SERVICE_UNAVAILABLE');
      try {
        return await readProfit(wallet.data, period);
      } catch {
        return sendApiError(request, reply, 503, 'REPORT_SERVICE_UNAVAILABLE');
      }
    },
  );
  app.get(
    '/api/v1/polymarket/paper-state',
    {
      onRequest: authorizePaper,
      schema: {
        ...common,
        operationId: 'getPolymarketPaperState',
        response: { 200: polymarketPaperStateSchema, ...errors },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const context = contexts.get(request)!;
      const [snapshot, executor] = await Promise.all([
        service!.paperState(context),
        service!.paperExecutorStatus(context.userId),
      ]);
      if (snapshot.state?.real) fillGameTimes(snapshot.state.real.entries);
      return { ...snapshot, executor };
    },
  );
  app.put(
    '/api/v1/polymarket/paper-state',
    {
      onRequest: authorizePaper,
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        ...common,
        operationId: 'savePolymarketPaperState',
        body: polymarketPaperStateUpdateSchema,
        response: { 200: polymarketPaperStateSchema, ...errors },
      },
    },
    async (request) => {
      const update = polymarketPaperStateUpdateSchema.parse(request.body);
      const fromExecutor = executorRequests.has(request);
      if (fromExecutor && update.state.real) fillGameTimes(update.state.real.entries);
      return service!.paperState(contexts.get(request)!, update, fromExecutor);
    },
  );

  const marketResolution = z.object({
    closed: z.boolean().nullish(),
    umaResolutionStatus: z.string().nullish(),
    resolutionStatus: z.string().nullish(),
    clobTokenIds: z.string(),
    outcomePrices: z.string(),
    closedTime: z.string().nullish(),
  });
  app.post(
    '/api/v1/polymarket/paper-resolutions',
    {
      onRequest: authorizePaper,
      schema: {
        ...common,
        operationId: 'getPolymarketPaperResolutions',
        body: polymarketPaperBooksInputSchema,
        response: { 200: polymarketPaperResolutionsSchema, ...errors },
      },
    },
    async (request, reply) => {
      const { tokens } = polymarketPaperBooksInputSchema.parse(request.body);
      const unique = [...new Set(tokens)];
      const requested = new Set(unique);
      const batches = Array.from({ length: Math.ceil(unique.length / 50) }, (_, i) =>
        unique.slice(i * 50, (i + 1) * 50),
      );
      const results = await Promise.allSettled(
        batches.map(async (batch) => {
          const url = new URL('https://gamma-api.polymarket.com/markets');
          url.searchParams.set('closed', 'true');
          url.searchParams.set('limit', String(batch.length));
          for (const token of batch) url.searchParams.append('clob_token_ids', token);
          const response = await fetch(url, {
            signal: AbortSignal.timeout(6500),
            redirect: 'error',
          });
          if (!response.ok) throw new Error('Não foi possível consultar as liquidações.');
          const rows = z.array(z.unknown()).parse(await response.json());
          const payouts: z.infer<typeof polymarketPaperResolutionsSchema> = [];
          for (const row of rows) {
            const parsed = marketResolution.safeParse(row);
            if (!parsed.success || !parsed.data.closed || !hasFinalResolution(parsed.data))
              continue;
            const { clobTokenIds, outcomePrices, closedTime } = parsed.data;
            try {
              const ids = z.array(z.string()).parse(JSON.parse(clobTokenIds));
              const prices = z
                .array(z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]))
                .parse(JSON.parse(outcomePrices))
                .map(Number);
              if (
                ids.length < 2 ||
                new Set(ids).size !== ids.length ||
                ids.length !== prices.length ||
                prices.some((price) => price < 0 || price > 1) ||
                Math.abs(prices.reduce((sum, price) => sum + price, 0) - 1) > 0.000001
              )
                continue;
              const time = Date.parse(closedTime ?? '');
              for (const [index, token] of ids.entries()) {
                if (requested.has(token))
                  payouts.push({
                    token,
                    payout: prices[index]!,
                    resolvedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
                  });
              }
            } catch {
              // A malformed outcome cannot settle a position.
            }
          }
          return payouts;
        }),
      );
      if (results.every((result) => result.status === 'rejected'))
        return sendApiError(request, reply, 503, 'INTERNAL_ERROR');
      return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    },
  );

  app.post(
    '/api/v1/polymarket/paper-books',
    {
      onRequest: authorizePaper,
      schema: {
        ...common,
        operationId: 'quotePolymarketPaperBooks',
        summary: 'Consultar o livro público de ofertas para a simulação',
        body: polymarketPaperBooksInputSchema,
        response: { 200: polymarketPaperBooksSchema, ...errors },
      },
    },
    async (request, reply) => {
      const { tokens } = polymarketPaperBooksInputSchema.parse(request.body);
      reply.header('Cache-Control', 'no-store');
      try {
        const response = await fetch('https://clob.polymarket.com/books', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify([...new Set(tokens)].map((token_id) => ({ token_id }))),
          signal: AbortSignal.timeout(6500),
          redirect: 'error',
        });
        if (response.ok) {
          const result = polymarketPaperBooksSchema.safeParse(await response.json());
          if (result.success) return result.data;
        }
      } catch {
        // A simulated fill requires a successfully read order book.
      }
      return sendApiError(request, reply, 503, 'INTERNAL_ERROR');
    },
  );

  app.get(
    '/api/v1/polymarket/favorites/feed',
    {
      onRequest: authorizePaper,
      schema: {
        ...common,
        operationId: 'listPolymarketFavoriteTrades',
        summary: 'Consultar operações recentes dos traders favoritos',
        response: { 200: polymarketTradeFeedSchema, ...errors },
      },
    },
    async (request, reply) => {
      if (!trades) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const context = contexts.get(request)!;
      const { favorites } = await service!.listFavorites(context, context.userId);
      // Only the authenticated executor can omit alert history and stake comparisons.
      const execution =
        executorRequests.has(request) && request.headers['x-stakeframe-feed'] === 'execution';
      const [feed, preference, deliveries] = await Promise.all([
        trades.recent(
          favorites.map((favorite) => favorite.proxyWallet.toLowerCase()),
          { execution },
        ),
        execution ? null : trades.alertPreference(context.organizationId, context.userId),
        execution ? [] : trades.tipDeliveries(context.organizationId, context.userId),
      ]);
      const tagsOf = await marketTags(feed.trades.map((trade) => trade.eventSlug));
      return {
        ...feed,
        trades: feed.trades.map((trade) => {
          const metadata = tagsOf(trade.eventSlug, trade.timestamp, trade.tokenId);
          const copySport = executorRequests.has(request)
            ? identifyCopySport(trade.eventSlug, trade.market, metadata.tags)
            : undefined;
          return { ...trade, ...metadata, ...(copySport ? { copySport } : {}) };
        }),
        alertMode: preference?.mode ?? 'off',
        deliveries,
      };
    },
  );

  app.put(
    '/api/v1/polymarket/favorites/:proxyWallet/copy',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'setPolymarketFavoriteCopyRule',
        summary: 'Alterar a pausa e os esportes permitidos na cópia real de um favorito',
        params: walletParams,
        body: favoriteCopyChangeSchema,
        response: { 200: favoriteCopyRuleSchema, ...errors },
      },
    },
    async (request, reply) => {
      const context = contexts.get(request)!;
      const { proxyWallet } = walletParams.parse(request.params);
      const change = favoriteCopyChangeSchema.parse(request.body);
      if (!(await service!.setFavoriteCopyRule(context, proxyWallet, change)))
        return sendApiError(request, reply, 409, 'STATE_CONFLICT');
      return change.after;
    },
  );

  app.put(
    '/api/v1/polymarket/favorites/:proxyWallet/tip-category',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'setPolymarketFavoriteTipCategory',
        summary: 'Configurar somente os avisos do favorito no Telegram',
        params: walletParams,
        body: polymarketTipCategorySettingSchema,
        response: { 200: polymarketTipCategorySettingSchema, ...errors },
      },
    },
    async (request, reply) => {
      const context = contexts.get(request)!;
      const { proxyWallet } = walletParams.parse(request.params);
      const setting = polymarketTipCategorySettingSchema.parse(request.body);
      if (
        !(await service!.setFavoriteTipCategory(
          context,
          context.userId,
          proxyWallet,
          setting.category,
          setting.paused,
        ))
      ) {
        return sendApiError(request, reply, 404, 'FAVORITE_NOT_FOUND');
      }
      return setting;
    },
  );

  app.put(
    '/api/v1/polymarket/favorites/feed/alerts',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'savePolymarketTradeAlerts',
        summary: 'Configurar avisos de compras dos favoritos no Telegram',
        body: polymarketTradeAlertSchema,
        response: { 200: polymarketTradeAlertSchema, ...errors },
      },
    },
    (request, reply) => {
      if (!trades) return sendApiError(request, reply, 503, 'AUTH_UNAVAILABLE');
      const context = contexts.get(request)!;
      return trades.setAlertMode(
        context.organizationId,
        context.userId,
        polymarketTradeAlertSchema.parse(request.body).mode,
      );
    },
  );

  /**
   * A lista de favoritos com o uso do teto e o estado do alerta.
   *
   * O `alertEnabled` viaja JUNTO com a lista, e não numa chamada separada: a
   * pergunta que a tela precisa responder é "estou seguindo alguém e estou
   * recebendo aviso?", e responder com duas chamadas traria um estado
   * intermediário em que a resposta seria falsa. O valor vem da configuração
   * gravada, então favoritar sem ativar responde `false` de forma honesta.
   */
  app.get(
    '/api/v1/polymarket/favorites',
    {
      onRequest: authorizePaper,
      schema: {
        ...common,
        operationId: 'listPolymarketFavorites',
        summary: 'Listar os traders favoritos e o estado da configuração de alerta',
        description:
          'O limite de dez favoritos é do produto e o excedente é recusado, nunca paginado. ' +
          'Favoritar não ativa alerta: a ativação é gravada em /polymarket/alerts/config.',
        response: {
          200: polymarketFavoritesResponseSchema,
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const context = contexts.get(request)!;
      return execute(request, reply, async () => {
        const [favorites, config] = await Promise.all([
          service!.listFavorites(context, context.userId),
          service!.alertConfig(context, context.userId),
        ]);
        return {
          ...favorites,
          // Legacy executors must see a restricted profile as paused until upgraded.
          favorites: executorRequests.has(request)
            ? favorites.favorites.map((row) =>
                row.copySports && request.headers['x-stakeframe-copy-sports'] !== '1'
                  ? { ...row, tipsPaused: true }
                  : row,
              )
            : favorites.favorites.map(favoriteForBrowser),
          alertEnabled: config.enabled,
          alertThreshold: config.threshold,
          alertDailyLimit: config.dailyLimit,
          alertWindowMinutes: config.windowMinutes,
        };
      });
    },
  );

  /**
   * Favoritar um trader. A resposta é a lista inteira, e não só o registro novo:
   * o que importa para o cliente depois de favoritar é saber QUANTOS favoritos
   * ele tem agora, e devolver só o registro obrigaria a tela a contar de novo.
   */
  app.post(
    '/api/v1/polymarket/favorites',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'createPolymarketFavorite',
        summary: 'Salvar um favorito com a cópia e os avisos inicialmente pausados',
        body: polymarketFavoriteInputSchema,
        response: {
          200: polymarketFavoriteCreatedSchema,
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const context = contexts.get(request)!;
      const input = polymarketFavoriteInputSchema.parse(request.body);
      return execute(request, reply, async () => {
        // O nome vem do LEITOR INJETADO (o que a F2-14 gravou), nunca do
        // corpo: um cliente poderia favoritar com o nome que quisesse e o
        // registro passaria a exibir algo que a origem nunca publicou.
        const known = await traderName(input.proxyWallet.toLowerCase());
        const added = await service!.addFavorite(context, context.userId, {
          proxyWallet: input.proxyWallet,
          userName: known,
        });
        const [favorites, config] = await Promise.all([
          service!.listFavorites(context, context.userId),
          service!.alertConfig(context, context.userId),
        ]);
        return {
          ...favorites,
          favorites: favorites.favorites.map(favoriteForBrowser),
          created: added.created,
          alertEnabled: config.enabled,
          alertThreshold: config.threshold,
          alertDailyLimit: config.dailyLimit,
          alertWindowMinutes: config.windowMinutes,
        };
      });
    },
  );

  app.delete(
    '/api/v1/polymarket/favorites/:proxyWallet',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'deletePolymarketFavorite',
        summary: 'Remover um trader dos favoritos',
        params: walletParams,
        response: { 200: polymarketFavoriteRemovedSchema, ...errors },
      },
    },
    (request, reply) => {
      const context = contexts.get(request)!;
      const { proxyWallet } = walletParams.parse(request.params);
      return execute(request, reply, async () => {
        await service!.removeFavorite(context, context.userId, proxyWallet);
        return { removed: true as const };
      });
    },
  );

  app.get(
    '/api/v1/polymarket/alerts/config',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPolymarketAlertConfig',
        summary: 'Consultar ativação, limiar, cota diária e janela do alerta de atividade',
        description:
          'Ausente no banco, a resposta é o padrão do produto: desligado, limiar de mil ' +
          'dólares por janela de cinco minutos. As quiet hours e o fuso vêm da preferência ' +
          'de notificação do usuário, nesta mesma conta.',
        response: { 200: polymarketAlertConfigSchema, ...errors },
      },
    },
    (request, reply) => {
      const context = contexts.get(request)!;
      return execute(request, reply, () => service!.alertConfig(context, context.userId));
    },
  );

  /**
   * Grava a configuração. A ativação é um campo OBRIGATÓRIO do corpo: pedir a
   * config inteira sem decidir se liga ou desliga obrigaria o servidor a
   * escolher, e a escolha errada liga o alerta de um usuário que só queria
   * mudar o limiar.
   */
  app.put(
    '/api/v1/polymarket/alerts/config',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'updatePolymarketAlertConfig',
        summary: 'Gravar ativação, limiar ajustável e cota diária do alerta de atividade',
        body: polymarketAlertConfigInputSchema,
        response: { 200: polymarketAlertConfigSchema, ...errors },
      },
    },
    (request, reply) => {
      const context = contexts.get(request)!;
      const patch = polymarketAlertConfigInputSchema.parse(request.body);
      return execute(request, reply, () =>
        service!.saveAlertConfig(context, context.userId, patch),
      );
    },
  );

  app.get(
    '/api/v1/polymarket/alerts/limits',
    {
      onRequest: authorize,
      schema: {
        ...common,
        operationId: 'getPolymarketAlertLimits',
        summary: 'Consultar os limites do produto: favoritos por usuário, janela e limiar padrão',
        description:
          'Existe para que a tela não escreva números próprios: o teto de dez favoritos, ' +
          'a janela de cinco minutos e o limiar padrão vêm do contrato.',
        response: { 200: polymarketAlertLimitsSchema, ...errors },
      },
    },
    (_request, reply) =>
      reply.send({
        favoritesLimit: null,
        windowMinutes: ALERT_WINDOW_MINUTES,
        defaultThreshold: ALERT_DEFAULT_THRESHOLD,
      }),
  );
}

/** Oracle markets can omit UMA. Never settle from an indicative price or conflicting signals. */
export function hasFinalResolution(market: {
  closed?: boolean | null | undefined;
  resolutionStatus?: string | null | undefined;
  umaResolutionStatus?: string | null | undefined;
}) {
  const statuses = [market.resolutionStatus, market.umaResolutionStatus].filter(
    (s): s is string => s != null && s.trim() !== '',
  );
  return (
    market.closed === true &&
    statuses.length > 0 &&
    statuses.every((s) => s.trim().toLowerCase() === 'resolved')
  );
}
