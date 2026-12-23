import { expect, test, type Page } from '@playwright/test';
import { bet, enabledProduct, fixture } from './product-fixtures.js';

async function setup(page: Page, currency: 'BRL' | 'USD') {
  await page.clock.install();
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    return url.pathname.startsWith('/api/')
      ? route.fulfill({ status: 404, json: {} })
      : route.continue();
  });
  const workspace = fixture();
  await enabledProduct(page, workspace, [bet]);
  await page.route('**/api/v1/account/web-settings', (route) =>
    route.fulfill({ json: { settings: null, central: { currency } } }),
  );
  const entries = [record(1)];
  let reads = 0;
  await page.route('**/api/v1/polymarket/paper-state', (route) => {
    reads++;
    return route.fulfill({
      json: {
        revision: reads,
        state: { settings: {}, startedAt: null, entries: [], real: { requestedAt: null, entries } },
      },
    });
  });
  return { workspace, entries, reads: () => reads };
}

function record(n: number) {
  return {
    id: String(n),
    orderId: 'fixture-' + n,
    token: String(n),
    wallet: '0x' + '1'.repeat(40),
    trader: 'Exemplo',
    market: 'Registro ' + n,
    side: 'A',
    at: Date.now() + n,
    stake: 1,
    shares: 2,
    odd: 2,
  };
}

test('o painel e a lista aberta recebem registros sem recarregar a página', async ({ page }) => {
  const { entries, reads } = await setup(page, 'USD');
  await page.goto('/#central/painel');
  await expect(page.getByRole('heading', { name: 'Em aberto · 1' })).toBeVisible();
  const main = page.locator('.sf-page-painel');
  await main.getByRole('button', { name: /^Volume/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Volume' });
  await expect(sheet.getByText(/Registro 1/)).toBeVisible();
  const before = reads();
  entries.push(record(2));
  await page.clock.fastForward(6000);
  await expect(sheet.getByText(/Registro 2/)).toBeVisible({ timeout: 4000 });
  expect(reads()).toBe(before + 1);
  await expect(main.locator('h2').filter({ hasText: 'Em aberto · 2' })).toBeAttached();
  await sheet.getByRole('button', { name: /^Em aberto/ }).click();
  entries.push(record(3));
  await page.clock.fastForward(6000);
  await expect(page.getByRole('dialog').getByText(/Registro 3/)).toBeVisible({ timeout: 4000 });
});

test('uma nova versão do histórico mantém o texto de busca e os filtros', async ({ page }) => {
  const { workspace } = await setup(page, 'BRL');
  await page.goto('/#central/apostas');
  const search = page.getByRole('searchbox', { name: 'Buscar no histórico' });
  await expect(page.getByText(/Aurora × Central/).first()).toBeVisible();
  await search.fill('Aurora');
  await page.getByLabel('Situação', { exact: true }).selectOption('open');
  const next = {
    ...bet,
    id: bet.id.slice(0, -1) + '5',
    ticketNumber: 2,
    selections: bet.selections.map((s) => ({ ...s, event: 'Aurora × Novo' })),
  };
  await page.route('**/api/v1/bets?*', (route) =>
    route.fulfill({ json: { items: [next, bet], total: 2, page: 1, pageSize: 100 } }),
  );
  workspace.version++;
  await page.clock.fastForward(11000);
  await expect(page.getByText(/Aurora × Novo/).first()).toBeVisible({ timeout: 4000 });
  await expect(search).toHaveValue('Aurora');
  await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('open');
});

test('ao reconectar, o histórico atualiza sem apagar a busca em andamento', async ({ page }) => {
  const { entries } = await setup(page, 'USD');
  await page.goto('/#central/apostas');
  await expect(page.getByText(/Registro 1/).first()).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Buscar no histórico' });
  await search.fill('Registro');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  entries.push(record(2));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(/Registro 2/).first()).toBeVisible({ timeout: 3500 });
  await expect(search).toHaveValue('Registro');
});

test('uma falha temporária no espaço não descarta o texto digitado', async ({ page }) => {
  await setup(page, 'BRL');
  await page.goto('/#central/apostas');
  const search = page.getByRole('searchbox', { name: 'Buscar no histórico' });
  await expect(page.getByText(/Aurora × Central/).first()).toBeVisible();
  await search.fill('Aurora');
  await page.route('**/api/v1/workspace', (route) => route.fulfill({ status: 503, json: {} }), {
    times: 2,
  });
  await page.clock.fastForward(11000);
  const notice = page.getByText(/Exibindo os últimos dados salvos/);
  await expect(notice).toBeVisible({ timeout: 5000 });
  await expect(search).toHaveValue('Aurora');
  await page.clock.fastForward(11000);
  await expect(notice).toBeHidden();
  await expect(search).toHaveValue('Aurora');
});

test('uma consulta de histórico com erro mantém a última lista e recupera os filtros', async ({
  page,
}) => {
  const { workspace } = await setup(page, 'BRL');
  await page.goto('/#central/apostas');
  const search = page.getByRole('searchbox', { name: 'Buscar no histórico' });
  const row = page.getByText(/Aurora × Central/).first();
  await expect(row).toBeVisible();
  await search.fill('Aurora');
  await page.route('**/api/v1/bets?*', (route) => route.fulfill({ status: 503, json: {} }), {
    times: 2,
  });
  workspace.version++;
  await page.clock.fastForward(11000);
  const notice = page.getByText(/Falha ao atualizar/);
  await expect(notice).toBeVisible({ timeout: 5000 });
  await expect(row).toBeVisible();
  await expect(search).toHaveValue('Aurora');
  workspace.version++;
  await page.clock.fastForward(11000);
  await expect(notice).toBeHidden();
  await expect(search).toHaveValue('Aurora');
});

test('o histórico da banca acompanha as confirmações com o volume aberto', async ({ page }) => {
  const { entries } = await setup(page, 'USD');
  await page.goto('/#central/banca');
  const main = page.locator('.sf-page-banca');
  await main.getByRole('button', { name: 'Histórico', exact: true }).click();
  await main.getByRole('button', { name: /^Volume/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Volume' });
  await expect(sheet.getByText(/Registro 1/)).toBeVisible();
  entries.push(record(2));
  await page.clock.fastForward(16000);
  await expect(sheet.getByText(/Registro 2/)).toBeVisible({ timeout: 4000 });
});
