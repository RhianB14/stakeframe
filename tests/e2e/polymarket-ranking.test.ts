import { expectTableFits } from './table-layout.js';
import { expect, test, type Page } from '@playwright/test';
import { mockPolymarketRanking } from './polymarket-ranking-fixture.js';

/**
 * A tela própria de ranking foi aposentada. A rota legada `#ranking` continua
 * encaminhando para o Ranking global. O contrato de série, amostra, decimais
 * e bloqueio da F2-15 é exercitado pela resposta mockada em
 * `polymarket-global.test.ts`; este teste garante o encaminhamento legado.
 */
async function openLegacyRanking(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('bettrack.preview.preferences', JSON.stringify({ language: 'pt-BR' }));
  });
  await page.route('**/api/v1/system/status', (route) =>
    route.fulfill({
      json: {
        name: 'Stakeframe',
        stage: 'local-setup',
        database: 'available',
        authentication: 'google',
        productEnabled: true,
        release: {
          version: '0.1.0-beta.1',
          commit: 'a'.repeat(40),
          builtAt: '2026-09-14T12:00:00Z',
          environment: 'production',
        },
      },
    }),
  );
  await page.route('**/api/v1/onboarding', (route) =>
    route.fulfill({
      json: {
        displayName: 'Fixture Owner',
        timezone: 'America/Sao_Paulo',
        steps: {
          profile: { completed: true, completedAt: '2026-09-14T12:00:00.000Z' },
          bankroll: { completed: true },
          firstBet: { completed: true, resolution: 'registered' },
        },
        completedAt: '2026-09-14T12:30:00.000Z',
      },
    }),
  );
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({
      json: {
        user: { id: 'fixture-owner', name: 'Fixture Owner' },
        organization: { id: '00000000-0000-4000-8000-000000000001', role: 'owner' },
        expiresAt: '2099-09-01T00:00:00Z',
      },
    }),
  );
  await page.route('**/api/v1/workspace', (route) =>
    route.fulfill({
      json: {
        version: 1,
        initialized: true,
        unitPercent: '1.00',
        bankroll: '1000.00',
        available: '900.00',
        exposure: '0.00',
        accounts: [],
        catalog: [],
        units: [],
        freebets: [],
        warnings: [],
      },
    }),
  );
  await mockPolymarketRanking(page);
  await page.goto('/#ranking');
}

test('a rota legada #ranking abre o Ranking global, sem Composite Score', async ({ page }) => {
  await openLegacyRanking(page);

  await expect(page.getByRole('heading', { name: 'Ranking global', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ranking global · Polymarket' })).toBeVisible();
  await expect(page.getByTestId('global-grid')).toBeVisible();
  await expect(page.getByTestId('global-card')).toHaveCount(6);

  const rendered = (await page.locator('body').innerText()).toLowerCase();
  expect(rendered).not.toContain('composite score');
});

test('o perfil abre posições reais do contrato e troca para o histórico', async ({ page }) => {
  await page.route('**/api/v1/polymarket/traders/*/positions?*', (route) => {
    const history = new URL(route.request().url()).searchParams.get('status') === 'CLOSED';
    const position = {
      tokenId: '123',
      title: history ? 'Mercado encerrado' : 'Mercado aberto',
      outcome: 'Sim',
      eventSlug: '',
      activityAt: 1796200000,
      entryPrice: 0.5,
      currentPrice: history ? null : 0.6,
      entryCost: 20,
      pnl: history ? -5 : 4,
    };
    return route.fulfill({
      json: {
        name: 'Trader do teste',
        positions: history
          ? [position, { ...position, activityAt: position.activityAt - 60, entryCost: 10, pnl: 4 }]
          : [position],
        ...(!history
          ? {
              resolvedPositions: [
                { ...position, tokenId: '234', title: 'Mercado resolvido no OPEN' },
              ],
            }
          : {}),
        nextCursor: null,
      },
    });
  });
  await openLegacyRanking(page);
  await page.getByTestId('global-card').first().getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Trader do teste' })).toBeVisible();
  await expect(page.getByText('Mercado aberto')).toBeVisible();
  await expect(page.getByText('Mercado resolvido no OPEN', { exact: true })).toHaveCount(0);
  await expectTableFits(page.locator('.pm-profile-positions table'));
  const openPosition = page.getByRole('row').filter({ hasText: 'Mercado aberto' });
  await expect(openPosition.locator('td[data-label="Odd de entrada"]')).toHaveText('2,00');
  await expect(openPosition.locator('td[data-label="Odd atual"]')).toHaveText('1,67');
  await page.getByRole('tab', { name: 'Histórico' }).click();
  await expect(page.getByText('Mercado encerrado')).toHaveCount(1);
  await expect(
    page.getByRole('row').filter({ hasText: 'Mercado resolvido no OPEN' }),
  ).toContainText('aguardando liquidação');
  await expect(page.getByText('Mercado aberto')).toHaveCount(0);
  await page.getByRole('button', { name: 'Analisar em unidades' }).click();
  const exposure = page.getByRole('button', { name: 'Por exposição', exact: false });
  await exposure.click();
  await expect(exposure).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/O modelo por exposição precisa de 10 posições/)).toBeVisible();
  await page.getByRole('button', { name: 'Stake fixa', exact: false }).click();
  await expect(page.getByText('-0,25 U', { exact: true }).first()).toBeVisible();
});

test('recomendações pesquisa, filtra, compara e pede confirmação para ativar a cópia', async ({
  page,
}) => {
  await openLegacyRanking(page);
  const wallet = '0x' + 'a'.repeat(40);
  const otherWallet = '0x' + 'b'.repeat(40);
  const metrics = {
    positions: 20,
    profit: 20,
    invested: 200,
    roi: 0.1,
    units: 2,
    drawdown: 0.3,
    positiveWeeks: 3,
    activeWeeks: 4,
    bestShare: 0.2,
    lastActivity: Math.floor(Date.now() / 1000),
    curve: [
      { at: Math.floor(Date.now() / 1000) - 86400, units: 0 },
      { at: Math.floor(Date.now() / 1000), units: 2 },
    ],
  };
  const first = {
    wallet,
    name: 'Perfil Alpha',
    coverage: 'complete',
    updatedAt: new Date().toISOString(),
    coveredFrom: metrics.lastActivity - 86400,
    following: false,
    copying: false,
    metrics,
  };
  const second = { ...first, wallet: otherWallet, name: 'Perfil Beta' };
  const coverage = {
    candidates: 200,
    complete: 140,
    partial: 42,
    failed: 8,
    pending: 10,
    lastUpdate: first.updatedAt,
    queue: {
      asOf: first.updatedAt,
      due: 25,
      stale: 12,
      updatedHour: 61,
      retriesDue: 3,
      nextRetryAt: new Date(Date.now() + 900000).toISOString(),
      oldestDueAt: new Date(Date.now() - 7200000).toISOString(),
    },
  };
  const options = {
    sports: [{ value: 'cs2', label: 'Counter-Strike 2' }],
    leagues: [{ value: 'pgl', label: 'PGL' }],
    markets: [{ value: 'moneyline', label: 'Vencedor' }],
  };
  const lookups: unknown[] = [];
  const updates: unknown[] = [];
  let failed = true;
  const batches: string[] = [];
  const emptyOptions = { sports: [], markets: [], leagues: [] };
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let failOptions = true;
  await page.route('**/api/v1/polymarket/recommendations/options?*', async (route) => {
    await blocked;
    if (failOptions) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: options });
  });
  await page.route('**/api/v1/polymarket/recommendations?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('omitOptions')).toBe('1');
    if (params.get('q') === 'paginado') {
      const pageNumber = Number(params.get('page'));
      const limit = Number(params.get('limit'));
      batches.push(pageNumber + ':' + limit);
      const start = (pageNumber - 1) * limit;
      const items = Array.from({ length: Math.min(limit, 92 - start) }, (_, i) => ({
        ...first,
        name: 'Paginado ' + (start + i + 1),
        wallet: '0x' + (start + i + 1).toString(16).padStart(40, '0'),
      }));
      return route.fulfill({
        json: {
          items,
          total: 92,
          page: pageNumber,
          coverage: { ...coverage, candidates: 92, complete: 92 },
          options: emptyOptions,
        },
      });
    }
    if (params.get('category') === 'SPORTS' && failed)
      return route.fulfill({ status: 503, json: {} });
    const items =
      params.get('category') === 'SPORTS' || params.get('q')?.startsWith('0x')
        ? []
        : [first, second];
    return route.fulfill({
      json: { items, total: items.length, page: 1, coverage, options: emptyOptions },
    });
  });
  await page.route('**/api/v1/polymarket/recommendations/lookup', async (route) => {
    lookups.push(route.request().postDataJSON());
    await route.fulfill({ json: { queued: true } });
  });
  await page.route('**/api/v1/polymarket/recommendations/compare?*', (route) => {
    const url = new URL(route.request().url());
    const wallets = url.searchParams.get('wallets');
    expect([wallet, wallet + ',' + otherWallet]).toContain(wallets);
    expect(url.searchParams.get('league')).toBe('pgl');
    expect(url.searchParams.get('days')).toBe('14');
    const bot = {
      signals: 4,
      confirmed: 3,
      rejected: 1,
      reasons: [{ reason: 'Liquidez insuficiente', count: 1 }],
      oddsSamples: 3,
      meanSignalOdd: 2.1,
      meanExecutedOdd: 2,
      meanOddChange: -0.1,
      latencySamples: 3,
      meanLatencySeconds: 10,
      realizedCount: 2,
      realizedPnl: 3.15,
      knownEntryFees: 0.15,
      feeSamples: 3,
    };
    return route.fulfill({
      json: {
        items: [{ ...first, bot }, ...(wallets === wallet ? [] : [{ ...second, bot }])],
      },
    });
  });
  await page.route('**/api/v1/polymarket/favorites', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    updates.push(route.request().postDataJSON());
    first.following = true;
    await route.fulfill({
      json: {
        favorites: [],
        limit: null,
        used: 1,
        alertEnabled: false,
        alertThreshold: '1000',
        alertDailyLimit: 10,
        alertWindowMinutes: 5,
        created: true,
      },
    });
  });
  await page.route('**/api/v1/polymarket/recommendations/*/copy', async (route) => {
    updates.push(route.request().postDataJSON());
    first.copying = true;
    await route.fulfill({ json: { active: true } });
  });

  await page.goto('/#pm-recommendations');
  const section = page.getByRole('region', { name: 'Tipsters para acompanhar' });
  const summary = section.locator('summary').filter({ hasText: 'Cobertura da coleta' });
  await expect(summary).toContainText('70%');
  await expect(section.getByText('Carregando opções dos filtros…')).toBeVisible();
  await expect(section.getByLabel('Comparar Perfil Alpha')).toBeVisible();
  await expect(section.getByText(/Consulta às .* BRT/)).toBeVisible();
  unblock();
  const retryOptions = section.getByRole('button', { name: 'Recarregar filtros' });
  await expect(retryOptions).toBeVisible({ timeout: 20_000 });
  await expect(section.getByLabel('Comparar Perfil Alpha')).toBeVisible();
  failOptions = false;
  await retryOptions.click();
  await expect(retryOptions).toHaveCount(0);
  await test.info().attach('Lista de recomendações', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(section.getByRole('combobox', { name: 'Modalidade' })).toContainText(
    'Counter-Strike 2',
  );
  await summary.click();
  const catalog = section.getByRole('region', { name: 'Históricos do catálogo' });
  await expect(catalog).toContainText('Próxima tentativa agendada');
  await expect(catalog.getByText('Falhas na fila').locator('..')).toContainText('3');
  const viewport = page.viewportSize()!;
  await page.evaluate(() => {
    window.addEventListener('error', (event) => {
      if (event.message.startsWith('ResizeObserver loop'))
        document.documentElement.dataset.resizeError = event.message;
    });
  });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 860 });
    await expect(catalog).toBeVisible();
    expect(
      await catalog.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth &&
          node.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBe(true);
    await test
      .info()
      .attach('Cobertura ' + width, { body: await catalog.screenshot(), contentType: 'image/png' });
    expect(await page.locator('html').getAttribute('data-resize-error')).toBeNull();
  }
  await page.setViewportSize(viewport);
  await summary.click();
  await section.getByRole('button', { name: 'Esportes', exact: true }).click();
  await expect(section.getByRole('alert')).toContainText('Não foi possível carregar');
  failed = false;
  await section.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(section.getByText('Nenhum tipster atende aos filtros selecionados.')).toBeVisible();
  await section.getByRole('button', { name: 'E-sports', exact: true }).click();
  await section.getByRole('combobox', { name: 'Modalidade' }).selectOption('cs2');
  await section.getByRole('combobox', { name: 'Liga', exact: true }).selectOption('pgl');
  await section.getByRole('combobox', { name: 'Tipo de mercado' }).selectOption('moneyline');
  await section.getByRole('button', { name: '14 dias', exact: true }).click();
  const levels = section.getByRole('group', { name: 'Filtrar por indicação nesta página' });
  await expect(levels.getByRole('button')).toHaveCount(4);
  const firstLevel = levels.locator('button:enabled').first();
  await firstLevel.click();
  await expect(firstLevel).toHaveAttribute('aria-pressed', 'true');
  await firstLevel.click();
  await expect(firstLevel).toHaveAttribute('aria-pressed', 'false');
  await expectTableFits(section.locator('.recommendation-table'));
  await section.getByLabel('Comparar Perfil Alpha').check();
  await section.getByLabel('Comparar Perfil Beta').check();
  await section.getByRole('button', { name: 'Comparar 2/4' }).click();
  const compare = page.getByRole('dialog', { name: 'Comparar tipsters' });
  await expect(compare.getByRole('heading', { name: 'Histórico dos tipsters' })).toBeVisible();
  await expect(compare.getByLabel('Evolução do resultado em unidades')).toBeVisible();
  await expect(compare.getByText('Sinais com decisão', { exact: true })).toHaveCount(2);
  await compare.getByText('Motivos das recusas').first().click();
  await expect(compare.getByText('Liquidez insuficiente · 1').first()).toBeVisible();
  await compare.getByRole('button', { name: 'Fechar janela' }).click();

  const row = section.getByRole('row', { name: /Perfil Alpha/ });
  await row.getByRole('button', { name: 'Histórico × minha cópia' }).click();
  const mine = page.getByRole('dialog', { name: /Perfil Alpha · Histórico/ });
  await expect(mine.getByText('ROI realizado da cópia')).toBeVisible();
  await mine.getByRole('button', { name: 'Fechar janela' }).click();
  await expect(row.getByRole('link', { name: 'Simular' })).toHaveAttribute(
    'href',
    '#pm-simulation?wallet=' + wallet,
  );
  await row.getByRole('button', { name: 'Acompanhar', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Deixar de acompanhar' })).toBeVisible();
  expect(updates).toEqual([{ proxyWallet: wallet, tipsPaused: true }]);
  await expect(section.getByRole('link', { name: 'Configurar cópia real →' })).toHaveAttribute(
    'href',
    '#pm-bot-copy?wallet=' + wallet,
  );
  await row.getByRole('button', { name: 'Ativar cópia' }).click();
  expect(updates).toHaveLength(1);
  await expect(
    page.getByRole('dialog').getByRole('link', { name: 'Conferir esportes antes de ativar →' }),
  ).toHaveAttribute('href', '#pm-bot-copy?wallet=' + wallet);
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar ativação' }).click();
  await expect(row.getByRole('button', { name: 'Pausar cópia' })).toBeVisible();
  expect(updates.at(-1)).toEqual({ active: true });

  const newWallet = '0x' + 'c'.repeat(40);
  await section
    .getByRole('searchbox', { name: 'Nome ou carteira do tipster' })
    .fill(newWallet.toUpperCase());
  await section.getByRole('button', { name: 'Buscar', exact: true }).click();
  await section.getByRole('button', { name: 'Solicitar análise da carteira' }).click();
  await expect(section.getByRole('status')).toContainText('Análise solicitada');
  expect(lookups).toEqual([{ wallet: newWallet }]);

  await section.getByRole('searchbox', { name: 'Nome ou carteira do tipster' }).fill('paginado');
  await section.getByRole('button', { name: 'Buscar', exact: true }).click();
  const nav = section.getByRole('navigation', { name: 'Paginação de tipsters' });
  const nextPage = nav.getByRole('button', { name: 'Próxima' });
  const checkFirst = async (n: number) => {
    await expect(section.getByLabel('Comparar Paginado ' + n, { exact: true })).toBeVisible();
  };
  await checkFirst(1);
  await expect(section.getByLabel('Comparar Paginado 31', { exact: true })).toHaveCount(0);
  for (const n of [31, 61, 91]) {
    await nextPage.click();
    await checkFirst(n);
  }
  await expect(nextPage).toBeDisabled();
  expect(batches).toEqual(['1:90', '2:90']);
  await nav.getByLabel('Por página').selectOption('50');
  await checkFirst(1);
  await nextPage.click();
  await checkFirst(51);
  await expect(nextPage).toBeDisabled();
  expect(batches).toEqual(['1:90', '2:90', '1:100']);
});
