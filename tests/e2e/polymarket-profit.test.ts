import { expect, test } from '@playwright/test';
import { enabledProduct } from './product-fixtures.js';

test('Painel e Resultados compartilham o Profit/Loss, sem alterar resultado patrimonial ou simulação', async ({
  page,
}) => {
  await enabledProduct(page);
  const wallet = '0x' + '1'.repeat(40);
  const at = Date.now();
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          bankroll: { initial: 100, sync: { wallet, from: at }, movements: [] },
          real: {
            requestedAt: at,
            checkedAt: at,
            entries: [],
            balances: { checkedAt: at, available: 40, portfolio: 101, positionsValue: 61 },
          },
        },
      },
    }),
  );
  await page.route('**/api/v1/polymarket/portfolio-pnl?*', (route) => {
    const period = new URL(route.request().url()).searchParams.get('period');
    if (period === '1w')
      return route.fulfill({
        json: {
          wallet,
          period,
          asOf: at,
          tradePnl: null,
          economicPnl: 0,
          feesPaid: null,
        },
      });
    return route.fulfill({
      json: {
        wallet,
        period,
        asOf: at,
        tradePnl: period === '1d' ? 12.458 : -6.123456,
        economicPnl: period === '1d' ? -1.042 : -10.873456,
        feesPaid: period === '1d' ? -13.5 : -4.75,
      },
    });
  });
  const card = page.getByRole('region', { name: 'Profit/Loss da carteira Polymarket' });
  await page.goto('/#overview?mensal');
  await expect(card.getByRole('button', { name: '1M', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(card).toContainText(/-US\$\s*6,12/);
  await expect(card).toContainText(/-US\$\s*4,75/);
  await expect(card).toContainText(/-US\$\s*10,87/);
  await card.getByRole('button', { name: '1D', exact: true }).click();
  await expect(card).toContainText(/\+US\$\s*12,46/);
  await page.goto('/#pm-bot-results');
  await expect(card.getByRole('button', { name: '1D', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(card).toContainText(/\+US\$\s*12,46/);
  await expect(
    page.locator('.paper-metric').filter({ hasText: /^Resultado patrimonial/ }),
  ).toContainText(/US\$\s*1,00/);
  await card.getByRole('button', { name: '1W', exact: true }).click();
  await expect(card.locator('strong').first()).toHaveText('—');
  await expect(card.locator('strong').last()).toHaveText(/US\$\s*0,00/);
  await page.getByRole('combobox', { name: 'Modo', exact: true }).selectOption('test');
  await expect(card).toHaveCount(0);
});
