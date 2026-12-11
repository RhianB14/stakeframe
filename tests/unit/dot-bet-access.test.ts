import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.js';

const root = '/api/v1/dot-bets';
const manage = '/api/v1/account/dot-bet-access';
const origin = 'https://stakeframe.example';
const authCookie = 'owner=fixture';
const owner = {
  user: { id: 'owner-id', name: 'Conta' },
  organization: { id: 'org-test', role: 'owner' },
  status: 'ok',
};
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function fixture(polymarketAlerts?: Parameters<typeof createApp>[0]['polymarketAlerts']) {
  let grant:
    | {
        user_id: string;
        organization_id: string;
        grant_id: string;
        expires_at: Date | null;
        secret: string;
        activated: boolean;
      }
    | undefined;
  const query = vi.fn(async (sql: string, parameters: string[]) => {
    if (sql.startsWith('insert')) {
      grant = {
        user_id: parameters[0]!,
        organization_id: parameters[1]!,
        grant_id: parameters[2]!,
        secret: parameters[3]!,
        activated: false,
        expires_at: new Date(Date.now() + 60_000),
      };
      return { rows: [grant] };
    }
    if (sql.startsWith('delete')) {
      grant = undefined;
      return { rows: [] };
    }
    if (sql.startsWith('update')) {
      if (!grant || grant.activated || grant.secret !== parameters[0]) return { rowCount: 0 };
      grant = { ...grant, secret: parameters[1]!, activated: true, expires_at: null };
      return { rowCount: 1 };
    }
    if (sql.startsWith('select expires_at, activated'))
      return { rows: grant?.user_id === parameters[0] ? [grant] : [] };
    if (sql.includes('expires_at > now()') && grant?.expires_at === null) return { rows: [] };
    return { rows: grant?.activated && grant.secret === parameters[0] ? [grant] : [] };
  });
  const dotBets = vi.fn(async () => ({ manual: [], total: 0, version: 10, catalog: [] }));
  const command = vi.fn(async () => ({ id: 'a1122334-5678-4900-a000-123456789abc', version: 11 }));
  const app = createApp({
    checkDatabase: async () => undefined,
    ...(polymarketAlerts && { polymarketAlerts }),
    ownerAuth: {
      origin,
      getOwner: async (headers: Headers) => (headers.get('cookie') === authCookie ? owner : null),
      resolveAccess: async () => owner,
    } as unknown as NonNullable<Parameters<typeof createApp>[0]['ownerAuth']>,
    database: { pool: { query } } as unknown as NonNullable<
      Parameters<typeof createApp>[0]['database']
    >,
    finance: {
      ensureContext: async () => ({
        userId: owner.user.id,
        organizationId: owner.organization.id,
        role: 'owner',
      }),
      dotBets,
      command,
    } as unknown as NonNullable<Parameters<typeof createApp>[0]['finance']>,
  });
  apps.push(app);
  return { app, query, dotBets, command };
}

it('redeems a code once, confines the session to the bet editor and honors revocation', async () => {
  const { app, query, dotBets, command } = fixture();
  const issued = await app.inject({
    method: 'POST',
    url: manage,
    headers: { origin, cookie: authCookie },
  });
  expect(issued.statusCode).toBe(200);
  const { code } = issued.json();
  expect(query.mock.calls[0]?.[1][3]).toBe(digest(code));
  const exchange = await app.inject({
    method: 'POST',
    url: root + '/session',
    headers: { origin },
    payload: { code },
  });
  expect(exchange.statusCode).toBe(200);
  expect(exchange.json()).toEqual({ expiresAt: null, activated: true });
  const cookie = String(exchange.headers['set-cookie']);
  expect(cookie).toContain('HttpOnly; SameSite=Strict; Secure');
  expect(cookie).toContain('Path=' + root);
  expect(cookie).not.toContain(code);
  const headers = { origin, cookie: cookie.split(';')[0]! };
  const replay = await app.inject({
    method: 'POST',
    url: root + '/session',
    headers: { origin },
    payload: { code },
  });
  expect(replay.statusCode).toBe(401);
  const list = await app.inject({ url: root + '/manual', headers });
  expect(list.statusCode).toBe(200);
  expect(list.headers['set-cookie']).toBe(cookie);
  const access = await app.inject({ url: manage, headers: { cookie: authCookie } });
  expect(access.json()).toEqual({ expiresAt: null, activated: true });
  expect(dotBets).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: 'org-test' }),
    expect.anything(),
  );
  expect((await app.inject({ url: '/api/v1/workspace', headers })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url: manage, headers })).statusCode).toBe(401);

  const edit = {
    expectedVersion: 10,
    id: 'a1122334-5678-4900-a000-123456789abc',
    tipsterId: null,
    reference: '',
    selections: [
      {
        event: 'Aurora x Central',
        selection: 'Aurora',
        market: 'Vencedor',
        sport: 'Futebol',
        eventDate: null,
        eventAt: null,
        odds: null,
        dateStatus: 'pending',
      },
    ],
  };
  const signed = { ...headers, 'idempotency-key': '84497875-78e3-4c6f-9d93-83165ba4c57c' };
  expect(
    (
      await app.inject({
        method: 'POST',
        url: root + '/manual',
        headers: { ...signed, origin: 'https://other.example' },
        payload: edit,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: root + '/manual',
        headers: signed,
        payload: { ...edit, type: 'bet.cancel' },
      })
    ).statusCode,
  ).toBe(400);
  expect(command).not.toHaveBeenCalled();
  expect(
    (await app.inject({ method: 'POST', url: root + '/manual', headers: signed, payload: edit }))
      .statusCode,
  ).toBe(200);
  expect(command).toHaveBeenCalledWith(
    expect.objectContaining({ userId: expect.stringMatching(/^dot:/) }),
    signed['idempotency-key'],
    expect.objectContaining({ type: 'bet.update', id: edit.id }),
  );

  expect(
    (await app.inject({ method: 'DELETE', url: manage, headers: { origin, cookie: authCookie } }))
      .statusCode,
  ).toBe(200);
  expect((await app.inject({ url: root + '/manual', headers })).statusCode).toBe(401);
});

it('lists the effective event time and retains the distinction from manual adjustments', async () => {
  const automatic = '2026-12-10T12:00:00.000Z';
  const adjusted = '2026-12-10T13:30:00.000Z';
  const position = { market: 'Aurora x Central', side: 'Aurora', at: 1, sport: 'Tênis' };
  const confirmed = { startsAt: automatic, phase: 'unknown' };
  const paperState = vi.fn(async (_context: unknown, update?: unknown) => ({
    revision: 3,
    saved: Boolean(update),
    state: {
      real: {
        entries: [
          { ...position, orderId: 'automatic', timing: confirmed },
          { ...position, orderId: 'adjusted', timing: confirmed },
          { ...position, orderId: 'date-only', eventDate: '2026-12-10' },
          { ...position, orderId: 'unknown' },
        ],
        annotations: { adjusted: { startsAt: adjusted, sport: 'Futebol' } },
      },
    },
  }));
  const { app } = fixture({ paperState } as unknown as NonNullable<
    Parameters<typeof createApp>[0]['polymarketAlerts']
  >);
  const issued = await app.inject({
    method: 'POST',
    url: manage,
    headers: { origin, cookie: authCookie },
  });
  const exchange = await app.inject({
    method: 'POST',
    url: root + '/session',
    headers: { origin },
    payload: { code: issued.json().code },
  });
  const cookie = String(exchange.headers['set-cookie']).split(';')[0]!;
  const list = await app.inject({ url: root + '/polymarket', headers: { origin, cookie } });
  expect(list.statusCode).toBe(200);
  expect(list.json().items).toMatchObject([
    {
      orderId: 'automatic',
      startsAt: null,
      eventStartsAt: automatic,
      recordedSport: 'Tênis',
      sport: '',
    },
    {
      orderId: 'adjusted',
      startsAt: adjusted,
      eventStartsAt: adjusted,
      recordedSport: 'Tênis',
      sport: 'Futebol',
    },
    { orderId: 'date-only', startsAt: null, eventStartsAt: null, eventDate: '2026-12-10' },
    { orderId: 'unknown', startsAt: null, eventStartsAt: null, eventDate: null },
  ]);
  const saved = await app.inject({
    method: 'POST',
    url: root + '/polymarket',
    headers: { origin, cookie },
    payload: { orderId: 'adjusted', label: '', note: 'Horário conferido' },
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toEqual({ saved: true });
  expect(paperState.mock.lastCall?.[1]).toMatchObject({
    revision: 3,
    state: { real: { annotations: { adjusted: { startsAt: adjusted, sport: 'Futebol' } } } },
  });
});
