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
    return route.fulfill({
      json: {
        name: 'Trader do teste',
        positions: [
          {
            tokenId: '123',
            title: history ? 'Mercado encerrado' : 'Mercado aberto',
            outcome: 'Sim',
            eventSlug: '',
            activityAt: 1796200000,
            entryPrice: 0.5,
            currentPrice: history ? null : 0.6,
            entryCost: 20,
            pnl: history ? -5 : 4,
          },
        ],
        nextCursor: null,
      },
    });
  });
  await openLegacyRanking(page);
  await page.getByTestId('global-card').first().getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Trader do teste' })).toBeVisible();
  await expect(page.getByText('Mercado aberto')).toBeVisible();
  const openPosition = page.getByRole('row').filter({ hasText: 'Mercado aberto' });
  await expect(openPosition.getByRole('cell', { name: '2,00', exact: true })).toBeVisible();
  await expect(openPosition.getByRole('cell', { name: '1,67', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Histórico' }).click();
  await expect(page.getByText('Mercado encerrado')).toBeVisible();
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
  await page.route('**/api/v1/polymarket/traders/*/positions?*', (route) =>
    route.fulfill({ json: { name: '', positions: [], nextCursor: null } }),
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
  const volume = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith('/recent-volume') && url.searchParams.get('days') === '14';
  });
  await section.getByRole('button', { name: '14 dias', exact: true }).click();
  await volume;
  await expect(section.getByRole('button', { name: 'E-sports', pressed: true })).toBeVisible();
  await expect(section.getByRole('button', { name: '14 dias', pressed: true })).toBeVisible();
});
