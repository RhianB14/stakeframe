import { startPaperTelegram } from './polymarket-paper-telegram.js';
import { createServer } from 'node:http';
import {
  createDatabase,
  requireDatabaseUrl,
  readDatabaseConfig,
  assertRecoveryReviewed,
} from '@stakeframe/db';
import { PROBE_QUEUE, resolveReleaseInfo } from '@stakeframe/shared';
import { startWorker } from './worker.js';
import { startIntegrations } from './integrations.js';
import { startMonthlyUnits } from './monthly-unit.js';
import { startAttachments } from './attachments.js';
import { startAccountPurge } from './account-purge.js';
import { startEventSearch } from './event-providers.js';
import { startFreebetAlerts } from './freebet-alerts.js';
import { startTrial } from './polymarket-trial.js';
import { startClutch } from './clutch-trial.js';
import { startPolymarketTradeFeed } from './polymarket-trade-feed.js';
import { startPolymarketRankingIngest } from './polymarket-ingest.js';
import { startPolymarketRecommendations } from './polymarket-recommendations.js';
import { startPolymarketAlerts } from './polymarket-alerts.js';
import { startReportCadence } from './report-cadence.js';
import { readPolymarketTelegramConfig } from './polymarket-telegram.js';
import { readTelegramConfig } from './telegram.js';
import { createBudgetProbe } from './budget.js';
import { initTelemetry, readTelemetryConfig } from './telemetry.js';

async function main() {
  const telemetry = initTelemetry(
    readTelemetryConfig(process.env),
    resolveReleaseInfo(process.env),
  );
  const connectionString = requireDatabaseUrl(readDatabaseConfig(process.env));
  const database = createDatabase(connectionString);
  const collectionDb = createDatabase(connectionString, { statementTimeoutMs: 20_000 });
  if (![undefined, 'true', 'false'].includes(process.env.MONITORING_ENABLED))
    throw new Error('MONITORING_CONFIGURATION_INVALID');
  const budget =
    process.env.MONITORING_ENABLED === 'true' ? createBudgetProbe(process.env) : undefined;
  let boss;
  let integrations = { stop: async () => {}, check: () => {} };
  let monthlyUnits = { stop: async () => {}, check: () => {} };
  let attachments = { stop: async () => {}, check: () => {} };
  let accountPurge = { stop: async () => {}, check: () => {} };
  let events = { stop: async () => {}, check: () => {} };
  let freebets = { stop: async () => {}, check: () => {} };
  // STK-F2-16: o job de alerta de atividade Polymarket e a avaliação SILENCIOSA
  // do Composite Score. Nasce desligado quando o canal de notificação não
  // existe — o mesmo fail-closed do job de freebet (F2-10), e o mesmo motivo:
  // nada se perde na fila, e nada é entregue sem canal.
  let rankingIngest: ReturnType<typeof startPolymarketRankingIngest> | undefined;
  let recommendations: ReturnType<typeof startPolymarketRecommendations> | undefined;
  let tradeFeed: ReturnType<typeof startPolymarketTradeFeed> | undefined;
  let polymarketAlerts = { stop: async () => {}, check: () => {} };
  // STK-F2-08: a cadência do relatório só existe quando o Telegram existe — o
  // canal é o ÚNICO destino do relatório (o card exclui e-mail, PDF e PNG). Sem
  // Telegram configurado, o job é um no-op declarado, e o relatório continua
  // disponível na página privada da conta.
  const telegram = readTelegramConfig(process.env);
  const polymarketTelegram = readPolymarketTelegramConfig(process.env, telegram);
  let trial: ReturnType<typeof startTrial> | undefined;
  let paperTelegram: ReturnType<typeof startPaperTelegram> | undefined;
  const reports = telegram ? startReportCadence(database, telegram) : undefined;
  try {
    await assertRecoveryReviewed(database);
    if (polymarketTelegram) paperTelegram = startPaperTelegram(database, polymarketTelegram);
    boss = await startWorker(connectionString, 'pgboss', (error) => {
      telemetry.captureError(error, { stage: 'queue' });
    });
    integrations = await startIntegrations(
      database,
      boss,
      process.env,
      fetch,
      budget?.requireBudget,
    );
    monthlyUnits = await startMonthlyUnits(database);
    attachments = startAttachments(database, process.env);
    accountPurge = startAccountPurge(database);
    events = startEventSearch(database, process.env);
    freebets = startFreebetAlerts(database, process.env);
    polymarketAlerts = startPolymarketAlerts(database, process.env);
    if (process.env.STAKEFRAME_RUNTIME === 'production') {
      rankingIngest = startPolymarketRankingIngest(database);
      if (polymarketTelegram) {
        const primary = startTrial(collectionDb, polymarketTelegram);
        const clutch = startClutch(collectionDb, polymarketTelegram.recipientUserId);
        trial = {
          deferHistory: primary.deferHistory,
          async stop() {
            await Promise.all([primary.stop(), clutch.stop()]);
          },
        };
      }
      recommendations = startPolymarketRecommendations(collectionDb, trial?.deferHistory);
    }
    tradeFeed = startPolymarketTradeFeed(database, null, trial?.deferHistory);
  } catch (error) {
    await integrations.stop();
    await monthlyUnits.stop();
    await attachments.stop();
    await accountPurge.stop();
    await events.stop();
    await freebets.stop();
    await trial?.stop();
    await tradeFeed?.stop();
    await rankingIngest?.stop();
    await recommendations?.stop();
    await polymarketAlerts.stop();
    await reports?.stop();
    await paperTelegram?.stop();
    await boss?.stop({ graceful: false });
    await Promise.all([database.close(), collectionDb.close()]);
    telemetry.captureError(error, { stage: 'startup' });
    throw new Error('WORKER_START_FAILED', { cause: error });
  }
  const server = createServer((request, response) => {
    void (async () => {
      try {
        if (request.method === 'GET' && request.url === '/budget') {
          const status = budget ? await budget.read() : 'disabled';
          response
            .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            .end(JSON.stringify({ status }));
          return;
        }
        await database.check();
        integrations.check();
        monthlyUnits.check();
        attachments.check();
        events.check();
        freebets.check();
        polymarketAlerts.check();
        reports?.check();
        if (!(await boss.getQueue(PROBE_QUEUE))) throw new Error('QUEUE_MISSING');
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ready"}');
      } catch {
        response.writeHead(503).end('{"status":"unavailable"}');
      }
    })();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(9091, '0.0.0.0', resolve);
    });
  } catch (error) {
    await integrations.stop();
    await monthlyUnits.stop();
    await attachments.stop();
    await accountPurge.stop();
    await events.stop();
    await freebets.stop();
    await trial?.stop();
    await tradeFeed?.stop();
    await rankingIngest?.stop();
    await recommendations?.stop();
    await polymarketAlerts.stop();
    await reports?.stop();
    await paperTelegram?.stop();
    await boss.stop({ graceful: false });
    await Promise.all([database.close(), collectionDb.close()]);
    telemetry.captureError(error, { stage: 'startup' });
    throw new Error('WORKER_START_FAILED', { cause: error });
  }
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close();
    void integrations
      .stop()
      .then(() => monthlyUnits.stop())
      .then(() => attachments.stop())
      .then(() => accountPurge.stop())
      .then(() => events.stop())
      .then(() => freebets.stop())
      .then(() => trial?.stop())
      .then(() => tradeFeed?.stop())
      .then(() => rankingIngest?.stop())
      .then(() => recommendations?.stop())
      .then(() => polymarketAlerts.stop())
      .then(() => reports?.stop())
      .then(() => paperTelegram?.stop())
      .then(() => boss.stop({ graceful: true, timeout: 10_000 }))
      .finally(async () => {
        await Promise.all([telemetry.shutdown(), database.close(), collectionDb.close()]);
      })
      .catch(() => {
        process.exitCode = 1;
      });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  console.info('WORKER_READY');
}

void main().catch(() => {
  console.error('WORKER_START_FAILED: verify runtime configuration');
  process.exitCode = 1;
});
