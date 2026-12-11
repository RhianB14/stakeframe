import { expect, test } from '@playwright/test';

test('edits a Polymarket record with a Dot code and without a Google session', async ({ page }) => {
  let authenticated = false;
  let openedOwnerSession = false;
  const bet = {
    orderId: 'position-42',
    market: 'Aurora x Central',
    side: 'Aurora',
    placedAt: Date.now(),
    label: '',
    sport: '',
    recordedSport: 'Tênis',
    note: '',
    startsAt: null,
    eventStartsAt: '2026-12-10T12:00:00.000Z',
    eventDate: '2026-12-10',
  };
  await page.route('**/api/v1/me', (route) => {
    openedOwnerSession = true;
    return route.fulfill({ status: 401, json: {} });
  });
  await page.route('**/api/v1/dot-bets/manual?*', (route) =>
    authenticated
      ? route.fulfill({ json: { manual: [], version: 1, catalog: [], total: 0 } })
      : route.fulfill({ status: 401, json: {} }),
  );
  await page.route('**/api/v1/dot-bets/session', (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: '1'.repeat(64) });
    authenticated = true;
    return route.fulfill({
      json: { expiresAt: null, activated: true },
    });
  });
  await page.route('**/api/v1/dot-bets/polymarket**', (route) => {
    if (route.request().method() === 'POST') {
      const edit = route.request().postDataJSON();
      expect(edit).not.toHaveProperty('startsAt');
      Object.assign(bet, edit);
      return route.fulfill({ json: { saved: true } });
    }
    return route.fulfill({ json: { items: [bet], total: 1 } });
  });

  await page.goto('/dot-bets');
  await page.getByLabel('Código de acesso').fill('1'.repeat(64));
  await page.getByRole('button', { name: 'Acessar editor' }).click();
  await page.getByRole('button', { name: 'Polymarket', exact: true }).click();
  await expect(page.getByText('10/12/2026, 09:00', { exact: true })).toBeVisible();
  await expect(page.getByText('Tênis', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar Aurora' }).click();
  await expect(page.getByLabel('Ajuste manual do horário (Brasília)')).toHaveValue('');
  await expect(page.getByLabel('Esporte', { exact: true })).toHaveValue('Tênis');
  await page.getByLabel('Esporte', { exact: true }).fill('Futebol');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Aposta atualizada.' })).toBeVisible();
  expect(bet.sport).toBe('Futebol');
  await expect(page.getByText('Futebol', { exact: true })).toBeVisible();
  expect(openedOwnerSession).toBe(false);
  expect(new URL(page.url()).search).toBe('');
});
