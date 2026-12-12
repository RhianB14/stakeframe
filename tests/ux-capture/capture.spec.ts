// Capturas desktop e móveis para a auditoria visual STK-UX-01/02.
// Roda APENAS com o config próprio (tests/ux-capture/playwright.ux.config.ts);
// o playwright.config.ts da CI aponta para ./tests/e2e e não inclui esta pasta.
// Todos os dados exibidos são sintéticos (fixtures.ts); nada de bilhetes reais.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ImportDetail } from '../../packages/shared/src/index.js';
import {
  betId,
  house,
  house2,
  house3,
  importId,
  miniAppImport,
  richBets,
  richReport,
  richWorkspace,
} from './fixtures.js';

const imageFile = fileURLToPath(new URL('../fixtures/ai/synthetic-ticket.png', import.meta.url));

// Rotas base: sistema ligado, workspace já inicializado, sessão válida.
async function boot(page: Page, bets = richBets()) {
  await page.route('**/api/v1/system/status', (route) =>
    route.fulfill({
      json: {
        name: 'Stakeframe',
        stage: 'local-setup',
        database: 'available',
        authentication: 'google',
        productEnabled: true,
        release: {
          version: '0.1.0-beta.7',
          commit: 'b'.repeat(40),
          builtAt: '2026-09-23T12:00:00Z',
          environment: 'production',
        },
      },
    }),
  );
  await page.route('**/api/v1/onboarding', (route) =>
    route.fulfill({
      json: {
        displayName: 'Usuário Sintético',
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
        user: { id: 'fixture-owner', name: 'Usuário Sintético' },
        organization: { id: '00000000-0000-4000-8000-000000000001', role: 'owner' },
        expiresAt: '2099-09-01T00:00:00Z',
      },
    }),
  );
  await page.route('**/api/v1/workspace', (route) => route.fulfill({ json: richWorkspace() }));
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: richReport() }));
  await page.route('**/api/v1/reports/options', (route) =>
    route.fulfill({
      json: { sports: ['Futebol', 'Basquete', 'Tênis'], bookmakers: [house, house2, house3] },
    }),
  );
  await page.route('**/api/v1/reports/bets?*', (route) =>
    route.fulfill({ json: { items: bets, total: bets.length, page: 1, pageSize: 25 } }),
  );
  await page.route('**/api/v1/bets?*', (route) =>
    route.fulfill({ json: { items: bets, total: bets.length, page: 1, pageSize: 25 } }),
  );
  await page.route(`**/api/v1/bets/${betId}`, (route) =>
    route.fulfill({ json: { bet: richBets()[0], settlements: [] } }),
  );
  await page.route('**/api/v1/journal?*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
  );
  await page.route('**/api/v1/imports?*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
  );
  await page.route('**/api/v1/calendar?*', (route) =>
    route.fulfill({
      json: { items: [], total: 0, page: 1, pageSize: 25, distinctBets: 0, pendingSelections: 0 },
    }),
  );
}

async function importRoutes(page: Page, detail: ImportDetail = miniAppImport()) {
  await page.route('**/api/v1/imports?*', (route) =>
    route.fulfill({ json: { items: [detail.item], total: 1, page: 1, pageSize: 25 } }),
  );
  await page.route(`**/api/v1/imports/${importId}`, (route) => route.fulfill({ json: detail }));
  await page.route(`**/api/v1/imports/${importId}/image`, (route) =>
    route.fulfill({ contentType: 'image/png', body: readFileSync(imageFile) }),
  );
}

async function telegram(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: {
        initData: 'stub-initdata',
        close: () => undefined,
        HapticFeedback: { notificationOccurred: () => undefined },
      },
    };
  });
}

test('STK-UX-01 visao geral', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#overview?mensal');
  await expect(page.getByRole('heading', { name: 'Painel', exact: true })).toBeVisible();
  await expect(page.getByText('R$ 2.480,00', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('01-overview.png'), fullPage: true });
});

test('STK-UX-01 apostas lista', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#bets');
  await expect(page.getByRole('heading', { name: 'Apostas', exact: true })).toBeVisible();
  await expect(page.getByLabel('Situação')).toBeVisible();
  await page.screenshot({ path: info.outputPath('02-bets-list.png'), fullPage: true });
});

test('STK-UX-01 apostas detalhe', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#bets');
  await page.getByRole('button', { name: /Ver aposta Aurora × Central/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: info.outputPath('03-bet-detail.png'), fullPage: true });
});

test('STK-UX-01 calendario', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#calendar');
  await expect(page.getByRole('heading', { name: 'Calendário', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('04-calendar.png'), fullPage: true });
});

test('STK-UX-01 analises', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#analytics');
  await expect(page.getByRole('heading', { name: 'Análises', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('05-analytics.png'), fullPage: true });
});

test('STK-UX-01 financeiro', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#finance');
  await expect(page.getByRole('heading', { name: 'Financeiro', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('06-finance.png'), fullPage: true });
});

test('STK-UX-01 configuracoes', async ({ page }, info) => {
  await boot(page);
  await page.goto('/#settings');
  await expect(page.getByRole('heading', { name: 'Configurações', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('07-settings.png'), fullPage: true });
});

test('STK-UX-02 miniapp edicao', async ({ page }, info) => {
  await boot(page);
  await importRoutes(page);
  await telegram(page);
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('08-miniapp-editor.png'), fullPage: true });
});

test('STK-UX-02 miniapp salvando', async ({ page }, info) => {
  await boot(page);
  const detail = miniAppImport();
  detail.item.state = 'imported';
  await importRoutes(page, detail);
  await telegram(page);
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    // Só escrita: o GET precisa cair no handler de leitura de importRoutes.
    if (route.request().method() === 'GET') return route.fallback();
    return route.fulfill({
      json: { version: 3, freebetCleared: false, automaticPolicy: 'disabled' },
    });
  });
  await page.route(`**/api/v1/imports/${importId}/status`, (route) =>
    route.fulfill({ json: { version: 4, betState: 'open' } }),
  );
  await page.route('**/api/v1/commands', (route) =>
    route.fulfill({ json: { id: betId, version: 5 } }),
  );
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  // O alertdialog de status é o único gatilho de confirmação (statusChanged).
  await page.getByLabel('Status', { exact: true }).selectOption('win');
  await page.getByRole('button', { name: 'Salvar e confirmar aposta' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Confirmar status' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('09-miniapp-saving.png'), fullPage: true });
});

test('STK-UX-02 miniapp conflito de versao', async ({ page }, info) => {
  await boot(page);
  await importRoutes(page);
  await telegram(page);
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    if (route.request().method() === 'PATCH') {
      return route.fulfill({
        status: 409,
        json: {
          error: {
            code: 'VERSION_CONFLICT',
            message: 'Os dados foram alterados em outra operação.',
            requestId: '00000000-0000-4000-8000-000000000042',
          },
        },
      });
    }
    return route.fulfill({ json: miniAppImport() });
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  await page.getByLabel('Casa de aposta', { exact: true }).selectOption(house2);
  await page.getByLabel('Status', { exact: true }).selectOption('win');
  await page.getByRole('button', { name: 'Salvar e confirmar aposta' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Confirmar status' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar e salvar' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('10-miniapp-conflict.png'), fullPage: true });
});

test('STK-UX-01 estado de erro na visao geral', async ({ page }, info) => {
  await boot(page);
  await page.route('**/api/v1/reports?*', (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Não foi possível carregar o relatório.',
          requestId: '00000000-0000-4000-8000-000000000043',
        },
      },
    }),
  );
  await page.goto('/#overview?mensal');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('11-overview-error.png'), fullPage: true });
});

test('Central web · dados separados, personalização e navegação única', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
  await boot(
    page,
    richBets().map((b) => ({ ...b, channel: 'telegram' })),
  );
  await page.route('**/api/v1/polymarket/bot-uptime', (route) =>
    route.fulfill({ json: { status: 'online', minutes: 1563 } }),
  );
  let central: Record<string, unknown> = { enabled: false };
  let settingsChanges: { at: number; rule: string; before: number; after: number }[] = [];
  await page.route('**/api/v1/account/web-settings', (route) =>
    route.fulfill({ json: { settings: null, central, changes: settingsChanges } }),
  );
  await page.route('**/api/v1/account/central', (route) => {
    central = { ...central, ...route.request().postDataJSON() };
    return route.fulfill({ json: { settings: null, central } });
  });
  const now = Date.now();
  const entry = {
    id: 'entry',
    market: 'Atlético × Central',
    side: 'Central',
    token: '12',
    wallet: '0x' + 'a'.repeat(40),
    trader: 'Aurora',
    at: now,
    odd: 2,
    stake: 5,
    shares: 10,
    entryFees: 0,
    timing: { startsAt: new Date(now).toISOString(), phase: 'pregame' },
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          bankroll: { initial: 150, movements: [] },
          real: {
            requestedAt: null,
            balances: { portfolio: 152.5, available: 147, positionsValue: 5.5, checkedAt: now },
            entries: [
              { ...entry, orderId: 'one' },
              { ...entry, orderId: 'two', pnl: 2, settledAt: now },
            ],
          },
        },
      },
    }),
  );
  await page.goto('/#overview');
  await expect(page.locator('.product-sidebar')).toHaveCount(0);
  const main = page.locator('.sf-central');
  await expect(main.getByRole('heading', { name: 'Patrimônio', exact: true })).toBeVisible();
  await expect(main.getByText(/152,50/).first()).toBeVisible();
  await page.screenshot({ scale: 'css', path: info.outputPath('painel.png') });
  await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
  await expect(page.locator('.sf-shield')).toBeVisible();
  await expect(page.locator('.sf-head')).not.toContainText('152,50');
  await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
  await expect(main.getByText(/152,50/).first()).toBeVisible();
  const noOverflow = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  await noOverflow();
  for (const [link, marker] of [
    ['Banca', 'Patrimônio total'],
    ['Bot', 'Execução real'],
    ['Acompanhar', '1 posição · 1 entrada aberta'],
    ['Análises', 'Comparar períodos'],
    ['Painel', 'Patrimônio'],
  ] as const) {
    await page.locator('.sf-head').getByRole('link', { name: link, exact: true }).click();
    await expect(main.getByRole('heading', { name: marker, exact: true })).toBeVisible();
    await page.screenshot({ scale: 'css', path: info.outputPath(link + '.png') });
    await noOverflow();
  }
  settingsChanges = [{ at: now, rule: 'stake', before: 5, after: 6 }];
  await page.locator('.sf-head').getByRole('link', { name: 'Avisos', exact: true }).click();
  await expect(main.getByText('5 → 6')).toBeVisible();
  settingsChanges = [{ at: now, rule: 'stake', before: 6, after: 7 }];
  await main.getByRole('link', { name: 'Conferir', exact: true }).click();
  await expect(main.getByText('6 → 7')).toBeVisible();
  await page.locator('.sf-head').getByRole('link', { name: 'Painel', exact: true }).click();
  await page.getByLabel('Banca exibida').selectOption('BRL');
  await expect(main.getByText('Contas em reais')).toBeVisible();
  await page.locator('.sf-head').getByRole('link', { name: 'Apostas', exact: true }).click();
  await expect(main.getByRole('heading', { name: 'Histórico' })).toBeVisible();
  await expect(main.getByText(/Telegram · Bilhetes/).first()).toBeVisible();
  await main.getByRole('button', { name: 'Filtros', exact: true }).click();
  await expect(main.locator('#sf-filters')).toBeVisible();
  await page.screenshot({ scale: 'css', path: info.outputPath('apostas.png') });
  await main.getByRole('button', { name: 'Filtros', exact: true }).click();
  await expect(main.locator('#sf-filters')).toBeHidden();
  await noOverflow();
  await main
    .getByRole('button', { name: /Arquivar / })
    .first()
    .click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await main.getByLabel('Situação').selectOption('archived');
  await expect(main.getByRole('button', { name: /Restaurar / })).toHaveCount(1);
  await main.getByRole('button', { name: /Restaurar / }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(main.getByText('Nenhuma entrada neste filtro.')).toBeVisible();
  await main.getByRole('link', { name: 'Personalizar' }).click();
  await main.getByLabel('Tabelas compactas').check();
  await main.getByRole('button', { name: 'Salvar na conta' }).click();
  await expect(page.locator('.sf-dense')).toBeVisible();
  await page.reload();
  await expect(page.locator('.sf-dense')).toBeVisible();
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await expect(
    page.getByRole('button', { name: /interface clássica|Nova interface/i }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto('/#overview?classic');
  await expect(main.getByRole('heading', { name: 'Patrimônio', exact: true })).toBeVisible();
  await expect(page.locator('.product-sidebar')).toHaveCount(0);

  for (const hash of [
    'calendar',
    'settings',
    'finance',
    'pm-bot-settings',
    'pm-bot-activate',
    'pm-bot-results',
    'pm-bot-account',
    'pm-telegram',
    'pm-global',
    'pm-favorites',
    'pm-recommendations',
    'pm-simulation',
    'telegram-bilhetes',
    'analytics',
    'bets',
    'profile',
  ]) {
    await page.goto('/#' + hash);
    await expect(page.locator('#product-main')).toHaveAttribute('data-screen', hash);
    await expect(page.locator('.sf-head').getByText('1d 2h 3min')).toBeVisible();
    if (hash === 'calendar')
      await expect(page.locator('.sf-agenda .sf-game').first()).toBeVisible();
    await expect(page.locator('.product-sidebar')).toHaveCount(0);
    await expect(page.locator('#product-main').getByText(/^Carregando.*[.…]$/)).toHaveCount(0);
    if (
      (page.viewportSize()?.width ?? 0) >= 930 &&
      ['settings', 'pm-bot-settings', 'pm-bot-account', 'profile'].includes(hash)
    ) {
      const navRect = await page.locator('.sf-section-nav').boundingBox();
      const titleRect = await page.locator('.page-heading h1').boundingBox();
      expect(
        navRect && titleRect && navRect.x + navRect.width <= titleRect.x,
        hash + ' sem sobreposição',
      ).toBe(true);
    }
    await page.screenshot({ path: info.outputPath(hash + '.png'), scale: 'css' });
    await noOverflow();
  }
  expect(errors).toEqual([]);
});
