import { expect, test } from '@playwright/test';
import { bet, enabledProduct } from './product-fixtures.js';
test('connects a partial sale, its receipt and independent blocked signals across bot pages', async ({
  page,
}) => {
  await enabledProduct(page);
  const at = Date.now() - 60000;
  const trade = {
    id: 'signal-a',
    token: '123',
    wallet: '0x' + '1'.repeat(40),
    market: 'Aurora × Central',
    side: 'Aurora',
    trader: 'Tipster A',
    at,
    stake: 5,
    odd: 2,
  };
  const row = {
    ...trade,
    orderId: 'order-demo',
    shares: 10,
    executedAt: at + 1000,
    signalAt: at,
    exit: { filled: 5, proceeds: 4.995, fingerprint: 'sale-a' },
    targetSale: { orderId: 'sale-a', at: at + 2000, shares: 5, received: 4.995 },
  };
  const blocked = {
    ...trade,
    id: 'without-balance',
    reason: 'Saldo autorizado abaixo da stake.',
    executionAttempts: 0,
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          settings: { stake: 5 },
          entries: [],
          startedAt: null,
          real: {
            requestedAt: at - 1000,
            checkedAt: Date.now(),
            buyingPower: 100,
            entries: [row],
            blockedSignals: [blocked, { ...blocked, id: trade.id }],
            rejected: [],
            liquidityQueue: [
              {
                account: trade.wallet,
                queuedAt: at,
                expiresAt: at + 15 * 60_000,
                trade: {
                  id: 'liquidity-wait',
                  wallet: trade.wallet,
                  timestamp: Math.floor(at / 1000),
                  market: 'Aurora × Norte',
                  eventSlug: 'aurora-norte',
                  tokenId: '124',
                  outcome: 'Aurora',
                  side: 'BUY',
                  price: 0.5,
                  quantity: 10,
                  tags: [],
                  exposure: null,
                },
              },
            ],
          },
        },
      },
    }),
  );
  const receipt = {
    key: 'a'.repeat(64),
    kind: 'sale',
    orderId: row.orderId,
    state: 'sent',
    attempts: 1,
    createdAt: new Date(at + 3000).toISOString(),
    updatedAt: new Date(at + 4000).toISOString(),
    nextAttemptAt: null,
    messageId: 44,
    issue: null,
    destination: '•••456',
    canRetry: false,
  };
  await page.route('**/api/v1/polymarket/telegram-receipts?*', (r) =>
    r.fulfill({ json: { items: [receipt], more: false } }),
  );
  await page.goto('/#pm-telegram');
  await expect(page.getByRole('heading', { name: 'Recibos do Telegram' })).toBeVisible();
  await page.getByLabel('Modo dos recibos').selectOption('test');
  await expect(page.getByText('Nenhum recibo nesta página.')).toBeVisible();
  await page.getByLabel('Modo dos recibos').selectOption('real');
  const detailRequest = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get('key') === receipt.key,
  );
  await page.getByRole('link', { name: 'Ver recibo', exact: true }).click();
  await detailRequest;
  await expect(
    page.getByRole('heading', { name: 'Recibo do Telegram', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Modo real · Recibo aaaaaaaa')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar destino' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Ver aposta', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'Linha do tempo' })).toBeVisible();
  await expect(dlg.getByText('Venda automática a 99,9¢', { exact: true })).toBeVisible();
  await expect(dlg.getByText(/Telegram · Venda a 99,9¢ · Aceito/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('dialog').getByText(/Restam 5 cotas/)).toBeVisible();
  await page.goto('/#pm-bot-activate');
  await page.getByText('Análise de entradas recusadas e bloqueadas', { exact: true }).click();
  await expect(
    page.getByText(/Sinais únicos 1 · Recusados 0 · Bloqueados antes da execução 1/),
  ).toBeVisible();
  await page.getByText('Saldo e autorização · 1', { exact: true }).click();
  await expect(page.getByText(blocked.reason, { exact: true })).toBeVisible();
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Aguardando liquidez' }),
  ).toContainText('1');
  await page.getByRole('button', { name: 'Log de decisões' }).click();
  await expect(page.getByText('Entrada aguardando liquidez', { exact: true })).toBeVisible();
  await page.goto('/#central/bot');
  await expect(
    page.getByRole('heading', { name: /Modo real · Aguardando leitura dos sinais/ }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Bloqueios', exact: true }).click();
  const timeline = page.getByRole('list', { name: 'Linha do tempo de decisões' });
  await expect(timeline.getByRole('listitem')).toHaveCount(1);
  await expect(timeline).toContainText(blocked.reason);
  await page.getByLabel('Tipo de evento').selectOption('entry');
  await page.getByLabel('Buscar no log').fill(row.orderId);
  await expect(timeline.getByRole('listitem')).toHaveCount(1);
  await expect(timeline).toContainText('Entrada confirmada');
  await page.getByLabel('Data da decisão').fill('2020-01-01');
  await expect(page.getByText('Nenhum evento corresponde ao filtro.')).toBeVisible();
  await page.getByLabel('Data da decisão').fill('');
  await timeline.getByRole('link', { name: 'Ver entrada' }).click();
  await expect(page.getByRole('dialog').getByText(/Restam 5 cotas/)).toBeVisible();
});

test('shows Telegram tickets and website uploads with actionable review totals', async ({
  page,
}) => {
  await enabledProduct(page);
  const now = new Date().toISOString();
  const ticket = {
    id: '00000000-0000-4000-8000-000000000001',
    source: 'telegram',
    createdAt: now,
    updatedAt: now,
    caption: 'Revisar Aurora',
    state: 'review',
    version: 1,
    attempts: 1,
    errorCode: null,
    betId: null,
    imageAvailable: true,
  };
  const failed = {
    ...ticket,
    id: '00000000-0000-4000-8000-000000000002',
    source: 'web',
    caption: 'Erro de leitura',
    state: 'failed',
    errorCode: 'AI_EXTRACTION_INVALID',
  };
  await page.route('**/api/v1/telegram/link', (route) =>
    route.fulfill({
      json: {
        linked: true,
        linkedAt: now,
        deepLink: null,
        expiresAt: null,
        expiresInSeconds: null,
      },
    }),
  );
  await page.route('**/api/v1/imports?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const size = Number(params.get('pageSize'));
    const state = params.get('state');
    const items = [ticket, failed].filter((item) => !state || item.state === state);
    return route.fulfill({
      json: { items: items.slice(0, size), page: 1, pageSize: size, total: items.length },
    });
  });
  await page.goto('/#telegram-bilhetes');
  const filters = page.getByRole('group', { name: 'Filtrar bilhetes' });
  await expect(filters.getByRole('button', { name: /Todos\s*2/ })).toBeVisible();
  await filters.getByRole('button', { name: /Com falha\s*1/ }).click();
  await expect(
    page.getByText('A resposta da IA não trouxe dados válidos para revisão.'),
  ).toBeVisible();
  await expect(page.getByText('Revisar Aurora')).toHaveCount(0);
  await filters.getByRole('button', { name: /Para revisar\s*1/ }).click();
  await expect(page.getByRole('button', { name: /Revisar Aurora.*Telegram/ })).toBeVisible();
  await expect(page.getByText('Erro de leitura')).toHaveCount(0);
});

test('uses the game day in the calendar, keeps unscheduled bot bets pending and shows the start on the web', async ({
  page,
}) => {
  await enabledProduct(page);
  const at = Date.parse('2026-12-07T10:00:00Z');
  const entry = {
    id: 'signal1',
    token: '1',
    wallet: '0x' + '1'.repeat(40),
    market: 'Aurora × Central',
    side: 'Central',
    trader: 'A',
    at,
    stake: 5,
    odd: 2,
    orderId: 'scheduled',
    shares: 10,
  };
  await page.route('**/api/v1/calendar?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const date = '2026-12-08';
    const include =
      params.get('view') === 'scheduled' &&
      params.get('betState') !== 'settled' &&
      params.get('from')! <= date &&
      params.get('to')! >= date;
    const items = include
      ? [
          {
            betId: bet.id,
            betReference: 'manual',
            bookmaker: 'Bet365',
            betState: 'open',
            selection: {
              ...bet.selections[0],
              id: '00000000-0000-4000-8000-000000000009',
              dateStatus: 'confirmed',
              event: 'Jogo manual',
              eventDate: date,
              eventAt: date + 'T21:00:00Z',
            },
            scheduleStatus: 'scheduled',
            dateSource: 'manual',
            dateEvidence: null,
          },
        ]
      : [];
    return route.fulfill({
      json: {
        items,
        total: items.length,
        distinctBets: items.length,
        pendingSelections: 0,
        page: 1,
        pageSize: 25,
        dailyResults: [],
      },
    });
  });
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          entries: [],
          startedAt: null,
          real: {
            requestedAt: at,
            entries: [
              { ...entry, timing: { startsAt: '2026-12-09T01:30:00Z', phase: 'pregame' } },
              { ...entry, id: 'signal2', orderId: 'without-time', market: 'Jogo sem horário' },
              {
                ...entry,
                id: 'date-only',
                orderId: 'date-only',
                market: 'Jogo com data',
                eventDate: '2026-12-10',
              },
              {
                ...entry,
                id: 'signal3',
                orderId: 'settled',
                market: 'Jogo encerrado',
                pnl: 2,
                settledAt: at + 2000,
                timing: { startsAt: '2026-12-09T01:30:00Z', phase: 'pregame' },
              },
            ],
          },
        },
      },
    }),
  );
  await page.goto('/#calendar');
  await page.getByLabel('Mês do calendário').fill('2026-12');
  const picker = page.getByRole('region', { name: 'Escolher período' });
  const agenda = page.getByRole('region', { name: 'Agenda de eventos' });
  await picker.getByRole('button', { name: 'Hoje', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Mês', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'Mês', exact: true }).click();
  await page.getByLabel('Mês do calendário').fill('2026-12');
  await picker.getByRole('button', { name: /10 de dezembro.*1 da Polymarket/ }).click();
  await expect(
    agenda.getByRole('button', { name: /Hora a definir.*Jogo com data.*Feita pelo bot/ }),
  ).toBeVisible();
  await picker.getByRole('button', { name: /8 de dezembro.*2 da Polymarket/ }).click();
  await expect(
    agenda.getByRole('button', { name: /22:30.*Aurora × Central.*Feita pelo bot/ }),
  ).toBeVisible();
  await expect(agenda.getByRole('button', { name: /Jogo manual/ })).not.toContainText('pelo bot');
  await expect(agenda.getByText('3 jogos · 3 apostas')).toBeVisible();
  await agenda.getByRole('button', { name: 'Abertas 2' }).click();
  await expect(agenda.getByText('2 jogos · 2 apostas')).toBeVisible();
  await expect(agenda.getByText('Jogo encerrado')).toHaveCount(0);
  await agenda.getByRole('button', { name: 'Liquidadas 1' }).click();
  await agenda.getByRole('button', { name: /Jogo encerrado/ }).click();
  await expect(agenda.locator('.sf-day-total')).toHaveText('Resultado líquido do dia +0,40 U');
  await expect(agenda.locator('.sf-details').getByText('+0,40 U', { exact: true })).toBeVisible();
  await agenda.getByRole('button', { name: 'Abertas 2' }).click();
  await picker.getByRole('button', { name: 'Pendências (1)' }).click();
  await agenda.getByRole('button', { name: /Jogo sem horário/ }).click();
  await agenda.getByRole('link', { name: /Ver aposta do bot/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Jogo sem horário');
  await page.goto('/#bets');
  const history = page.getByRole('region', { name: 'Tabela de apostas' });
  await expect(history.getByRole('columnheader', { name: 'Data e hora do evento' })).toBeVisible();
  await expect(history.getByRole('row', { name: /Aurora × Central/ })).toContainText(
    '08/12/2026, 22:30',
  );
});
