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

test('recomendações aplica categoria e período e distingue falha de amostra vazia', async ({
  page,
}) => {
  await openLegacyRanking(page);
  await page.route('**/api/v1/polymarket/favorites', (route) =>
    route.fulfill({
      json: {
        favorites: [],
        count: 0,
        limit: 10,
        canAdd: true,
        alertEnabled: false,
        alertThreshold: '1000',
        alertDailyLimit: 10,
      },
    }),
  );
  await page.route('**/api/v1/polymarket/traders/*/recent-volume?*', (route) =>
    route.fulfill({ json: { volume: 0, complete: true } }),
  );
  const utcDay = Math.floor(Date.now() / 86_400_000);
  const esportsPosition = {
    title: 'Counter-Strike: Time A vs Time B',
    outcome: 'Time A',
    eventSlug: 'cs2-timea-timeb',
    activityAt: utcDay * 86_400,
    entryPrice: 0.5,
    currentPrice: null,
    entryCost: 10,
    pnl: 1,
  };
  await page.route('**/api/v1/polymarket/traders/*/positions?*', (route) =>
    route.fulfill({
      json: {
        name: '',
        positions: [
          ...Array.from({ length: 20 }, (_, index) => ({
            ...esportsPosition,
            tokenId: String(index),
          })),
          { ...esportsPosition, tokenId: '0' },
          {
            ...esportsPosition,
            title: 'Dota 2: Time A vs Time B',
            eventSlug: 'dota2-timea-timeb',
            tokenId: 'dota',
            pnl: 700,
          },
          {
            ...esportsPosition,
            title: 'NBA',
            eventSlug: 'nba-timea-timeb',
            tokenId: 'nba',
            pnl: 500,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route('**/api/v1/polymarket/ranking?*', (route) =>
    new URL(route.request().url()).searchParams.get('category') === 'SPORTS'
      ? route.fulfill({ status: 503, json: {} })
      : route.fallback(),
  );
  await page.goto('/#pm-recommendations');
  const section = page.getByRole('region', { name: 'Tipsters para acompanhar' });
  await section.getByRole('button', { name: 'Esportes', exact: true }).click();
  await expect(
    section.getByText('Carregamento parcial dos rankings e favoritos desta categoria.'),
  ).toBeVisible();
  await expect(section.getByText('Nenhum perfil da amostra', { exact: false })).toHaveCount(0);
  const esports = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get('category') === 'ESPORTS',
  );
  await section.getByRole('button', { name: 'E-sports', exact: true }).click();
  await esports;
  const history = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname.endsWith('/positions') &&
      url.searchParams.get('start') === String((utcDay - 13) * 86_400)
    );
  });
  await section.getByLabel('Modalidade').selectOption('cs2');
  await section.getByRole('button', { name: '14 dias', exact: true }).click();
  await history;
  const first = section
    .getByRole('list', { name: 'Tipsters recomendados' })
    .getByRole('article')
    .first();
  await expect(first.getByText(/20 posições encerradas/)).toBeVisible();
  await expect(first.getByText('Investido em 14 dias', { exact: true })).toBeVisible();
  await expect(first.getByText('+2,00 U', { exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: 'E-sports', pressed: true })).toBeVisible();
  await expect(section.getByRole('button', { name: '14 dias', pressed: true })).toBeVisible();
});
