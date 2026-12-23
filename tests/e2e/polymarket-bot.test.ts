import { expectTableFits } from './table-layout.js';
import { expect, test } from '@playwright/test';
import { bet, enabledProduct, fixture } from './product-fixtures.js';

test('shows separate cash per trial wallet and blocks activation of real orders', async ({
  page,
}) => {
  await enabledProduct(page);
  const now = Date.now();
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          startedAt: now,
          settings: { paperCapital: 1000, paperUniverse: 2 },
          entries: [],
          real: { requestedAt: null, entries: [], buyingPower: 100, checkedAt: now },
        },
      },
    }),
  );
  await page.route('**/api/v1/polymarket/paper-trial?ranking=start', (route) =>
    route.fulfill({
      json: {
        seen: new Date().toISOString(),
        gaps: 0,
        queued: 1,
        total: 2,
        latest: [],
        results: [
          {
            wallet: '0x' + 'a'.repeat(40),
            name: 'tipster-demo',
            net: 0,
            cost: 0,
            fees: 0.1,
            cash: 994.9,
            open: 1,
            closed: 0,
            wins: 0,
            btc: 1,
          },
        ],
      },
    }),
  );
  await page.goto('/#pm-bot-results');
  await expect(page.getByText('Teste por tipster', { exact: true })).toBeVisible();
  await expect(page.getByText('994,90', { exact: false })).toBeVisible();
  await page.goto('/#pm-bot-activate');
  await expect(page.getByText('Desempenho desde o início')).toBeVisible();
  await expect(page.locator('.paper-activation-controls select')).toHaveValue('test');
  await expect(page.locator('.paper-activation-controls select')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Desativar bot', exact: true })).toBeEnabled();
});
test('keeps real entries, residuals and fee-inclusive costs consistent across the dashboard, activity, bets and results', async ({
  page,
}) => {
  await enabledProduct(page);
  const at = Date.now() - 10000;
  const base = {
    wallet: '0x' + '1'.repeat(40),
    token: '42',
    at,
    market: 'Aurora × Central',
    side: 'Aurora',
    trader: 'Alpha',
    stake: 4.9,
    entryFees: 0.1,
    shares: 10,
    odd: 2,
    confirmedAt: at,
  };
  const entries = [
    { ...base, id: 'a', orderId: 'o1' },
    {
      ...base,
      id: 'b',
      orderId: 'o2',
      market: 'Final',
      exit: { filled: 9.995, proceeds: 9, fingerprint: 'partial' },
      sales: [{ shares: 9.995, received: 9, at, target: true, orderId: 'partial', fee: 0.02 }],
    },
    { ...base, id: 'c', orderId: 'o3', market: 'Encerrada', received: 4, pnl: -1, settledAt: at },
  ];
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          settings: {},
          startedAt: null,
          bankroll: { initial: 100, movements: [] },
          entries: [],
          real: {
            requestedAt: at,
            checkedAt: at,
            balances: { available: 74, portfolio: 101, positionsValue: 7, checkedAt: at },
            entries,
            rejected: [{ ...base, id: 'd', reason: 'Liquidez insuficiente' }],
          },
        },
      },
    }),
  );
  await page.route('**/api/v1/calendar?*', (route) =>
    route.fulfill({
      json: {
        items: [],
        total: 0,
        page: 1,
        pageSize: 100,
        distinctBets: 0,
        pendingSelections: 0,
      },
    }),
  );
  await page.goto('/#overview?mensal');
  await expect(page.locator('.bettrack-open-bet-row')).toHaveCount(1);
  await expect(page.locator('.overview-dashboard-metrics section').nth(1)).toContainText(
    /1 aposta aberta.*1 com saldo residual/,
  );
  await page.goto('/#pm-bot-activate');
  const activity = page.getByRole('region', { name: 'Atividade do bot' });
  await expect(activity.locator('tbody tr')).toHaveCount(3);
  await expectTableFits(activity.locator('table'));
  await activity.getByLabel('Situação').selectOption('residual');
  await expect(activity.locator('tbody tr')).toHaveCount(1);
  await expect(activity.locator('tbody tr')).toContainText('0,005 cotas em aberto');
  await page.goto('/#bets');
  const history = page.getByRole('region', { name: 'Tabela de apostas' });
  await expect(history.getByRole('row', { name: /Feita pelo bot/ })).toHaveCount(3);
  await expect(history.getByRole('row', { name: /Saldo residual/ })).toContainText('5,00 USDC');
  await page.goto('/#pm-bot-results');
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Valor apostado em aberto' }),
  ).toContainText(/5,00.*1 aberta agora.*1 com saldo residual/);
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Resultado realizado' }),
  ).toContainText(/US\$\s*3,00/);
  await expect(page.locator('.paper-metric').filter({ hasText: 'Taxas pagas' })).toContainText(
    /0,32.*Compras.*0,30.*Vendas.*0,02/,
  );
  await expect(
    page.locator('.paper-metric').filter({ hasText: /^Resultado patrimonial/ }),
  ).toContainText(/US\$\s*1,00/);
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Antes das taxas do bot' }),
  ).toContainText(/US\$\s*1,32/);
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Variação em aberto' }),
  ).toContainText(/US\$\s*2,00/);
  // None of these entries has a game date. Restricting results must not revalue the wallet.
  await page.getByRole('combobox', { name: 'Período', exact: true }).selectOption('day');
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Valor apostado em aberto' }),
  ).toContainText(/US\$\s*0,00/);
  const wallet = page.getByRole('region', { name: 'Resumo da carteira completa' });
  await expect(
    wallet.locator('.paper-metric').filter({ hasText: 'Variação em aberto' }),
  ).toContainText(/US\$\s*2,00/);
  await expect(
    wallet.locator('.paper-metric').filter({ hasText: 'Resultado patrimonial' }).first(),
  ).toContainText(/US\$\s*1,00/);
});

test('copies a full trader exit using book bids without replaying partial fills after reload', async ({
  page,
}) => {
  await enabledProduct(page);
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  const wallet = '0x' + '1'.repeat(40);
  const token = '123';
  const at = new Date('2026-12-06T15:00:00Z');
  await page.clock.install({ time: at });
  const market = 'Dota 2: Aurora × Central';
  const trade = {
    id: 'initial',
    wallet,
    timestamp: at.getTime() / 1000 + 30,
    market,
    eventSlug: 'dota2-aurora-central',
    tokenId: token,
    outcome: 'Aurora',
    side: 'BUY',
    price: 0.4,
    quantity: 500,
    tags: [],
    exposure: null,
  };
  await page.route('**/api/v1/polymarket/paper-resolutions', (route) =>
    route.fulfill({ json: [] }),
  );
  let reinforce = false;
  let sold = false;
  let closed = false;
  let moreLiquidity = false;

  await page.route('**/api/v1/polymarket/favorites', (route) =>
    route.fulfill({
      json: {
        favorites: [
          {
            id: '10000000-0000-4000-8000-000000000021',
            userId: 'fixture',
            proxyWallet: wallet,
            userName: 'alpha_odds',
            createdAt: at.toISOString(),
          },
        ],
        limit: 10,
        used: 1,
        alertEnabled: false,
        alertThreshold: '1000',
        alertDailyLimit: 10,
        alertWindowMinutes: 5,
      },
    }),
  );
  await page.route('**/api/v1/polymarket/favorites/feed', (route) =>
    route.fulfill({
      json: {
        alertMode: 'off',
        updatedAt: at.toISOString(),
        trades: [
          trade,
          ...(reinforce ? [{ ...trade, id: 'reinforcement', timestamp: trade.timestamp + 1 }] : []),
          ...(sold
            ? [{ ...trade, id: 'sell', side: 'SELL', timestamp: trade.timestamp + 90 }]
            : []),
        ],
      },
    }),
  );
  await page.route('**/api/v1/polymarket/paper-books', (route) =>
    route.fulfill({
      json: [
        {
          asset_id: token,
          min_order_size: '1',
          asks: [{ price: '0.5', size: '80' }],
          bids: !closed
            ? []
            : moreLiquidity
              ? [{ price: '0.4', size: '20' }]
              : [{ price: '0.6', size: '8' }],
        },
      ],
    }),
  );
  await page.route('**/api/v1/polymarket/traders/**', (route) => {
    const status = new URL(route.request().url()).searchParams.get('status');
    return route.fulfill({
      json: {
        name: 'alpha_odds',
        nextCursor: null,
        positions: (status === 'OPEN' ? !closed : sold)
          ? [
              {
                tokenId: token,
                title: market,
                outcome: 'Aurora',
                eventSlug: trade.eventSlug,
                activityAt: trade.timestamp + 90,
                entryPrice: 0.4,
                currentPrice: 1,
                entryCost: 10,
                pnl: 15,
              },
            ]
          : [],
      },
    });
  });

  await page.goto('/#pm-bot-settings');
  await page.getByRole('spinbutton', { name: /Aporte adicional para reforço/ }).fill('100');
  await page.getByRole('button', { name: 'Salvar regras' }).click();
  await expect(page.getByText('Regras salvas.')).toBeVisible();
  await page.goto('/#pm-bot-activate');
  await page.getByRole('button', { name: 'Ativar bot' }).click();
  let activity = page.getByRole('table', { name: 'Atividade do bot' });
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText(/2,00.*5,00/);

  reinforce = true;
  await page.clock.fastForward(9_000);
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText(/2,00.*10,00/);
  await expect(activity.getByRole('row', { name: /Aurora/ })).toHaveCount(1);

  await page.reload();
  activity = page.getByRole('table', { name: 'Atividade do bot' });
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText(/10,00.*Em aberto/);
  sold = true;
  await page.clock.fastForward(9_000);
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText('Em aberto');

  closed = true;
  await expect(async () => {
    await page.clock.fastForward(65_000);
    await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText(
      '12,00 cotas em aberto',
      { timeout: 2500 },
    );
  }).toPass({ timeout: 15_000 });
  await page.reload();
  activity = page.getByRole('table', { name: 'Atividade do bot' });
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText(
    '12,00 cotas em aberto',
  );
  await page.goto('/#pm-bot-results');
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Valor apostado em aberto' }),
  ).toContainText('6,00');
  await page.goto('/#pm-bot-activate');
  moreLiquidity = true;
  await page.clock.fastForward(9_000);
  await expect(activity.getByRole('row', { name: /Aurora/ })).toContainText('Encerrada');
  await page.goto('/#pm-bot-results');
  await expect(
    page.locator('.paper-metric').filter({ hasText: 'Valor apostado em aberto' }),
  ).toContainText('0,00');
  const settled = page.getByRole('table', { name: /Posições encerradas/ });
  await expect(settled.getByRole('row', { name: /Aurora/ })).toHaveCount(1);
  await expect(settled.getByRole('row', { name: /Aurora/ })).toContainText(
    /alpha_odds.*10,00.*9,60.*Prejuízo/,
  );
});

test('shares bot configuration across two browser contexts', async ({ page, browser, baseURL }) => {
  let revision = 0;
  let state: unknown = null;
  const secondContext = await browser.newContext({ baseURL: baseURL! });
  try {
    const secondPage = await secondContext.newPage();
    for (const tab of [page, secondPage]) {
      await enabledProduct(tab);
      await tab.route('**/api/v1/polymarket/paper-state', async (route) => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { revision, state } });
        const update = route.request().postDataJSON();
        const saved = update.revision === revision;
        if (saved) {
          state = update.state;
          revision++;
        }
        await route.fulfill({ json: { revision, state, saved } });
      });
    }
    await page.goto('/#pm-bot-settings');
    const stake = page.getByRole('spinbutton', { name: /Stake de teste/ });
    await stake.fill('12');
    await page.getByRole('button', { name: 'Salvar regras' }).click();
    await expect
      .poll(() => (state as { settings: { stake: number } } | null)?.settings.stake)
      .toBe(12);
    await secondPage.goto('/#pm-bot-settings');
    await expect(secondPage.getByRole('spinbutton', { name: /Stake de teste/ })).toHaveValue('12');
  } finally {
    await secondContext.close();
  }
});

test('settles a persisted position by market result while the bot is paused', async ({ page }) => {
  await enabledProduct(page);
  const token = '456';
  const at = Date.parse('2026-12-06T15:00:00Z');
  let revision = 1;
  let state = {
    settings: { stake: 5 },
    startedAt: null,
    entries: [
      {
        id: 'persisted',
        token,
        wallet: '0x' + '1'.repeat(40),
        market: 'Aurora × Central',
        side: 'Aurora',
        trader: 'alpha_odds',
        at,
        odd: 2,
        stake: 5,
        entryFees: 0.125,
      },
    ],
  };
  await page.route('**/api/v1/polymarket/paper-state', async (route) => {
    const saved = route.request().method() === 'PUT';
    if (saved) {
      const update = route.request().postDataJSON();
      state = update.state;
      revision++;
    }
    await route.fulfill({ json: { revision, state, saved } });
  });
  await page.route('**/api/v1/polymarket/paper-resolutions', (route) =>
    route.fulfill({
      json: [{ token, payout: 1, resolvedAt: new Date(at + 60_000).toISOString() }],
    }),
  );
  await page.goto('/#pm-bot-results');
  const row = page
    .getByRole('table', { name: /Posições encerradas/ })
    .getByRole('row', { name: /Aurora/ });
  await expect(row).toContainText(/Aurora × Central · Aurora.*5,13.*10,00.*Lucro/);
  await page.getByRole('combobox', { name: 'Tipster' }).selectOption({ label: 'alpha_odds' });
  await expect(row).toBeVisible();
});

test('shows the independent Polymarket bankroll and general currency selector', async ({
  page,
}) => {
  await enabledProduct(page);
  await page.goto('/#finance');
  const currency = page.getByRole('combobox', { name: 'Moeda de exibição' });
  await expect(currency).toHaveValue('BRL');
  await currency.selectOption('USD');
  await page.getByRole('button', { name: 'Polymarket', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Banca Polymarket' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Conectar conta Polymarket' })).toBeVisible();
  await page.getByRole('button', { name: 'Geral', exact: true }).click();
  await expect(currency).toHaveValue('USD');
});

test('shows imported cash movements in the Polymarket bankroll', async ({ page }) => {
  await enabledProduct(page);
  const at = Date.now() - 60_000;
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          bankroll: {
            initial: 423.12,
            sync: { wallet: '0x' + '1'.repeat(40), from: at, checkedAt: Date.now() },
            movements: [
              {
                id: '10000000-0000-4000-8000-000000000010',
                kind: 'deposit',
                amount: 25.125,
                at,
                transactionHash: '0x' + '2'.repeat(64),
              },
            ],
          },
        },
      },
    }),
  );

  await page.goto('/#finance');
  await page.getByRole('button', { name: 'Polymarket', exact: true }).click();
  await expect(page.getByText(/Depósitos e saques sincronizados/)).toBeVisible();
  await expect(page.getByText(/Saldo inicial.*423,12 USDC/)).toBeVisible();
  await expect(page.getByRole('row', { name: /Depósito · Polymarket/ })).toContainText(
    '25,125 USDC',
  );
  await expect(page.getByRole('button', { name: 'Registrar depósito' })).toHaveCount(0);
});

test('shows native USDC in the results wallet card', async ({ page }) => {
  await enabledProduct(page);
  const address = '0x' + '1'.repeat(40);
  await page.addInitScript((wallet) => {
    localStorage.setItem(
      'stakeframe.paper-bot.account.fixture-owner',
      JSON.stringify({ address: wallet, type: 'eoa', verified: true }),
    );
  }, address);
  await page.route('**/api/v1/polymarket/wallets/*/balance?asset=USDC', (route) =>
    route.fulfill({ json: { asset: 'USDC', balance: '12.34' } }),
  );
  await page.goto('/#pm-bot-results');
  await expect(page.getByText('12,34 USDC', { exact: true })).toBeVisible();
});

test('refreshes both real balances in Resultados and distinguishes zero from an unavailable balance', async ({
  page,
}, info) => {
  await enabledProduct(page);
  const now = Date.now();
  let balances: { checkedAt: number; available: number | null; portfolio: number | null } = {
    checkedAt: now,
    available: 343.11,
    portfolio: 421.27,
  };
  let revision = 1;
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          settings: { stake: 5 },
          startedAt: null,
          entries: [],
          real: { requestedAt: now, checkedAt: now, buyingPower: 400, balances, entries: [] },
        },
      },
    }),
  );
  await page.goto('/#pm-bot-results');
  const available = page.locator('.paper-metric').filter({
    has: page.getByText('Disponível para negociar', { exact: true }),
  });
  const portfolio = page.locator('.paper-metric').filter({
    has: page.getByText('Valor do portfólio', { exact: true }),
  });
  await expect(available).toContainText('343,11');
  await expect(portfolio).toContainText('421,27');
  await expect(portfolio).toContainText('Atualizado em');
  await page.screenshot({ path: info.outputPath('stakeframe-saldos-polymarket.png') });

  balances = { checkedAt: Date.now(), available: 0, portfolio: 77.52 };
  revision += 1;
  await expect(available.locator('strong')).toHaveText(/0,00/);
  await expect(portfolio).toContainText('77,52');

  balances = { ...balances, checkedAt: Date.now(), portfolio: null };
  revision += 1;
  await expect(portfolio.locator('strong')).toHaveText('—');
  await expect(portfolio).toContainText('Consulta indisponível');
  await expect(available.locator('strong')).toHaveText(/0,00/);

  balances = { checkedAt: Date.now() - 65_000, available: 21, portfolio: 83.51 };
  revision += 1;
  await expect(portfolio).toContainText('83,51');
  await expect(portfolio).toContainText('Atualização atrasada');
  await expect(available).toContainText('Atualização atrasada');
});

test('shows confirmed real purchases in Apostas and updates the same row after cashout', async ({
  page,
}) => {
  await enabledProduct(page, fixture(), [
    {
      ...bet,
      selections: bet.selections.map((selection) => ({ ...selection, event: 'Norte × Sul' })),
    },
  ]);
  const at = Date.now() - 60_000;
  let annotations = {};
  let result: { pnl?: number; settledAt?: number } = {};
  await page.route('**/api/v1/polymarket/paper-state', (route) => {
    const saved = route.request().method() === 'PUT';
    if (saved) annotations = route.request().postDataJSON().state.real.annotations;
    return route.fulfill({
      json: {
        revision: 1,
        saved,
        executor: { lastSeenAt: new Date().toISOString() },
        state: {
          settings: { stake: 5 },
          startedAt: null,
          entries: [],
          real: {
            requestedAt: at,
            checkedAt: Date.now(),
            annotations,
            entries: [
              {
                id: 'trade-1',
                token: '123',
                wallet: '0x' + '1'.repeat(40),
                market: 'Aurora × Central',
                side: 'Aurora',
                trader: 'alpha_odds',
                at,
                odd: 2,
                stake: 5,
                shares: 10,
                orderId: 'order-1',
                signalOdd: 2.25,
                signalAt: at - 2500,
                executedAt: at,
                ...result,
              },
            ],
          },
        },
      },
    });
  });
  await page.goto('/#pm-bot-activate');
  await expect(page.getByRole('heading', { name: 'Atividade do bot' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Aurora.*alpha_odds/ })).toContainText('Em aberto');

  await page.goto('/#bets');
  const history = page.getByRole('region', { name: 'Tabela de apostas' });
  const row = history.getByRole('row', { name: /Aurora.*Feita pelo bot/ });
  await expect(row).toHaveCount(1);
  await expect(history.getByRole('row', { name: /Norte × Sul/ })).toHaveCount(1);
  await expect(row).toContainText('Em aberto');
  await expect(row.locator('[title="Odd do tipster 2,25"]')).toHaveText('2,00');
  await expect(row).not.toContainText('2,5 s');
  result = { pnl: 1, settledAt: Date.now() };
  await expect(row).toContainText('Cashout');
  await expect(row.locator('.bets-history-column-return')).toHaveText('6,00 USDC');
  await expect(row.locator('.bets-history-column-result')).toHaveText('1,00 USDC');
  await expect(row).toHaveCount(1);

  await row.getByRole('button', { name: /Editar aposta do bot/ }).click();
  await page.getByRole('textbox', { name: 'Nome para exibição' }).fill('Aurora · Série final');
  await page.getByLabel('Data do jogo (Brasília)').fill('2026-12-10');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Preencha a data e a hora do jogo em Brasília.')).toBeVisible();
  await page.getByLabel('Hora do jogo (Brasília)').fill('22:30');
  await page.getByRole('textbox', { name: 'Esporte' }).fill('Basquete');
  await page.getByRole('textbox', { name: 'Observações' }).fill('Revisada');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  const edited = page.getByRole('row', { name: /Aurora · Série final.*Feita pelo bot/ });
  await expect(edited).toContainText('Basquete');
  await expect(edited).toContainText('10/12/2026, 22:30');
  expect(annotations).toMatchObject({ 'order-1': { startsAt: '2026-12-11T01:30:00.000Z' } });
  await expect(edited).toContainText('Cashout');
  await expect(edited.locator('.bets-history-column-return')).toHaveText('6,00 USDC');
  await expect(edited.locator('.bets-history-column-result')).toHaveText('1,00 USDC');
  await page.reload();
  await edited.getByRole('button', { name: /Ver aposta do bot/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Revisada');
  await expect(page.getByRole('dialog')).toContainText('10/12/2026, 22:30 · Ajuste manual');

  await page.goto('/#finance');
  await page.getByRole('button', { name: 'Polymarket', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bot Polymarket · Dinheiro real' })).toBeVisible();

  await page.goto('/#calendar');
  await expect(
    page.getByRole('heading', { name: 'Movimentações do bot Polymarket' }),
  ).toBeVisible();

  await page.goto('/#analytics');
  await expect(page.getByRole('heading', { name: 'Desempenho real por tipster' })).toBeVisible();
  await expect(page.getByRole('row', { name: /alpha_odds/ })).toContainText(/1,00.*-0,25.*2,5 s/);
});
