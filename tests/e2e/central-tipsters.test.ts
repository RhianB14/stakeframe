import { expect, test, type Page } from '@playwright/test';
import {
  ALERT_DEFAULT_DAILY_LIMIT,
  ALERT_DEFAULT_THRESHOLD,
  ALERT_WINDOW_MINUTES,
} from '../../packages/shared/src/index.js';
import { bet, enabledProduct, fixture } from './product-fixtures.js';

const names = ['Alpha', 'Beta', 'Gama', 'Delta', 'Épsilon'];
const address = (n: number) => '0x' + String(n + 1).repeat(40);
async function setup(page: Page, currency: 'USD' | 'BRL' = 'USD') {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    return url.pathname.startsWith('/api/')
      ? route.fulfill({ status: 404, json: {} })
      : route.continue();
  });
  await enabledProduct(page, fixture(), [bet]);
  await page.route('**/api/v1/account/web-settings', (route) =>
    route.fulfill({ json: { settings: null, central: { currency } } }),
  );
  const entries = [0, 1].map((n) => ({
    id: String(n),
    orderId: 'fixture-' + n,
    token: String(n + 1),
    wallet: address(n),
    trader: 'Nome anterior',
    market: 'Registro ' + n,
    side: 'A',
    at: Date.now() + n,
    stake: 1,
    shares: 2,
    odd: 2,
    sport: n ? 'Futebol' : 'Basquete',
    eventDate: '2026-12-11',
  }));
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: { settings: {}, startedAt: null, entries: [], real: { requestedAt: null, entries } },
      },
    }),
  );
  const favorites = names.map((userName, n) => ({
    id: '00000000-0000-4000-8000-00000000000' + n,
    userName,
    userId: 'fixture-owner',
    proxyWallet: address(n),
    tipsPaused: n > 0,
    ...(n === 0 ? { copySports: ['basketball'] } : {}),
    createdAt: '2026-12-11T22:20:00Z',
  }));
  await page.route('**/api/v1/polymarket/favorites', (route) =>
    route.fulfill({
      json: {
        favorites,
        limit: null,
        used: 5,
        alertEnabled: false,
        alertThreshold: ALERT_DEFAULT_THRESHOLD,
        alertDailyLimit: ALERT_DEFAULT_DAILY_LIMIT,
        alertWindowMinutes: ALERT_WINDOW_MINUTES,
      },
    }),
  );
}
test('carteira mostra favoritos sem entrada, compara quatro e abre o perfil preservando filtros', async ({
  page,
}) => {
  await setup(page);
  await page.goto('/#central/tipsters');
  const rows = page.locator('.sf-tp-row');
  await expect(rows).toHaveCount(5);
  await expect(rows.getByText('Sem entradas')).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Alpha' })).toContainText('Em cópia · Basquete');
  for (const name of names.slice(0, 4))
    await page.getByRole('checkbox', { name: 'Comparar ' + name }).check();
  await expect(page.getByRole('checkbox', { name: 'Comparar Épsilon' })).toBeDisabled();
  await page.getByRole('button', { name: 'Comparar 4/4' }).click();
  await expect(page.locator('.sf-tp-compare article')).toHaveCount(4);
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  await page.getByLabel('Esporte das entradas').selectOption('Basquete');
  await expect(rows).toHaveCount(1);
  await rows.locator('a').click();
  await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Editar cópia e esportes' })).toHaveAttribute(
    'href',
    '#pm-bot-copy?wallet=' + address(0),
  );
  await expect(page.getByText('Ordem fixture-0')).toBeVisible();
  const change = page.getByRole('region', { name: 'Comparação temporal' });
  await expect(change).toContainText('30 dias por período');
  await expect(change).toContainText('Sem base para comparar');
  await page.getByLabel('Período dos jogos').selectOption('7');
  await expect(change).toContainText('7 dias por período');
  await page.getByLabel('Período dos jogos').selectOption('all');
  await page.route('**/api/v1/polymarket/traders/*/positions?*', (route) =>
    route.fulfill({ json: { name: 'Alpha', positions: [], nextCursor: null } }),
  );
  await page.getByRole('link', { name: 'Perfil público' }).click();
  const back = page.getByRole('link', { name: '← Minha carteira' });
  await expect(back).toHaveAttribute('href', '#central/tipsters?wallet=' + address(0));
  await back.click();
  await expect(page.getByText('Ordem fixture-0')).toBeVisible();
  await page.getByRole('link', { name: '← Minha carteira' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Limpar filtros' }).click();
  await page.getByLabel('Atividade do tipster').selectOption('empty');
  await expect(rows).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 850 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('ranking interno separa as carteiras e só compara com o ROI público em 30 dias sem esporte', async ({
  page,
}) => {
  await setup(page);
  await page.goto('/#central/ranking');
  const rows = page.locator('.sf-page-ranking tbody tr');
  await expect(rows).toHaveCount(2);
  await page.getByLabel('Período dos jogos').selectOption('30');
  await expect(page.locator('.sf-page-ranking th').filter({ hasText: 'Público 30d' })).toHaveCount(
    1,
  );
  await page.getByLabel('Esporte das entradas').selectOption('Basquete');
  await expect(page.locator('.sf-page-ranking th').filter({ hasText: 'Público 30d' })).toHaveCount(
    0,
  );
  await page.getByLabel('Período dos jogos').selectOption('all');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('link', { name: 'Ver perfil' }).click();
  await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
});
test('outras casas não mostra controles da Polymarket e abre o perfil do bilhete', async ({
  page,
}) => {
  await setup(page, 'BRL');
  await page.goto('/#central/tipsters');
  const rows = page.locator('.sf-tp-row');
  await expect(rows).toHaveCount(1);
  await expect(page.getByLabel('Vínculo do tipster')).toHaveCount(0);
  await rows.locator('a').click();
  await expect(page.getByText('Bilhete #' + bet.ticketNumber)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Perfil público' })).toHaveCount(0);
});
