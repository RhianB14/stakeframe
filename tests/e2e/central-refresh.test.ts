import { expect, test, type Page } from '@playwright/test';
import { bet, enabledProduct, fixture } from './product-fixtures.js';
import type { CentralFilterSet } from '../../packages/shared/src/index.js';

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

test('o painel diferencia a banca inicial de saldo pendente, zero e patrimônio atual', async ({
  page,
}) => {
  await setup(page, 'USD');
  let initial: number | undefined;
  let revision = 0;
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: ++revision,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          bankroll: { initial, movements: [] },
          real: {
            requestedAt: null,
            entries: [],
            balances: { checkedAt: Date.now(), portfolio: 350, available: 310, positionsValue: 40 },
          },
        },
      },
    }),
  );
  await page.goto('/#central/painel');
  const wealth = page.locator('.sf-wealth');
  const amount = wealth.locator('dl > div').filter({ hasText: 'Banca inicial' }).locator('dd');
  await expect(amount).toHaveText('Pendente');
  initial = 0;
  await page.clock.fastForward(6000);
  await expect(amount).toHaveText('US$ 0,00');
  initial = 126.47;
  await page.clock.fastForward(6000);
  await expect(amount).toHaveText('US$ 126,47');
  await expect(wealth.locator('.sf-money')).toHaveText('US$ 350,00');
  await expect(page.getByText(/Banca inicial/)).toHaveCount(1);
});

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

test('o painel compara o realizado sem projetar patrimônio e abre os bilhetes do tipster', async ({
  page,
}) => {
  await setup(page, 'USD');
  await page.clock.setFixedTime(new Date('2026-12-11T20:00:00Z'));
  const settledAt = Date.parse('2026-12-11T18:00:00Z');
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: '2026-12-11T19:59:35Z' },
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          real: {
            requestedAt: null,
            entries: [
              { ...record(1), eventDate: '2026-12-11', settledAt, pnl: 1 },
              { ...record(2), eventDate: '2026-12-10', settledAt, pnl: 2 },
              { ...record(3), eventDate: '2026-12-04', settledAt, pnl: 4 },
            ],
          },
        },
      },
    }),
  );
  await page.goto('/#central/painel');
  const curve = page.locator('.sf-page-painel .sf-curve');
  await expect(curve.locator('.sf-money')).toContainText('3,00');
  await expect(curve.locator('.sf-prior')).toContainText(/4,00.*1,00/);
  await expect(page.locator('.sf-wealth')).toContainText('Sinal recente');
  await curve.getByRole('button', { name: 'Hoje' }).click();
  await expect(curve.locator('.sf-money')).toContainText('1,00');
  const leader = page.locator('.sf-leader');
  await expect(leader).toContainText('1 de 1 com resultado');
  await leader.click();
  const sheet = page.getByRole('dialog', { name: 'Exemplo' });
  await expect(sheet.getByText(/Registro 1/)).toBeVisible();
  await expect(sheet.getByText(/Registro 2/)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Fechar' }).click();
  await curve.getByRole('button', { name: 'Tudo' }).click();
  await expect(curve.locator('.sf-money')).toContainText('7,00');
  await expect(curve.locator('.sf-prior')).toHaveCount(0);
  const week = page.locator('.sf-week-summary');
  expect(await week.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('a banca em reais separa a reserva e abre os bilhetes por casa', async ({ page }) => {
  await setup(page, 'BRL');
  await page.goto('/#central/banca');
  const list = page.locator('.sf-house-list');
  await expect(list.getByRole('link')).toContainText(/Reserva.*500,00/);
  const house = list.getByRole('button', { name: /Bet365/ });
  await expect(house).toContainText(/400,00.*100,00/);
  await house.click();
  const dialog = page.getByRole('dialog', { name: 'Bet365' });
  await expect(dialog.getByText(/Aurora × Central/)).toBeVisible();
});
function filterServer() {
  let filters: CentralFilterSet[] = [];
  return async (page: Page, currency: 'BRL' | 'USD') => {
    await setup(page, currency);
    const result = () => ({ settings: null, central: { currency, filterSets: filters } });
    await page.route('**/api/v1/account/web-settings', (r) => r.fulfill({ json: result() }));
    await page.route('**/api/v1/account/central', (r) => {
      const {
        filterSets: [next],
      } = r.request().postDataJSON() as { filterSets: [CentralFilterSet] };
      const revision = filters.find((x) => x.scope === next.scope)?.revision ?? 0;
      if (next.revision !== revision)
        return r.fulfill({
          status: 409,
          json: {
            error: {
              code: 'VERSION_CONFLICT',
              message: 'Nova versão',
              requestId: '00000000-0000-4000-8000-000000000002',
            },
          },
        });
      filters = [
        ...filters.filter((x) => x.scope !== next.scope),
        { ...next, revision: revision + 1 },
      ];
      return r.fulfill({ json: result() });
    });
  };
}
test('a central mantém cinco áreas e recupera os filtros por conta e moeda', async ({
  page,
  isMobile,
  browser,
}) => {
  const server = filterServer();
  await server(page, 'USD');
  await page.goto('/#central/apostas');
  const nav = page.locator(isMobile ? '.sf-mobile-dock' : '.sf-direct');
  await expect(nav.getByRole('link')).toHaveText(['Painel', 'Apostas', 'Tipsters', 'Banca', 'Bot']);
  const history = page.locator('.sf-page-apostas');
  await expect(history.getByText(/Registro 1/).first()).toBeVisible();
  await history.getByRole('button', { name: 'Filtros', exact: true }).click();
  await history.getByLabel('Odd mínima').fill('2.5');
  await history.getByLabel('Odd máxima').fill('1.9');
  await expect(history.getByRole('alert')).toContainText('faixa de odds');
  await history.getByLabel('Odd máxima').fill('3');
  await history.getByLabel('Nome do filtro').fill('Faixa alta');
  await history.getByRole('button', { name: 'Salvar na conta' }).click();
  await expect(history.getByRole('button', { name: 'Faixa alta', exact: true })).toBeVisible();
  expect(await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const other = await browser.newPage();
  try {
    await server(other, 'USD');
    await other.goto(page.url());
    await other.getByRole('button', { name: 'Faixa alta', exact: true }).click();
    await expect(other.getByLabel('Odd mínima')).toHaveValue('2.5');
  } finally {
    await other.close();
  }
  await page.reload();
  await expect(history.getByText(/Registro 1/).first()).toBeVisible();
  await history.getByRole('button', { name: 'Faixa alta', exact: true }).click();
  await expect(history.getByLabel('Odd mínima')).toHaveValue('2.5');
  await expect(history.getByText(/Registro 1/)).toHaveCount(0);
  await history.getByRole('button', { name: 'Excluir filtro Faixa alta' }).click();
  await expect(history.getByRole('button', { name: 'Faixa alta', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Configurações', exact: true }).click();
  await page.getByRole('link', { name: 'Integrações', exact: true }).click();
  await expect(page.locator('.sf-integrations')).toContainText('Acessos do Dot');
  await page.getByRole('link', { name: 'Dados', exact: true }).click();
  await expect(page.getByRole('link', { name: /Baixar bilhetes em CSV/i })).toBeVisible();
});
test('a migração de filtros mantém a cópia local até a confirmação e sincroniza o padrão', async ({
  page,
}) => {
  await filterServer()(page, 'BRL');
  const local = 'stakeframe.filters.v1.registro.fixture-owner.BRL.geral';
  const filter = {
    name: 'Antigo',
    rules: { status: 'all', from: '', to: '', tipster: '', sport: '', house: '' },
    extra: { min: '1.5', max: '', source: '' },
    search: 'Aurora',
  };
  await page.goto('/#central/painel');
  await page.evaluate(
    ({ local, filter }) => {
      localStorage.setItem(local, JSON.stringify({ views: [filter] }));
      localStorage.setItem(local + '.other', 'untouched');
    },
    { local, filter },
  );
  await page.route('**/api/v1/account/central', (r) => r.fulfill({ status: 503, json: {} }), {
    times: 1,
  });
  await page.goto('/#central/apostas');
  const history = page.locator('.sf-page-apostas');
  const retry = history.getByRole('button', { name: 'Sincronizar filtros locais' });
  await expect(retry).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), local)).toContain('Antigo');
  await retry.click();
  await history.getByRole('button', { name: 'Antigo', exact: true }).click();
  expect(await page.evaluate((key) => localStorage.getItem(key), local)).toBeNull();
  expect(await page.evaluate((key) => localStorage.getItem(key + '.other'), local)).toBe(
    'untouched',
  );
  await history.getByRole('button', { name: /^Filtros/ }).click();
  await history.getByRole('button', { name: 'Salvar como padrão' }).click();
  await expect(history.getByText('Filtro padrão salvo nesta banca.')).toBeVisible();
  await page.reload();
  await expect(history.getByLabel('Buscar no histórico')).toHaveValue('Aurora');
  await expect(history.getByLabel('Odd mínima')).toHaveValue('1.5');
});
test('a caneta do histórico edita Origem do sinal e volta à identificação automática', async ({
  page,
}) => {
  const { entries } = await setup(page, 'USD');
  const order = entries[0]!.orderId;
  let revision = 1;
  let annotations: Record<
    string,
    { label: string; sport: string; note: string; signalSource?: string | null }
  > = {
    [order]: { label: '', sport: 'Tênis', note: 'Preservar esta nota' },
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) => {
    const saved = route.request().method() === 'PUT';
    if (saved) {
      const body = route.request().postDataJSON();
      expect(body.revision).toBe(revision);
      annotations = body.state.real.annotations;
      revision++;
    }
    return route.fulfill({
      json: {
        revision,
        saved,
        state: {
          settings: {},
          entries: [],
          startedAt: null,
          real: { requestedAt: null, entries, annotations },
        },
      },
    });
  });
  await page.goto('/#central/apostas');
  const history = page.locator('.sf-page-apostas');
  const edit = history.getByRole('link', { name: 'Editar Registro 1' });
  const dialog = page.getByRole('dialog', { name: 'Editar aposta do bot' });
  const source = dialog.getByRole('combobox', { name: 'Origem do sinal' });
  await expect(history.getByText('Tênis · Bot automatizado')).toBeVisible();
  await edit.click();
  await source.selectOption('Pomet Chasing');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(history.getByText('Tênis · Pomet Chasing')).toBeVisible();
  expect(annotations[order]).toMatchObject({
    signalSource: 'Pomet Chasing',
    sport: 'Tênis',
    note: 'Preservar esta nota',
  });
  await page.reload();
  await expect(history.getByText('Tênis · Pomet Chasing')).toBeVisible();
  await edit.click();
  await expect(source).toHaveValue('Pomet Chasing');
  await source.selectOption('');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(history.getByText('Tênis · Bot automatizado')).toBeVisible();
  expect(annotations[order]).toMatchObject({
    signalSource: null,
    sport: 'Tênis',
    note: 'Preservar esta nota',
  });
  expect(revision).toBe(3);
});

test('o detalhamento agrupa o período A e permite auditar a origem da soma', async ({ page }) => {
  const { entries } = await setup(page, 'USD');
  const time = new Date().toISOString();
  Object.assign(entries[0]!, { timing: { startsAt: time, phase: 'pregame' }, sport: 'Tênis' });
  entries.push(
    Object.assign(record(2), {
      timing: { startsAt: time, phase: 'pregame' },
      sport: 'Futebol',
      odd: 3,
    }),
  );
  await page.goto('/#central/relatorio');
  const panel = page.locator('.sf-breakdown');
  await expect(panel.locator('.sf-breakdown-list button')).toHaveCount(2);
  await panel.getByLabel('Filtrar por Esporte').selectOption('Tênis');
  await expect(panel.locator('.sf-breakdown-list button')).toHaveCount(1);
  await panel.getByLabel('Agrupar por').selectOption('name');
  await panel.locator('.sf-breakdown-list button').first().click();
  await expect(page.getByRole('dialog')).toContainText('Registro 1');
  await expect(page.getByRole('dialog')).not.toContainText('Registro 2');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
});
test('a busca global encontra bilhetes da banca em reais e abre o mesmo evento', async ({
  page,
}) => {
  await setup(page, 'BRL');
  await page.goto('/#settings');
  await page.getByLabel('Busca global').fill('aurora');
  const event = page.locator('.sf-find').getByRole('link', { name: /Evento · Aurora/ });
  await expect(event).toBeVisible();
  await event.click();
  await expect(page.getByLabel('Buscar no histórico', { exact: true })).toHaveValue(/Aurora/);
  await expect(page.locator('.sf-page-apostas')).toContainText('Aurora × Central');
});
test('a tela de acompanhamento separa o fim previsto de uma resolução confirmada', async ({
  page,
}) => {
  const { entries } = await setup(page, 'USD');
  const time = Date.now() - 360000;
  const timing = { startsAt: new Date(time).toISOString(), phase: 'pregame' };
  Object.assign(entries[0]!, { timing });
  entries.push(Object.assign(record(2), { timing, marketResolvedAt: time + 60000 }));
  await page.goto('/#central/acompanhar');
  await page.getByRole('button', { name: /Resolvidas · 1/ }).click();
  await expect(page.locator('.sf-watch')).toHaveCount(1);
  await expect(page.locator('.sf-watch')).toContainText('Registro 2');
  await page.getByRole('button', { name: /Horário passou · 1/ }).click();
  await expect(page.locator('.sf-watch')).toContainText('Registro 1');
  await page.getByPlaceholder('Evento ou tipster').fill('fixture-2');
  await expect(page.getByRole('button', { name: /Horário passou · 0/ })).toBeVisible();
});

test('diagnóstico, leituras diárias e mapa de horários usam as entradas confirmadas', async ({
  page,
}) => {
  await setup(page, 'USD');
  const now = Date.now();
  const wallet = '0x' + 'c'.repeat(40);
  const row = {
    ...record(1),
    at: now - 5000,
    signalAt: now - 5000,
    observedAt: now - 4200,
    decisionAt: now - 2500,
    confirmedAt: now - 1000,
    timing: { startsAt: new Date(now - 60000).toISOString(), phase: 'pregame' },
    pnl: 1,
    settledAt: now - 800,
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          bankroll: { movements: [], sync: { wallet, from: 0 } },
          real: {
            requestedAt: null,
            entries: [row],
            dailyEquity: {
              wallet,
              samples: [
                { day: '2026-01-01', checkedAt: now - 86400000, portfolio: 9, available: 7 },
                { day: '2026-01-02', checkedAt: now, portfolio: 12, available: 9 },
              ],
            },
            rejected: [{ ...record(2), decisionAt: now - 2000, reason: 'Teste de descarte' }],
          },
        },
      },
    }),
  );
  await page.goto('/#central/bot');
  const diag = page.locator('.sf-diagnostics');
  await expect(diag).toContainText('Teste de descarte');
  await expect(diag.locator('.sf-latency strong')).toHaveText(['0,8 s', '1,7 s', '1,5 s', '4 s']);
  await page.goto('/#central/banca');
  await page.getByText('Consultar saldos diários', { exact: false }).click();
  await expect(page.getByText(/Disponível.*9,00.*Posições.*3,00/).first()).toBeVisible();
  await page.goto('/#central/relatorio');
  const map = page.locator('.sf-hourly');
  await map.locator('summary').click();
  await expect(map.locator('button')).toHaveCount(1);
  expect(await map.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await map.locator('button').click();
  await expect(page.getByRole('dialog')).toContainText('Registro 1');
});
