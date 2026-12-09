import { expect, test } from '@playwright/test';
import { enabledProduct } from './product-fixtures.js';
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
});
