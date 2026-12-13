import { expect, test, type Page } from '@playwright/test';
import { enabledProduct, fixture, todayBet } from './product-fixtures.js';

async function enabledAuth(page: Page, version = '0.1.0-beta.1', database = 'available') {
  await page.route('**/api/v1/system/status', (route) =>
    route.fulfill({
      json: {
        name: 'Stakeframe',
        stage: 'local-setup',
        database,
        authentication: 'google',
        productEnabled: false,
        release: {
          version,
          commit: 'a'.repeat(40),
          builtAt: '2026-09-14T12:00:00Z',
          environment: 'production',
        },
      },
    }),
  );
}
test('configured login is visible and continues to the Google origin', async ({
  page,
}, testInfo) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/auth/sign-in/google', (route) =>
    route.fulfill({ json: { url: 'https://accounts.google.com/fixture-auth' } }),
  );
  await page.route('https://accounts.google.com/fixture-auth', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Google test boundary</h1>' }),
  );
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('google-login.png'), fullPage: true });
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('https://accounts.google.com/fixture-auth');
});
test('landscape login keeps the primary action in view without scrolling', async ({ page }) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto('/');
  const login = page.getByRole('button', { name: 'Entrar com Google' });
  for (const [width, height] of [
    [568, 320],
    [640, 360],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(login).toBeInViewport({ ratio: 1, timeout: 3000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.getByText('Precisa de ajuda para entrar?').click();
  await expect(page.getByText(/cookies do site/)).toBeVisible();
  await expect(login).toBeInViewport({ ratio: 1 });
});
test('private welcome is removed when logout succeeds', async ({ page }) => {
  await enabledAuth(page);
  let signedIn = true;
  await page.route('**/api/v1/me', (route) =>
    signedIn
      ? route.fulfill({
          json: {
            user: { id: 'fixture-user', name: 'Fixture Owner' },
            organization: { id: '00000000-0000-4000-8000-000000000002', role: 'owner' },
            expiresAt: '2026-09-07T00:00:00.000Z',
          },
        })
      : route.fulfill({ status: 401, json: {} }),
  );
  await page.route('**/api/auth/sign-out', async (route) => {
    signedIn = false;
    await route.fulfill({ json: { success: true } });
  });
  await page.goto('/');
  await expect(page.getByText('Olá, Fixture Owner.')).toBeVisible();
  await page.getByRole('button', { name: 'Sair da conta' }).click();
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  await expect(page.getByText('Olá, Fixture Owner.')).toHaveCount(0);
});
test('session failure does not display a private welcome and can be retried', async ({ page }) => {
  await enabledAuth(page);
  let failing = true;
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({ status: failing ? 503 : 401, json: {} }),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('Não foi possível verificar sua sessão.');
  failing = false;
  await page.getByRole('button', { name: 'Verificar acesso novamente' }).click();
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
});
test('callback failure shows a generic message and clears provider error details from the URL', async ({
  page,
}) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto('/?auth=failed&error_description=untrusted-provider-detail');
  await expect(page.getByRole('alert')).toContainText('Use a conta Google autorizada');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('untrusted-provider-detail')).toHaveCount(0);
});
test('unexpected redirect destinations are rejected', async ({ page }) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/auth/sign-in/google', (route) =>
    route.fulfill({ json: { url: 'https://untrusted.example.test' } }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível entrar.');
  // A string é mesclada ao `baseURL` da config por `new URL()`, que é a mesma
  // resolução que o `page.goto('/')` acima usou: o destino final é a raiz da
  // origem configurada. Escrever a porta aqui fixava o teste no 8088 do
  // `compose.local.yml` e dava falso vermelho em `E2E_BASE_URL` ≠ 8088. O
  // destino não confiável (`https://untrusted.example.test`) não casaria com
  // esta string, então a recusa do redirect continua sendo o que se prova.
  await expect(page).toHaveURL('/');
});

test('public footer shows the stamped version and hides unstamped builds safely', async ({
  page,
}) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto('/');
  await expect(page.locator('footer')).toContainText('v0.1.0-beta.1');
  // A build without stamped metadata must show no version at all (the later route wins).
  await enabledAuth(page, 'unversioned');
  await page.reload();
  await expect(page.locator('footer')).toContainText('Stakeframe');
  await expect(page.locator('footer')).not.toContainText('v0.1.0-beta.1');
});
test('slow startup never flashes setup or a login before the session check', async ({ page }) => {
  await enabledAuth(page);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  await page.route('**/api/v1/me', async (route) => {
    calls++;
    await hold;
    await route.fulfill({ status: 401, json: {} });
  });
  await page.goto('/');
  try {
    await expect(page.getByRole('status')).toContainText('Verificando acesso privado');
    await expect(page.getByText('Ambiente local')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Entrar com Google' })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  await page.getByText('Precisa de ajuda para entrar?').click();
  await expect(page.getByText(/cookies do site/)).toBeVisible();
  expect(calls).toBe(1);
});

test('a transient invite failure is retryable and drafts survive network and database interruptions', async ({
  page,
  context,
}) => {
  await enabledAuth(page);
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  let attempts = 0;
  await page.route('**/api/v1/beta-invite/open', (route) => {
    attempts++;
    return route.fulfill({ status: attempts === 1 ? 503 : 200, json: { ok: attempts > 1 } });
  });
  await page.goto('/?invite=fixture-only');
  await expect(page.getByRole('alert')).toContainText('Não foi possível verificar o convite');
  await expect(page).toHaveURL('/');
  await page.getByRole('button', { name: 'Verificar convite novamente' }).click();
  const name = page.getByLabel('Nome', { exact: true });
  await name.fill('Visitante');
  const email = page.getByLabel('E-mail', { exact: true });
  await email.fill('fixture@example.org');
  await context.setOffline(true);
  await expect(name).toBeDisabled();
  await expect(page.getByText('Sem conexão', { exact: true })).toBeVisible();
  await enabledAuth(page, 'unversioned', 'unavailable');
  await context.setOffline(false);
  await expect(page.getByText('Banco indisponível')).toBeVisible();
  await expect(name).toBeDisabled();
  await enabledAuth(page);
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('Visitante');
  await expect(email).toHaveValue('fixture@example.org');
  expect(attempts).toBe(2);
});

test('offline login recovers automatically without submitting a Google redirect in the background', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 620 });
  await enabledAuth(page);
  let calls = 0;
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/auth/sign-in/google', (route) => {
    calls++;
    return route.abort();
  });
  await page.goto('/');
  const login = page.getByRole('button', { name: 'Entrar com Google' });
  await expect(login).toBeInViewport();
  await context.setOffline(true);
  await expect(page.getByRole('heading', { name: 'Você está offline' })).toBeVisible();
  await expect(login).toHaveCount(0);
  await context.setOffline(false);
  await expect(login).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(calls).toBe(0);
});

test('a missing route chunk offers a deliberate reload and restores the private page', async ({
  page,
}) => {
  await enabledProduct(page);
  const product = /\/ProductApp(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/;
  await page.route(product, (route) => route.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('consulte o histórico');
  await page.unroute(product);
  await page.getByRole('button', { name: 'Recarregar página' }).click();
  await expect(page.locator('.sf-head')).toBeVisible();
});

test('the signed-in shell keeps the current page visible while offline', async ({
  page,
  context,
}) => {
  await enabledProduct(page);
  await page.goto('/#bets');
  const header = page.locator('.sf-head');
  await expect(header).toBeVisible();
  const search = page.getByLabel('Busca global');
  await search.fill('Calendário');
  await context.setOffline(true);
  await expect(page.locator('.sf-reconnect')).toContainText('Sem conexão');
  await expect(header).toBeVisible();
  const checked = page.waitForResponse('**/api/v1/me');
  await context.setOffline(false);
  await checked;
  await expect(page.locator('.sf-reconnect')).toHaveCount(0);
  await expect(search).toHaveValue('Calendário');
  await expect(page).toHaveURL(/#bets$/);
});

for (const change of ['account', 'organization', 'role'] as const) {
  test(`reconnecting to a different ${change} discards the previous workspace`, async ({
    page,
    context,
  }) => {
    await enabledProduct(page, fixture(), [todayBet()]);
    await page.goto('/#bets');
    const previous = page.getByText('Aurora × Central: Mais de 2,5');
    await expect(previous).toBeVisible();
    await context.setOffline(true);
    await expect(page.locator('.sf-reconnect')).toBeVisible();
    await page.route('**/api/v1/me', (route) =>
      route.fulfill({
        json: {
          user: { id: change === 'account' ? 'second-owner' : 'fixture-owner', name: 'New Owner' },
          organization: {
            id:
              change === 'organization'
                ? '00000000-0000-4000-8000-000000000002'
                : '00000000-0000-4000-8000-000000000001',
            role: change === 'role' ? 'superadmin' : 'owner',
          },
          expiresAt: '2099-09-01T00:00:00Z',
        },
      }),
    );
    await page.route('**/api/v1/bets?*', (route) =>
      route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
    );
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/workspace', async (route) => {
      await hold;
      await route.fulfill({ json: fixture() });
    });
    try {
      await context.setOffline(false);
      await expect(page.getByText('Carregando seus registros…')).toBeVisible({ timeout: 4000 });
      await expect(previous).toHaveCount(0);
    } finally {
      release();
    }
    await expect(page.locator('.sf-head')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Minha conta' })).toHaveText('NO');
    await expect(previous).toHaveCount(0);
    await expect(page).toHaveURL(/#bets$/);
  });
}
