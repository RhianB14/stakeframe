import { expectTableFits } from './table-layout.js';
import { expect, test, type Page } from '@playwright/test';
import { todayBet } from './product-fixtures.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  saoPauloDate,
  type PerformanceReport,
  type ReportMetrics,
  type Workspace,
  type Bet,
  type ImportDetail,
  type CalendarItem,
} from '../../packages/shared/src/index.js';
// STK-F2-18 (PR-1): o medidor vive em tests/helpers/color.ts e é o MESMO que
// o unit consome. A cópia local que existia aqui só entendia `rgb()` — para um
// token `oklch()` ela casava os números como canais 0-255 e devolvia
// luminância sem sentido (foi assim que `--text-tertiary` "mediu" 1,0598).
import { contrastRatio } from '../helpers/color.js';

const house = '10000000-0000-4000-8000-000000000001';
const reserve = '10000000-0000-4000-8000-000000000002';
const houseAccount = '10000000-0000-4000-8000-000000000003';
const betId = '10000000-0000-4000-8000-000000000004';
const emptyMetrics: ReportMetrics = {
  bets: 0,
  settledBets: 0,
  openBets: 0,
  realStake: '0.00',
  freebetStake: '0.00',
  realPrincipalClosed: '0.00',
  realReturns: '0.00',
  freebetReturns: '0.00',
  realProfit: '0.00',
  freebetProfit: '0.00',
  profit: '0.00',
  profitUnits: '0.000000',
  knownProfitUnits: '0.000000',
  missingUnitBets: 0,
  exposure: '0.00',
  roiReal: null,
  yieldReal: null,
  hitRateReal: null,
  hitWinsReal: 0,
  hitEligibleReal: 0,
};
function reportFixture(): PerformanceReport {
  return {
    generatedAt: '2026-09-07T00:00:00Z',
    version: 1,
    filters: { from: '2026-09-01', to: '2026-09-30', kind: 'all', includeEstimated: 'false' },
    dateBasis: 'last_event_sao_paulo',
    granularity: 'day',
    metrics: { ...emptyMetrics },
    previous: { from: '2026-08-02', to: '2026-08-31', metrics: { ...emptyMetrics } },
    exclusions: { unknownDateBets: 0, estimatedDateBets: 0 },
    timeline: [],
    byBookmaker: [],
    byTipster: [],
    bySport: [],
  };
}
// STK-F2-02: payload de GET /api/v1/dashboard (ROI, P&L, yield e N juntos).
function dashboardFixture(metrics: ReportMetrics, lowSample = true) {
  return {
    generatedAt: '2026-09-07T00:00:00Z',
    version: 1,
    filters: { from: '2026-09-01', to: '2026-09-30', kind: 'all', includeEstimated: 'false' },
    minSample: 30,
    lowSample,
    metrics,
    indicators: {
      grossWinProfit: '100.00',
      grossLossProfit: '0.00',
      lossBets: 0,
      underOneUnitBets: 0,
      oneToThreeUnitBets: 8,
      overThreeUnitBets: 0,
      currentWinStreak: 8,
      longestWinStreak: 8,
      parlayStakeSharePct: '0.00',
    },
  };
}
// STK-F2-03: payload de GET /api/v1/analytics/splits (12 dimensões, N e unknown).
function splitsFixture() {
  const metrics: ReportMetrics = {
    ...emptyMetrics,
    bets: 8,
    settledBets: 8,
    realStake: '800.00',
    realPrincipalClosed: '800.00',
    realProfit: '100.00',
    profit: '100.00',
    profitUnits: '10.000000',
    knownProfitUnits: '10.000000',
    roiReal: '12.50',
    yieldReal: '12.50',
    hitRateReal: '50.00',
    hitWinsReal: 4,
    hitEligibleReal: 8,
  };
  const row = (key: string, label: string, bets: number, over: Partial<ReportMetrics> = {}) => ({
    key,
    label,
    lowSample: bets < 30,
    metrics: { ...metrics, bets, ...over },
  });
  const dim = (
    id: string,
    label: string,
    source: string,
    available: boolean,
    note: string | null,
    rows: unknown[],
  ) => ({ id, label, source, available, note, rows });
  return {
    generatedAt: '2026-09-07T00:00:00.000Z',
    version: 1,
    filters: { from: '2026-09-01', to: '2026-09-30', kind: 'all', includeEstimated: 'false' },
    minSample: 30,
    lowSample: true,
    metrics,
    dimensions: [
      dim('sport', 'Esporte', 'finance.selection.sport', true, null, [
        row('sport:futebol', 'Futebol', 6),
        row('unknown', 'Esporte a conferir', 2),
      ]),
      dim(
        'tournament',
        'Liga/torneio',
        'integration.inbox.metadata.userOverrides.tournament',
        true,
        'Somente o torneio informado manualmente na importação.',
        [row('unknown', 'Torneio a conferir', 7), row('copa do brasil', 'Copa do Brasil', 1)],
      ),
      dim('team', 'Time', 'unavailable', false, 'O modelo atual não guarda time.', [
        row('unknown', 'Sem base', 8),
      ]),
      dim('player', 'Jogador', 'unavailable', false, 'O modelo atual não guarda jogador.', [
        row('unknown', 'Sem base', 8),
      ]),
      dim('ticketKind', 'Tipo de aposta', 'derived:finance.selection', true, null, [
        row('simple', 'Simples', 5),
        row('multiple', 'Múltipla', 2),
        row('betbuild', 'BetBuild', 1),
      ]),
      dim('market', 'Mercado', 'finance.selection.market', true, null, [
        row('market:resultado', 'Resultado', 8),
      ]),
      dim('bookmaker', 'Casa', 'finance.bet.bookmaker_id', true, null, [row(house, 'Bet365', 8)]),
      dim('oddsBand', 'Faixa de odd', 'derived:finance.bet.odds', true, null, [
        row('1.50-1.99', '1,50 a 1,99', 8),
      ]),
      dim('weekday', 'Dia da semana', 'derived:finance.bet.placed_at', true, null, [
        row('seg', 'Segunda-feira', 8),
      ]),
      dim('hour', 'Hora', 'derived:finance.bet.placed_at', true, null, [
        row('10', '10:00–10:59', 8),
      ]),
      dim(
        'live',
        'Live/pré-jogo',
        'unavailable',
        false,
        'O modelo atual não guarda se a aposta foi ao vivo.',
        [row('unknown', 'Sem base', 8)],
      ),
      dim('tipster', 'Tipster', 'finance.bet.tipster_id', true, null, [
        row('none', 'Sem tipster', 8),
      ]),
    ],
  };
}
function fixture(): Workspace {
  return {
    version: 1,
    initialized: true,
    unitPercent: '1.00',
    bankroll: '1000.00',
    available: '900.00',
    exposure: '100.00',
    accounts: [
      { id: reserve, kind: 'reserve', name: 'Reserva', bookmakerId: null, balance: '500.00' },
      {
        id: houseAccount,
        kind: 'bookmaker',
        name: 'Bet365',
        bookmakerId: house,
        balance: '400.00',
      },
    ],
    catalog: [{ id: house, kind: 'bookmaker', name: 'Bet365', aliases: ['bet 365'], active: true }],
    units: [
      {
        month: saoPauloDate(new Date()).slice(0, 7),
        amount: '10.00',
        base: '1000.00',
        percent: '1.00',
        source: 'initial',
      },
    ],
    freebets: [],
    warnings: [],
  };
}
const bet: Bet = {
  id: betId,
  ticketNumber: 1,
  bookmakerId: house,
  tipsterId: null,
  stake: '100.00',
  odds: '2.00',
  placedAt: '2026-09-01T18:00:00Z',
  createdAt: '2026-09-01T18:00:00Z',
  freebetId: null,
  freebetStakeReturned: null,
  reference: '',
  completionState: 'complete',
  state: 'open',
  ticketKind: 'simple',
  latestOutcome: null,
  remaining: '100.00',
  unitMonth: '2026-09',
  unitAmount: '10.00',
  stakeUnits: '10.000000',
  returnAmount: '0.00',
  profit: '0.00',
  selections: [
    {
      event: 'Aurora × Central',
      sport: 'Futebol',
      market: 'Gols',
      selection: 'Mais de 2,5',
      odds: null,
      eventDate: null,
      eventAt: null,
      dateStatus: 'pending',
    },
  ],
};
async function enabledProduct(
  page: Page,
  workspace = fixture(),
  bets: Bet[] = [],
  detailBet: Bet = bet,
  preferenceLanguage: string | null = 'pt-BR',
) {
  if (preferenceLanguage !== null)
    await page.addInitScript((language) => {
      localStorage.setItem('bettrack.preview.preferences', JSON.stringify({ language }));
    }, preferenceLanguage);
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
  // Already-onboarded fixture: the first-steps flow is not shown and the overview stays regular.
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
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({ json: { revision: 0, state: null } }),
  );
  await page.route('**/api/v1/workspace', (route) => route.fulfill({ json: workspace }));
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: reportFixture() }));
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(reportFixture().metrics) }),
  );
  // STK-F2-03: os 12 splits no painel de análises (mesmos filtros do relatório).
  await page.route('**/api/v1/analytics/splits?*', (route) =>
    route.fulfill({ json: splitsFixture() }),
  );
  await page.route('**/api/v1/bets?*', (route) =>
    route.fulfill({ json: { items: bets, total: bets.length, page: 1, pageSize: 25 } }),
  );
  await page.route(`**/api/v1/bets/${betId}`, (route) =>
    route.fulfill({ json: { bet: detailBet, settlements: [] } }),
  );
  await page.route('**/api/v1/journal?*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
  );
  await page.route('**/api/v1/imports?*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
  );
}
async function openProductSection(page: Page, name: 'Banca' | 'Apostas') {
  await page
    .locator('.sf-primary-nav:has(.sf-direct:visible), .sf-mobile-dock:visible')
    .getByRole('link', { name, exact: true })
    .click();
  await page
    .locator('.sf-section-nav')
    .getByRole('link', { name: name === 'Apostas' ? 'Gestão de bilhetes' : 'Lançamentos da banca' })
    .click();
}

test('centers web pages in the available space', async ({ page, isMobile }) => {
  const width = isMobile ? 720 : 1600;
  await page.setViewportSize({ width, height: 1000 });
  await enabledProduct(page, fixture(), [bet]);

  const routes = [
    ['overview', 'bettrack-page-overview'],
    ['calendar', 'bettrack-page-calendar'],
    ['analytics', 'bettrack-page-analytics'],
    ['finance', 'bettrack-page-finance'],
    ['imports', 'bettrack-page-imports'],
    ['settings', 'bettrack-page-settings'],
    ['hedge', 'bettrack-page-hedge'],
    ['bets', 'bettrack-page-bets'],
    ['bets/new', 'bettrack-page-new-bet'],
    [`bets/${betId}`, 'bettrack-ticket-detail-route'],
    [`bets/edit/${betId}`, 'bettrack-ticket-edit-page'],
  ] as const;
  for (const [hash, pageClass] of routes) {
    await test.step(hash, async () => {
      await page.goto(`/#${hash}`);
      const main = page.locator('#product-main');
      await expect(main).toHaveClass(new RegExp(`\\b${pageClass}\\b`));
      const layout = await main.evaluate((element) => {
        const content = element.closest('.product-content')!.getBoundingClientRect();
        const main = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          contentLeft: content.left,
          leftGap: main.left - content.left,
          rightGap: content.right - main.right,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
        };
      });
      expect(layout.contentLeft).toBe(0);
      expect(Math.abs(layout.leftGap - layout.rightGap)).toBeLessThan(1);
      expect(layout.paddingLeft).toBe(layout.paddingRight);
    });
  }
});

test('web navigation starts at the top and settings preserves sportsbook names', async ({
  page,
}) => {
  const workspace = fixture();
  workspace.catalog.push({
    id: '10000000-0000-4000-8000-00000000000b',
    kind: 'bookmaker',
    name: 'STAKE',
    active: true,
    aliases: [],
  });
  await enabledProduct(page, workspace);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#settings');
  await page.getByRole('link', { name: 'Casas e unidades' }).click();
  const books = page.locator('.bettrack-sportsbooks');
  const stakeBook = books.getByRole('button', { name: 'STAKE', exact: true });
  await expect(stakeBook).toHaveAttribute('aria-pressed', 'true');
  await stakeBook.click();
  await expect(stakeBook).toHaveAttribute('aria-pressed', 'false');
  await expect(books.getByText('Valor apostado', { exact: true })).toHaveCount(0);
  await books.getByRole('button', { name: 'Editar casa STAKE' }).click();
  const editor = page.getByRole('dialog', { name: 'Editar casa' });
  await expect(editor.getByLabel('Nome da casa')).toHaveValue('STAKE');
  await editor.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await expect(editor).toHaveCount(0);
  await expect(stakeBook).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.bettrack-workspace-settings summary').click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await openProductSection(page, 'Banca');
  const main = page.locator('#product-main');
  await expect(main).toHaveClass(/\bbettrack-page-finance\b/);
  await expect(main).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('saved web preferences load after clearing browser storage', async ({ page }) => {
  await enabledProduct(page, fixture(), [], bet, null);
  let settings: unknown = null;
  await page.route('**/api/v1/account/web-settings', async (route) => {
    if (route.request().method() === 'POST') settings = route.request().postDataJSON();
    await route.fulfill({ json: { settings } });
  });
  await page.goto('/#settings');
  const currency = page.locator('.bettrack-preference-grid select').nth(1);
  await currency.selectOption('BRL');
  await page.getByRole('button', { name: 'Salvar preferências na conta' }).click();
  await expect(page.getByText('Preferências salvas na conta.')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(currency).toHaveValue('BRL');
});

async function exerciseShowAmountsToggle(page: Page) {
  await page.locator('main').getByRole('button', { name: 'Ocultar valores', exact: true }).click();
  await page.locator('main').getByRole('button', { name: 'Mostrar valores', exact: true }).click();
}
for (const scenario of [
  {
    name: 'open without settlement',
    state: 'open' as const,
    latestOutcome: null,
    statusExpected: 'Pendente',
    returnAmount: '0.00',
    returnExpected: '—',
    profit: '0.00',
    expected: '—',
    qualifier: 'Não liquidado',
    tone: 'neutral',
  },
  {
    name: 'open after positive partial cashout',
    state: 'open' as const,
    latestOutcome: 'partial_cashout' as const,
    statusExpected: 'Cashout parcial',
    returnAmount: '65.00',
    returnExpected: 'R$ 65,00',
    profit: '25.00',
    expected: '+R$ 25,00',
    qualifier: 'Realizado parcialmente',
    tone: 'positive',
  },
  {
    name: 'open after negative partial cashout',
    state: 'open' as const,
    latestOutcome: 'partial_cashout' as const,
    statusExpected: 'Cashout parcial',
    returnAmount: '25.00',
    returnExpected: 'R$ 25,00',
    profit: '-15.00',
    expected: '−R$ 15,00',
    qualifier: 'Realizado parcialmente',
    tone: 'negative',
  },
  {
    name: 'settled with a win',
    state: 'settled' as const,
    latestOutcome: 'win' as const,
    statusExpected: 'Ganha',
    returnAmount: '200.00',
    returnExpected: 'R$ 200,00',
    profit: '100.00',
    expected: '+R$ 100,00',
    qualifier: 'Realizado',
    tone: 'positive',
  },
  {
    name: 'settled with a loss',
    state: 'settled' as const,
    latestOutcome: 'loss' as const,
    statusExpected: 'Perdida',
    returnAmount: '0.00',
    returnExpected: 'R$ 0,00',
    profit: '-100.00',
    expected: '−R$ 100,00',
    qualifier: 'Realizado',
    tone: 'negative',
  },
  {
    name: 'settled with zero profit',
    state: 'settled' as const,
    latestOutcome: 'void' as const,
    statusExpected: 'Reembolso',
    returnAmount: '100.00',
    returnExpected: 'R$ 100,00',
    profit: '0.00',
    expected: 'R$ 0,00',
    qualifier: 'Realizado',
    tone: 'neutral',
  },
]) {
  test(`financial display distinguishes ${scenario.name}`, async ({ page }) => {
    const sample: Bet = todayBet({
      state: scenario.state,
      latestOutcome: scenario.latestOutcome,
      remaining:
        scenario.state === 'settled'
          ? '0.00'
          : scenario.qualifier === 'Realizado parcialmente'
            ? '60.00'
            : '100.00',
      returnAmount: scenario.returnAmount,
      profit: scenario.profit,
    });
    await enabledProduct(page, fixture(), [sample], sample);
    await page.addInitScript(() =>
      localStorage.setItem(
        'bettrack.preview.preferences',
        JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
      ),
    );
    await page.goto('/#overview?mensal');
    await exerciseShowAmountsToggle(page);
    await openProductSection(page, 'Apostas');
    await page.getByRole('button', { name: '$', exact: true }).click();
    const row = page.locator('.bets-history-table tbody tr').first();
    const realizedReturn = row.locator('.bets-history-column-return');
    await expect(realizedReturn).toContainText(scenario.returnExpected);
    await expect(realizedReturn).toHaveClass(new RegExp('\\b' + scenario.tone + '\\b'));
    if (scenario.qualifier !== 'Realizado')
      await expect(realizedReturn).toContainText(scenario.qualifier);
    await expect(row.locator('.bets-history-column-status .status-badge')).toHaveText(
      scenario.statusExpected,
    );
  });
}
const payoutPreviewCases: { name: string; overrides: Partial<Bet>; expected: string }[] = [
  {
    name: 'rounds exact half cents upward',
    overrides: { stake: '0.01', remaining: '0.01', odds: '1.50' },
    expected: 'R$ 0,02',
  },
  {
    name: 'uses remaining principal after a partial cashout',
    overrides: { stake: '100.00', remaining: '40.00', odds: '2.00' },
    expected: 'R$ 80,00',
  },
  {
    name: 'excludes freebet principal when it is not returned',
    overrides: {
      stake: '1.00',
      remaining: '1.00',
      odds: '2.00',
      freebetId: '10000000-0000-4000-8000-00000000000b',
      freebetStakeReturned: false,
    },
    expected: 'R$ 1,00',
  },
  {
    name: 'honors a returned promotional stake',
    overrides: {
      stake: '1.00',
      remaining: '1.00',
      odds: '2.00',
      freebetId: '10000000-0000-4000-8000-00000000000b',
      freebetStakeReturned: true,
    },
    expected: 'R$ 2,00',
  },
];

for (const scenario of payoutPreviewCases) {
  test(`BetTrack payout preview matches settlement inputs: ${scenario.name}`, async ({ page }) => {
    const sample = todayBet({ ...scenario.overrides, state: 'open', latestOutcome: null });
    await enabledProduct(page, fixture(), [], sample);
    await page.addInitScript(() => {
      localStorage.setItem(
        'bettrack.preview.preferences',
        JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
      );
      sessionStorage.setItem('bettrack:bet-edit-amount-mode', 'money');
    });
    await page.goto('/#bets/' + sample.id);
    await expect(page).toHaveURL(new RegExp('#bets/' + sample.id + '$'));
    await expect(
      page.locator('.bettrack-detail-ticket-values > div').nth(1).locator('strong'),
    ).toHaveText(scenario.expected);
    await expect(page.locator('.bettrack-settle-card .is-won')).toContainText(scenario.expected);
  });
}

test('bets page exposes game, market, ticket kind and result details responsively', async ({
  page,
}, info) => {
  const tipsterId = '10000000-0000-4000-8000-00000000000a';
  const workspace = fixture();
  workspace.catalog.push({
    id: tipsterId,
    kind: 'tipster',
    name: 'Analista',
    aliases: [],
    active: true,
  });
  const currentBet = todayBet();
  const todayLocal = currentBet.selections[0]!.eventDate!;
  const firstEventAt = todayLocal + 'T20:00:00Z';
  const secondEventAt = todayLocal + 'T22:30:00Z';
  const scheduledBet: Bet = {
    ...currentBet,
    odds: '2.0000',
    tipsterId,
    selections: [
      {
        ...currentBet.selections[0]!,
        eventAt: firstEventAt,
        eventDate: todayLocal,
        dateStatus: 'confirmed',
      },
    ],
  };
  const multipleId = '10000000-0000-4000-8000-000000000005';
  const multipleBet: Bet = {
    ...currentBet,
    id: multipleId,
    ticketNumber: 2,
    ticketKind: 'multiple',
    tipsterId,
    selections: [
      {
        event: 'Bandeirantes x Litoral',
        sport: 'Futebol',
        market: 'Resultado final',
        selection: 'Bandeirantes',
        odds: null,
        eventDate: todayLocal,
        eventAt: firstEventAt,
        dateStatus: 'confirmed',
      },
      {
        event: 'Serra x Vale',
        sport: 'Futebol',
        market: 'Total de gols',
        selection: 'Mais de 1,5',
        odds: null,
        eventDate: todayLocal,
        eventAt: secondEventAt,
        dateStatus: 'confirmed',
      },
    ],
  };
  await enabledProduct(page, workspace, [scheduledBet, multipleBet], scheduledBet);
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  await page.route(`**/api/v1/bets/${multipleId}`, (route) =>
    route.fulfill({ json: { bet: multipleBet, settlements: [] } }),
  );
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  if ((page.viewportSize()?.width ?? 0) > 900) {
    await page.setViewportSize({ width: 1024, height: 900 });
  }
  await page.goto('/');
  await openProductSection(page, 'Apostas');

  await page.getByRole('button', { name: '$', exact: true }).click();
  const table = page.getByRole('region', { name: 'Tabela de apostas' });
  await expect(page.getByRole('table')).toHaveCount(1);
  await expect(table.getByRole('columnheader', { name: 'Evento e seleção' })).toBeVisible();
  await expect(table.getByText('Aurora × Central: Mais de 2,5')).toBeVisible();
  await expect(table.getByText('Bandeirantes x Litoral: Bandeirantes')).toBeVisible();
  await expect(table.getByRole('row', { name: /Aurora/ })).toContainText('R$ 100,00');

  await table.getByRole('button', { name: /Show the 2 selections|Mostrar as 2 seleções/ }).click();
  await expect(table.getByText('Serra x Vale: Mais de 1,5')).toBeVisible();
  await table.getByRole('button', { name: 'Ver aposta Bandeirantes x Litoral' }).click();
  await expect(page).toHaveURL(new RegExp('#bets/' + multipleId + '$'));
  await expect(page.getByText('Serra x Vale', { exact: true })).toBeVisible();
  await page.goto('/#bets');
  if ((page.viewportSize()?.width ?? 0) > 760) {
    await page.locator('.bets-history-columns summary').click();
    await page
      .locator('.bets-history-columns-popover label', { hasText: 'ID técnico da aposta' })
      .locator('input')
      .check();
    await page.locator('.bets-history-columns summary').click();
    await expect(table.getByRole('columnheader', { name: 'ID técnico da aposta' })).toBeVisible();
    await table.getByRole('button', { name: 'Copiar ID técnico completo da aposta 1' }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(scheduledBet.id);
  }
  await expectTableFits(table.locator('table'));
  await expect(
    table.getByRole('button', { name: 'Ver aposta Bandeirantes x Litoral' }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('bets-list.png'), fullPage: true });
});

test('bets table sorts by the proposed columns on desktop', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) <= 900, 'sorting belongs to the desktop table');
  const secondId = '10000000-0000-4000-8000-000000000006';
  const thirdId = '10000000-0000-4000-8000-000000000007';
  const currentBet = todayBet();
  const sortedBets: Bet[] = [
    { ...currentBet, id: thirdId, ticketNumber: 3, stake: '300.00' },
    { ...currentBet, ticketNumber: 1, stake: '100.00' },
    { ...currentBet, id: secondId, ticketNumber: 2, stake: '50.00' },
  ];
  await enabledProduct(page, fixture(), sortedBets, sortedBets[0]!);
  await page.goto('/');
  await openProductSection(page, 'Apostas');

  const firstTicket = page.locator('.bets-history-table tbody tr .bets-history-column-id').first();
  await page.locator('#bets-history-sort').selectOption('amount');
  await expect(firstTicket).toHaveText('#000003');
  await page.locator('.bets-sort-direction').click();
  await expect(firstTicket).toHaveText('#000002');
  await page.locator('.bets-sort-direction').click();
  await expect(firstTicket).toHaveText('#000003');
});
test('mixed known and missing historical units never produce a partial unit summary', async ({
  page,
}) => {
  const missingUnitBet: Bet = {
    ...bet,
    id: '10000000-0000-4000-8000-000000000010',
    ticketNumber: 10,
    unitMonth: '2020-01',
    unitAmount: null,
    stakeUnits: null,
  };
  await enabledProduct(page, fixture(), [bet, missingUnitBet], bet, 'en');
  await page.goto('/#bets');

  const summary = page.getByRole('group', { name: 'Summary for the filtered period' });
  await expect(summary).toContainText('2 BETS');
  await expect(summary.locator('p').nth(0).locator('strong')).toHaveText('—');
  await expect(summary.locator('p').nth(1).locator('strong')).toHaveText('—');
});

test('bet-history filters stay as drafts until applied and active chips can be removed or cleared', async ({
  page,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1366, height: 1000 });
  const secondHistoryBet: Bet = {
    ...bet,
    id: '10000000-0000-4000-8000-000000000008',
    ticketNumber: 2,
    reference: 'TICKET-2',
    selections: bet.selections.map((selection) => ({ ...selection, event: 'Pine × Harbor' })),
  };
  await enabledProduct(page, fixture(), [bet, secondHistoryBet]);
  const historyRequests: URL[] = [];
  await page.route('**/api/v1/bets?*', async (route) => {
    const url = new URL(route.request().url());
    historyRequests.push(url);
    await route.fulfill({
      json: {
        items: url.searchParams.has('search') ? [bet] : [bet, secondHistoryBet],
        total: url.searchParams.has('search') ? 1 : 2,
        page: Number(url.searchParams.get('page') ?? 1),
        pageSize: 100,
        summary: {
          count: url.searchParams.has('search') ? 1 : 2,
          missingUnitBets: 0,
          stake: url.searchParams.has('search') ? '100.00' : '200.00',
          profit: '0.00',
          stakeUnits: url.searchParams.has('search') ? '10.00' : '20.00',
          profitUnits: '0.00',
        },
      },
    });
  });
  await page.goto('/');
  await openProductSection(page, 'Apostas');
  await expect(page.getByRole('heading', { name: 'Apostas' })).toBeVisible();
  await expect.poll(() => historyRequests.length).toBeGreaterThan(0);
  const historyTable = page.locator('.bets-history-table');
  await expect(historyTable.getByText('Pine × Harbor:', { exact: false })).toBeVisible();
  await expect(
    historyTable.getByRole('columnheader', { name: 'Data e hora do evento' }),
  ).toHaveCount(1);
  await expect(historyTable.getByRole('columnheader')).toHaveCount(13);
  await expectTableFits(historyTable);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (!isMobile) {
    expect(
      await page.locator('.bets-history-table-wrap').evaluate((el) => el.clientWidth),
    ).toBeGreaterThanOrEqual(1090);
  }
  const initialRequestCount = historyRequests.length;

  await page.getByRole('searchbox', { name: 'Buscar no histórico de apostas' }).fill('Aurora');
  await page.waitForTimeout(300);
  expect(historyRequests).toHaveLength(initialRequestCount);
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect.poll(() => historyRequests.at(-1)?.searchParams.get('search')).toBe('Aurora');
  await expect(historyTable.getByText('Pine × Harbor:', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remover filtro de busca Aurora' })).toBeVisible();

  const requestsBeforeRemovingChip = historyRequests.length;
  await page.getByRole('button', { name: 'Remover filtro de busca Aurora' }).click();
  await expect(historyTable.getByText('Pine × Harbor:', { exact: false })).toBeVisible();
  expect(historyRequests).toHaveLength(requestsBeforeRemovingChip);
  await expect(page.getByRole('button', { name: 'Remover filtro de busca Aurora' })).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Buscar no histórico de apostas' })).toHaveValue(
    '',
  );

  await page.getByRole('searchbox', { name: 'Buscar no histórico de apostas' }).fill('Central');
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect.poll(() => historyRequests.at(-1)?.searchParams.get('search')).toBe('Central');
  await expect(historyTable.getByText('Pine × Harbor:', { exact: false })).toHaveCount(0);
  const requestsBeforeClearingFilters = historyRequests.length;
  await page.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(historyTable.getByText('Pine × Harbor:', { exact: false })).toBeVisible();
  expect(historyRequests).toHaveLength(requestsBeforeClearingFilters);
  await expect(page.getByRole('button', { name: /Remover filtro de busca/ })).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Buscar no histórico de apostas' })).toHaveValue(
    '',
  );
});

test('history row actions save edits without asking for a reason and confirm cancellation', async ({
  page,
}) => {
  const settledBet: Bet = {
    ...bet,
    id: '10000000-0000-4000-8000-000000000014',
    ticketNumber: 2,
    state: 'settled',
    latestOutcome: 'win',
    remaining: '0.00',
    selections: bet.selections.map((selection) => ({ ...selection, event: 'Serra × Vale' })),
  };
  await enabledProduct(page, fixture(), [bet, settledBet]);
  const commands: unknown[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: bet.id, version: 2 } });
  });
  await page.goto('/#bets');
  const history = page.locator('.bets-history-table');
  await expect(history.getByRole('button', { name: 'Editar aposta Serra × Vale' })).toBeEnabled();
  await expect(history.getByRole('button', { name: 'Excluir aposta Serra × Vale' })).toBeDisabled();
  await history.getByRole('button', { name: 'Editar aposta Aurora × Central' }).click();
  await expect(page).toHaveURL(new RegExp(`#bets/edit/${bet.id}$`));
  const editor = page.locator('.bettrack-edit-page');
  const event = editor.getByLabel(/^(Event|Evento)$/i);
  await event.fill('Aurora × Central revisado');
  await expect(editor.getByLabel(/Reason for correction|Motivo da correção/i)).toHaveCount(0);
  const eventPreview = editor.locator('.bettrack-ticket-event');
  await expect(eventPreview).toHaveText('Aurora × Central revisado');
  await expect(eventPreview).toHaveCSS('padding-left', '10px');
  await editor.getByRole('button', { name: /save changes|salvar alterações/i }).click();
  await expect(page).toHaveURL(/#bets$/);
  expect(commands).toEqual([
    expect.objectContaining({
      type: 'bet.update',
      id: bet.id,
      reason: 'Aposta editada pelo formulário.',
      selections: [expect.objectContaining({ event: 'Aurora × Central revisado' })],
    }),
  ]);
  await history.getByRole('button', { name: 'Excluir aposta Aurora × Central' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Excluir aposta' });
  await expect(confirmation).toBeVisible();
  expect(commands).toHaveLength(1);
  await confirmation.getByLabel('Motivo do estorno').fill('Registro duplicado');
  await confirmation.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(confirmation).toHaveCount(0);
  expect(commands.slice(1)).toEqual([
    expect.objectContaining({ type: 'bet.cancel', id: bet.id, reason: 'Registro duplicado' }),
  ]);
});

test('history accepts a custom market type not present on the first page', async ({ page }) => {
  const firstPageBets = Array.from({ length: 100 }, (_, index) => ({
    ...bet,
    id: `10000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`,
    ticketNumber: index + 1,
  }));
  const customMarket = 'Regional Total';
  const customMarketBet: Bet = {
    ...bet,
    id: '10000000-0000-4000-8000-000000000900',
    ticketNumber: 101,
    selections: [{ ...bet.selections[0]!, market: customMarket }],
  };
  const historyRequests: URL[] = [];
  await enabledProduct(page, fixture(), firstPageBets);
  await page.route('**/api/v1/bets?*', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('pageSize') !== '100') return route.fallback();
    historyRequests.push(url);
    const filtered = url.searchParams.get('marketType') === customMarket;
    const items = filtered ? [customMarketBet] : firstPageBets;
    await route.fulfill({
      json: {
        items,
        total: filtered ? 1 : 101,
        page: Number(url.searchParams.get('page') ?? 1),
        pageSize: 100,
        summary: {
          count: items.length,
          missingUnitBets: 0,
          stake: filtered ? customMarketBet.stake : '10000.00',
          profit: '0.00',
          stakeUnits: '1000.00',
          profitUnits: '0.00',
        },
      },
    });
  });
  await page.goto('/');
  await openProductSection(page, 'Apostas');
  await expect(page.getByRole('heading', { name: 'Apostas' })).toBeVisible();
  const marketType = page.getByRole('combobox', { name: 'Tipo de mercado' });
  await expect(
    page.locator(`#bets-history-market-type-options option[value="${customMarket}"]`),
  ).toHaveCount(0);
  await marketType.fill(customMarket);
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect
    .poll(() => historyRequests.at(-1)?.searchParams.get('marketType'))
    .toBe(customMarket);
  await expect(page.locator('.bets-history-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.bets-history-table tbody tr')).toContainText(
    'Aurora × Central: Mais de 2,5',
  );
});

test('empty display preferences start in Portuguese and expose only translated languages', async ({
  page,
}) => {
  await enabledProduct(page, fixture(), [bet], bet, null);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(
    page
      .locator('.sf-primary-nav:has(.sf-direct:visible), .sf-mobile-dock:visible')
      .getByRole('link', { name: 'Apostas', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Configurações', exact: true }).click();
  const language = page.getByRole('combobox', { name: 'Idioma' });
  await expect(language).toHaveValue('pt-BR');
  await expect(language.locator('option')).toHaveCount(2);
  await expect(language.locator('option[value="es"]')).toHaveCount(0);
});

test('unsupported stored language falls back to the supported Portuguese interface', async ({
  page,
}) => {
  await enabledProduct(page, fixture(), [bet], bet, 'es');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(
    page
      .locator('.sf-primary-nav:has(.sf-direct:visible), .sf-mobile-dock:visible')
      .getByRole('link', { name: 'Apostas', exact: true }),
  ).toBeVisible();
});
test('private workspace renders real fixture amounts, usable navigation and responsive layouts', async ({
  page,
}, info) => {
  const currentBet = todayBet();
  await enabledProduct(page, fixture(), [currentBet], currentBet, null);
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  await page.goto('/#overview?mensal');
  await exerciseShowAmountsToggle(page);
  await expect(page.getByRole('heading', { name: 'Painel', exact: true })).toBeVisible();
  await expect(
    page.locator('.overview-dashboard-metrics').getByText('R$ 1.000,00', { exact: true }),
  ).toBeVisible();
  const smallText = await page
    .locator('.sidebar-caption, .product-eyebrow, .metric-card small, .product-footer')
    .evaluateAll((elements) =>
      elements.map((element) => {
        let surface: Element | null = element;
        while (surface) {
          const background = getComputedStyle(surface).backgroundColor;
          if (background !== 'rgba(0, 0, 0, 0)') {
            return {
              fontSize: getComputedStyle(element).fontSize,
              color: getComputedStyle(element).color,
              background,
            };
          }
          surface = surface.parentElement;
        }
        throw new Error('Text surface background missing');
      }),
    );
  const faintContrast = await page.evaluate(() => {
    const text = document.querySelector('.product-eyebrow');
    if (!text) throw new Error('Product eyebrow missing');
    let surface: Element | null = text;
    while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
      surface = surface.parentElement;
    }
    if (!surface) throw new Error('Product text surface missing');
    return {
      token: getComputedStyle(text).color,
      background: getComputedStyle(surface).backgroundColor,
    };
  });
  expect(smallText.length).toBeGreaterThan(0);
  expect(smallText.every((item) => Number.parseFloat(item.fontSize) >= 12)).toBe(true);
  expect(smallText.every((item) => contrastRatio(item.color, item.background) >= 4.5)).toBe(true);
  expect(contrastRatio(faintContrast.token, faintContrast.background)).toBeGreaterThanOrEqual(4.5);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth),
    ),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('product-overview.png'), fullPage: true });
  await openProductSection(page, 'Apostas');
  await expect(page.getByRole('group', { name: /Filtrar histórico por resultado/i })).toBeVisible();
  await page.getByRole('button', { name: 'Ver aposta Aurora × Central' }).click();
  await expect(page).toHaveURL(new RegExp('#bets/' + currentBet.id + '$'));
  await expect(page.getByRole('heading', { name: 'MAIS DE 2,5', exact: true })).toBeVisible();
  await expect(page.locator('.bettrack-detail-ticket')).toContainText('Aurora × Central');
  await page.screenshot({ path: info.outputPath('product-detail.png'), fullPage: true });
  await page.goto('/#bets');
  if ((page.viewportSize()?.width ?? 0) <= 760) {
    const nav = page.locator('.sf-mobile-dock');
    const configLabel = page.getByRole('link', { name: 'Configurações', exact: true });
    const navLayout = await nav.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    const navTargets = await nav.locator('a:visible').evaluateAll((links) =>
      links.map((link) => ({
        texto: (link.textContent ?? '').trim().slice(0, 24),
        altura: Math.round(link.getBoundingClientRect().height),
      })),
    );
    const labelLayout = await configLabel.evaluate((element) => ({
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
      height: element.getBoundingClientRect().height,
    }));
    expect(navLayout.scrollWidth).toBeLessThanOrEqual(navLayout.width);
    // A falha precisa dizer QUAL alvo está abaixo do piso e por quanto: um
    // `every(...) === true` só diz "não".
    expect(
      navTargets.filter((alvo) => alvo.altura < 44),
      'alvos de toque abaixo de 44px',
    ).toEqual([]);
    expect(labelLayout.scrollWidth).toBeLessThanOrEqual(labelLayout.width);
    expect(labelLayout.height).toBeGreaterThan(12);

    await expect(page.locator('.bets-history-table tbody tr').last()).toBeVisible();
  }
  await page.getByRole('link', { name: 'Configurações', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Configurações', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('busca global encontra páginas sem acentos e permite navegar pelo teclado', async ({
  page,
}) => {
  await enabledProduct(page);
  await page.goto('/#overview');
  const search = page.getByLabel('Busca global');
  await expect(search).toBeVisible();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await search.fill('  calendario ');
  const results = page.locator('.sf-find');
  const calendar = results.getByRole('link', { name: 'Calendário' });
  const history = results.getByRole('link', { name: 'Buscar no histórico' });
  await expect(calendar).toBeVisible({ timeout: 2500 });
  await page.keyboard.press('ArrowDown');
  await expect(calendar).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(history).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(calendar).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await expect(history).toHaveCount(0);
  await search.fill('   ');
  await expect(history).toHaveCount(0);
  await search.fill('recomendacoes');
  await page.keyboard.press('Tab');
  await expect(results.getByRole('link', { name: /Recomendações/ })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(search).toBeFocused();
  await search.fill('CONFIGURACOES');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.getByRole('heading', { name: 'Configurações', exact: true })).toBeVisible();
  await search.fill('  FUT & NAVI ');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#central\/apostas\?q=FUT\+%26\+NAVI$/);
  await expect(page.getByLabel('Buscar no histórico', { exact: true })).toHaveValue('FUT & NAVI');
  await search.fill('analises');
  await page.keyboard.press('ArrowUp');
  await expect(history).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Buscar no histórico', { exact: true })).toHaveValue('analises');
});

test('o tema claro mantém visíveis a unidade e a situação selecionadas', async ({ page }) => {
  await enabledProduct(page, fixture(), [todayBet()]);
  await page.goto('/#bets');
  await page.getByRole('button', { name: 'Tema claro' }).click();
  for (const group of ['.bets-mode-toggle', '.bet-state-tabs']) {
    const active = page.locator('.sf-light ' + group + ' button.is-active').first();
    await expect(active).toBeVisible();
    const ratio = await active.evaluate((element) => {
      const style = getComputedStyle(element);
      const luminance = (color: string) => {
        const [r = 0, g = 0, b = 0] = (color.match(/\d+/g) ?? []).map((v) => {
          const c = Number(v) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
      };
      const contrast = luminance(style.color) / luminance(style.backgroundColor);
      return Math.max(contrast, 1 / contrast);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
});

test('navegação única preserva acesso direto e alternância de tema', async ({ page }) => {
  await enabledProduct(page);
  await page.goto('/#overview?classic');
  await expect(page.locator('.product-sidebar')).toHaveCount(0);
  await expect(page.locator('.sf-primary-nav a[aria-current=page]')).toHaveText('Painel');
  await page.getByRole('button', { name: 'Tema claro' }).click();
  await page.reload();
  await expect(page.locator('.sf-modern.sf-light')).toBeVisible();
  await page.getByRole('button', { name: 'Tema escuro' }).click();
  await page.getByRole('button', { name: 'Buscar páginas' }).click();
  await expect(
    page.getByRole('dialog').getByRole('link', { name: 'Ranking global' }),
  ).toBeVisible();
  await expect(page.getByText(/interface clássica|Nova interface/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await expect(page.getByLabel('Busca global')).toBeFocused();
  await page.getByLabel('Busca global').fill('Calendário');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Calendário', exact: true })).toBeVisible();
});

test('lista apostas manuais e do bot juntas e mantém o arquivamento após recarregar', async ({
  page,
}, info) => {
  await enabledProduct(page, fixture(), [todayBet()]);
  const order = {
    id: 'bot-fixture',
    orderId: 'order-fixture',
    token: 'event-token',
    wallet: '0x' + 'c'.repeat(40),
    market: 'Predators vs Flames: O/U 5.5',
    side: 'Over',
    sport: 'Hóquei',
    trader: 'Tipster do bot',
    at: Date.now(),
    stake: 4.89,
    odd: 1.79,
    shares: 8.75,
  };
  let revision = 1;
  let state = {
    settings: {},
    startedAt: null,
    entries: [],
    real: {
      requestedAt: null,
      entries: [order],
      annotations: { [order.orderId]: { label: '', sport: '', note: 'Aviso', archived: false } },
    },
  };
  await page.route('**/api/v1/polymarket/paper-state', async (route) => {
    const saved = route.request().method() === 'PUT';
    if (saved) {
      const data = route.request().postDataJSON() as { revision: number; state: typeof state };
      expect(data.revision).toBe(revision);
      state = data.state;
      revision += 1;
    }
    await route.fulfill({ json: { revision, state, saved } });
  });
  await page.goto('/#bets');
  const table = page.getByRole('region', { name: 'Tabela de apostas' });
  await expect(table.getByText('Aurora × Central: Mais de 2,5')).toBeVisible();
  await expect(table.getByText('Predators vs Flames: Over 5.5')).toBeVisible();
  const sportFilter = page.getByRole('combobox').filter({
    has: page.getByRole('option', { name: 'Hóquei', exact: true }),
  });
  await sportFilter.selectOption('Futebol');
  await page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();
  await expect(table.getByText('Aurora × Central: Mais de 2,5')).toBeVisible();
  await expect(table.getByText('Predators vs Flames: Over 5.5')).toHaveCount(0);
  await page.getByRole('button', { name: 'Limpar filtros', exact: true }).click();
  await page.getByRole('button', { name: 'Hoje', exact: true }).click();
  await expect(table.getByText('Predators vs Flames: Over 5.5')).toBeVisible();
  await expect(table.getByText('Aurora × Central: Mais de 2,5')).toBeVisible();
  await page.getByRole('button', { name: 'Todas as datas' }).click();
  await page.screenshot({ path: info.outputPath('stakeframe-apostas.png') });
  const botRow = table.getByRole('row', { name: /Predators/ });
  await botRow.getByRole('button', { name: /Ver aposta do bot/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Aviso');
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  await botRow.getByRole('button', { name: /Arquivar aposta do bot/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Arquivar', exact: true }).click();
  await expect
    .poll(() => state.real.annotations[order.orderId])
    .toMatchObject({ note: 'Aviso', archived: true });
  await expect(botRow).toHaveCount(0);
  expect(state.real.entries).toEqual([order]);
  await page.reload();
  await page.getByRole('button', { name: 'Arquivadas' }).click();
  await expect(botRow).toBeVisible();
  await botRow.getByRole('button', { name: /Restaurar aposta do bot/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restaurar', exact: true }).click();
  await expect.poll(() => state.real.annotations[order.orderId]?.archived).toBe(false);
  await expect(botRow).toHaveCount(0);
  await page.getByRole('button', { name: 'Todas as datas' }).click();
  await expect(botRow).toBeVisible();
});

test('first use requires explicit balance confirmation and preserves decimal strings', async ({
  page,
}) => {
  const workspace = fixture();
  workspace.initialized = false;
  workspace.units = [];
  workspace.bankroll = '0.00';
  workspace.available = '0.00';
  workspace.exposure = '0.00';
  workspace.accounts.forEach((item) => {
    item.balance = '0.00';
  });
  await enabledProduct(page, workspace);
  const commands: unknown[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    workspace.initialized = true;
    workspace.version++;
    return route.fulfill({ json: { id: 'initial', version: workspace.version } });
  });
  await page.goto('/#overview?mensal');
  const dashboardBetEntry = page.locator(
    '.bettrack-dashboard-widget .bettrack-dashboard-empty button',
  );
  await expect(dashboardBetEntry).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Nova aposta', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Conferir saldos iniciais' }).click();
  await page.getByLabel('Reserva (R$)', { exact: true }).fill('1.234,56');
  await page.getByLabel('Bet365 (R$)', { exact: true }).fill('765,44');
  await page.getByRole('button', { name: 'Confirmar saldos iniciais' }).click();
  expect(commands).toHaveLength(0);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Confirmar saldos iniciais' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dashboardBetEntry).toBeEnabled();
  expect(commands[0]).toMatchObject({
    type: 'bankroll.initialize',
    expectedVersion: 1,
    reserve: '1234.56',
    balances: [{ bookmakerId: house, amount: '765.44' }],
  });
});
test('ambiguous network result is recovered with the same key and body after reload', async ({
  page,
}) => {
  const workspace = fixture();
  await enabledProduct(page, workspace);
  const requests: { key: string | undefined; body: unknown }[] = [];
  await page.route('**/api/v1/commands', async (route) => {
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON(),
    });
    if (requests.length === 1) {
      workspace.version = 2;
      await route.abort('failed');
    } else {
      await route.fulfill({ json: { id: 'committed-once', version: 2 } });
    }
  });
  await page.goto('/#finance');
  await page.getByLabel('Valor da movimentação', { exact: true }).fill('25,50');
  await page.locator('.bankroll-move-card').getByRole('button', { name: 'Registrar' }).click();
  await expect(page.getByRole('button', { name: 'Verificar operação', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Verificar operação', exact: true })).toBeVisible();
  // A primeira chamada já falhou e foi abortada antes do reload. Aguarde a
  // resposta HTTP de sucesso da POST de recuperação; uma requestfailed não
  // emite Response e, portanto, não pode satisfazer este predicado.
  const recoveredResponse = page.waitForResponse((response) => {
    const request = response.request();
    return (
      new URL(response.url()).pathname === '/api/v1/commands' &&
      request.method() === 'POST' &&
      response.ok()
    );
  });
  await page.getByRole('button', { name: 'Verificar operação', exact: true }).click();
  await recoveredResponse;
  await expect(page.getByText('Uma operação aguarda confirmação.')).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0]?.body).toMatchObject({ expectedVersion: 1, amount: '25.50' });
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('stakeframe.pending-command')))
    .toBeNull();
});
test('partial cashout sends closed principal independently from received money', async ({
  page,
}) => {
  const todayCashoutBet = todayBet();
  await enabledProduct(page, fixture(), [todayCashoutBet], todayCashoutBet);
  let command: unknown;
  await page.route('**/api/v1/commands', (route) => {
    command = route.request().postDataJSON();
    return route.fulfill({ json: { id: betId, version: 2 } });
  });
  await page.goto('/');
  await openProductSection(page, 'Apostas');
  const cashoutBet = page.getByRole('button', { name: 'Ver aposta Aurora × Central', exact: true });
  await expect(cashoutBet).toBeVisible();
  await cashoutBet.click();
  await page.getByRole('button', { name: 'Liquidar aposta', exact: true }).click();
  await page.getByLabel('Resultado', { exact: true }).selectOption('partial_cashout');
  await page.getByLabel('Principal encerrado (R$)', { exact: true }).fill('40,00');
  await page.getByLabel('Valor recebido (R$)', { exact: true }).fill('25,00');
  await page.getByLabel('Conferência / justificativa').fill('Conferido na casa');
  await page.getByRole('button', { name: 'Confirmar liquidação' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(command).toMatchObject({
    type: 'bet.settle',
    outcome: 'partial_cashout',
    closedPrincipal: '40.00',
    returnAmount: '25.00',
  });
});
test('an expired API session removes cached private records', async ({ page }) => {
  await enabledProduct(page, fixture(), [bet], bet, null);
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  await page.goto('/#overview?mensal');
  await exerciseShowAmountsToggle(page);
  await expect(
    page.locator('.overview-dashboard-metrics').getByText('R$ 1.000,00', { exact: true }),
  ).toBeVisible();
  await page.route('**/api/v1/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/v1/journal?*', (route) => route.fulfill({ status: 401, json: {} }));
  await openProductSection(page, 'Banca');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  await expect(page.getByText('R$ 1.000,00', { exact: true })).toHaveCount(0);
});

const importId = '10000000-0000-4000-8000-000000000005';
const imageFile = fileURLToPath(new URL('../fixtures/ai/synthetic-ticket.png', import.meta.url));
function importFixture(): ImportDetail {
  return {
    item: {
      id: importId,
      source: 'web',
      caption: 'Analista\nBet365\nreal',
      state: 'review',
      version: 2,
      attempts: 1,
      createdAt: '2026-09-01T18:00:00Z',
      updatedAt: '2026-09-01T18:00:01Z',
      errorCode: null,
      betId: null,
      imageAvailable: true,
    },
    extraction: {
      reference: 'BILHETE-FICTICIO',
      placedAtText: 'ontem, 15h',
      currency: null,
      stake: '25.50',
      odds: '2.10',
      potentialReturn: null,
      freebet: null,
      selections: [
        {
          event: 'Aurora × Central',
          sport: 'Futebol',
          market: 'Gols',
          selection: 'Mais de 2,5',
          odds: null,
          eventDateText: 'amanhã',
        },
      ],
      warnings: ['Confira a casa e as datas'],
    },
    labels: {
      tipster: 'Analista',
      bookmaker: 'Bet365',
      requiresReview: false,
    },
    betOrigin: null,
    freebetId: null,
    eventAt: null,
    eventDateStatus: 'pending',
    telegramReceivedAt: '2026-09-01T18:00:02Z',
    bookmakerOverrideId: null,
    tipsterOverrideId: null,
    sportOverride: null,
    tournamentOverride: null,
    countryOverride: null,
    ticketKindOverride: null,
    stakeOverride: null,
    oddsOverride: null,
    selectionOverrides: [],
    bookmakers: [],
    tipsters: [],
    bet: null,
    automaticPolicy: 'disabled',
    credits: [],
    matches: {
      tipsterId: null,
      captionBookmakerId: house,
      extractedBookmakerId: null,
      conflict: true,
    },
    duplicates: [],
    duplicateCount: 0,
    automatic: false,
    automaticReason: 'LAYOUT_NOT_VALIDATED',
  };
}
async function importRoutes(page: Page, detail = importFixture()) {
  await page.route('**/api/v1/imports?*', (route) =>
    route.fulfill({ json: { items: [detail.item], total: 1, page: 1, pageSize: 25 } }),
  );
  await page.route(`**/api/v1/imports/${importId}`, (route) => route.fulfill({ json: detail }));
  await page.route(`**/api/v1/imports/${importId}/image`, (route) =>
    route.fulfill({ contentType: 'image/png', body: readFileSync(imageFile) }),
  );
}

test('an automatic import shows its origin and keeps financial creation controls closed', async ({
  page,
}, info) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.item.state = 'imported';
  detail.item.betId = betId;
  detail.automatic = true;
  detail.automaticReason = 'IMPORTED';
  await importRoutes(page, detail);
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  await expect(page.getByRole('dialog')).toContainText(
    'Registrada automaticamente com um layout validado',
  );
  await expect(page.getByRole('button', { name: 'Ver aposta', exact: true })).toBeVisible();
  await expect(page.getByLabel('Valor apostado (R$)', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('automatic-import.png'), fullPage: true });
});

test('an automatically created incomplete bet still opens the full Telegram editor', async ({
  page,
}) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.item.state = 'imported';
  detail.item.betId = betId;
  detail.automatic = true;
  detail.automaticReason = 'EXTRACTION_UNCERTAIN';
  detail.bookmakers = [{ id: house, name: 'Bet365' }];
  detail.bet = {
    id: betId,
    state: 'open',
    completionState: 'incomplete',
    stake: '25.50',
    odds: '2.10',
    remaining: null,
    bookmakerId: house,
    bookmakerName: 'Bet365',
    tipsterId: null,
    tipsterName: null,
    freebetId: null,
    selections: [
      {
        id: '10000000-0000-4000-8000-00000000000a',
        event: 'Aurora × Central',
        market: 'Gols',
        selection: 'Mais de 2,5',
        eventAt: null,
        dateStatus: 'pending',
      },
    ],
  };
  await importRoutes(page, detail);
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);

  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  await expect(page.getByText('Dados do jogo', { exact: true })).toBeVisible();
  await expect(page.getByText('Origem da aposta registrada', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Salvar e confirmar aposta' })).toBeVisible();
  await expect(page.getByLabel('Casa de aposta', { exact: true })).toHaveValue(house);
  await expect(page.getByLabel('Valor apostado (R$)', { exact: true })).toHaveValue('25.50');
  await expect(page.getByRole('heading', { name: 'Status da aposta' })).toHaveCount(0);
  await expect(page.getByLabel('Status', { exact: true })).toBeEnabled();
  await expect(page.getByLabel('Status', { exact: true }).locator('option')).toHaveCount(6);
});

test('shows the ticket summary and distinct save actions in a narrow Mini App', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await enabledProduct(page);
  await importRoutes(page, importFixture());
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  const summary = page.getByRole('region', { name: 'Resumo do bilhete' });
  await expect(summary.getByRole('heading', { name: 'Aurora × Central' })).toBeVisible();
  await expect(summary.getByText('Em revisão')).toBeVisible();
  const draft = page.getByRole('button', { name: 'Salvar rascunho' });
  const confirm = page.getByRole('button', { name: 'Salvar e confirmar aposta' });
  await expect(draft).toBeInViewport();
  await expect(confirm).toBeInViewport();
  const buttonColor = (button: HTMLElement) => getComputedStyle(button).backgroundColor;
  expect(await draft.evaluate(buttonColor)).not.toBe(await confirm.evaluate(buttonColor));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: info.outputPath('miniapp-revisao.png') });

  await expect(page.getByLabel('Torneio', { exact: true })).toBeVisible();
});

test('status remains editable in the full Mini App editor after the bet has been settled', async ({
  page,
}) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.item.state = 'imported';
  detail.item.betId = betId;
  detail.item.version = 4;
  detail.bet = {
    id: betId,
    state: 'settled',
    activeOutcome: 'win',
    completionState: 'complete',
    stake: '100.00',
    odds: '2.00',
    remaining: '0.00',
    bookmakerId: house,
    bookmakerName: 'Bet365',
    tipsterId: null,
    tipsterName: null,
    freebetId: null,
    selections: [
      {
        id: '10000000-0000-4000-8000-00000000000a',
        event: 'Aurora × Central',
        market: 'Gols',
        selection: 'Mais de 2,5',
        eventAt: null,
        dateStatus: 'pending',
      },
    ],
  };
  await importRoutes(page, detail);
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    if (route.request().method() === 'PATCH')
      return route.fulfill({
        json: { version: 5, freebetCleared: false, automaticPolicy: 'disabled' },
      });
    if (route.request().method() === 'POST')
      return route.fulfill({ json: { version: 5, betId, betState: 'settled' } });
    return route.fulfill({ json: detail });
  });
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown; miniAppClosed: boolean }).Telegram = {
      WebApp: {
        initData: 'stub-initdata',
        close: () => {
          (window as unknown as { miniAppClosed: boolean }).miniAppClosed = true;
        },
        HapticFeedback: { notificationOccurred: () => undefined },
      },
    };
  });
  const statusChanges: unknown[] = [];
  await page.route(`**/api/v1/imports/${importId}/status`, (route) => {
    statusChanges.push(route.request().postDataJSON());
    return route.fulfill({ json: { version: 5, betState: 'settled' } });
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('win');
  await page.getByLabel('Status', { exact: true }).selectOption('loss');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Confirmar status' })).toBeVisible();
  expect(statusChanges).toHaveLength(0);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  expect(statusChanges).toHaveLength(0);
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await page.getByRole('button', { name: 'Confirmar e salvar' }).click();
  await expect.poll(() => statusChanges.length).toBe(1);
  expect(statusChanges[0]).toMatchObject({ action: 'loss' });
  await expect(page.getByRole('heading', { name: 'Alterações salvas' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean((window as unknown as { miniAppClosed?: boolean }).miniAppClosed),
      ),
    )
    .toBe(true);
});

test('a refused automatic import explains the review reason', async ({ page }) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.automaticReason = 'EXTRACTION_UNCERTAIN';
  await importRoutes(page, detail);
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  await expect(page.getByRole('dialog')).toContainText(
    'Há campos essenciais ausentes ou dúvidas na leitura',
  );
  await expect(page.getByLabel('Valor apostado (R$)', { exact: true })).toBeVisible();
});
test('review displays conflicting evidence, leaves unknown dates blank and confirms one financial command', async ({
  page,
}, info) => {
  await enabledProduct(page);
  await importRoutes(page);
  const commands: unknown[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: betId, version: 2 } });
  });
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  await expect(page.getByRole('dialog')).toContainText('A casa da legenda diverge');
  await expect(page.getByLabel('Casa de aposta', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Data e hora da aposta', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Data do evento 1', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Valor apostado (R$)', { exact: true })).toHaveValue('25.50');
  expect(commands).toHaveLength(0);
  await page.screenshot({ path: info.outputPath('import-review.png'), fullPage: true });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth),
    ),
  ).toBe(true);
  await page.getByLabel('Casa de aposta', { exact: true }).selectOption(house);
  await page.getByLabel('Origem da aposta', { exact: true }).selectOption('real');
  await page.getByLabel('Data e hora da aposta', { exact: true }).fill('2026-09-01T15:00');
  await page.getByRole('checkbox', { name: /Conferi casa, valor/ }).check();
  await page.getByRole('button', { name: 'Confirmar importação e registrar aposta' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: 'import.confirm',
    importId,
    expectedInboxVersion: 2,
    expectedVersion: 1,
    decision: {
      kind: 'create',
      bet: {
        bookmakerId: house,
        stake: '25.50',
        odds: '2.1',
        placedAt: '2026-09-01T18:00:00.000Z',
        freebetId: null,
        selections: [{ eventDate: null, eventAt: null, dateStatus: 'pending' }],
      },
    },
  });
});

test('review registers a hybrid bet with a real stake and a freebet credit', async ({ page }) => {
  const credit = '10000000-0000-4000-8000-000000000009';
  const workspace = fixture();
  workspace.freebets = [
    {
      id: credit,
      bookmakerId: house,
      amount: '40.00',
      expiresOn: '2026-12-31',
      stakeReturned: false,
      usedBy: null,
      note: 'Fixture',
    },
  ];
  await enabledProduct(page, workspace);
  await importRoutes(page);
  const commands: unknown[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: betId, version: 2 } });
  });
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  await page.getByLabel('Casa de aposta', { exact: true }).selectOption(house);
  await page.getByLabel('Origem da aposta', { exact: true }).selectOption('hibrida');
  await page.getByLabel('Crédito de freebet', { exact: true }).selectOption(credit);
  await page.getByLabel('Valor apostado (R$)', { exact: true }).fill('60,00');
  await page.getByLabel('Data e hora da aposta', { exact: true }).fill('2026-09-01T15:00');
  await page.getByRole('checkbox', { name: /Conferi casa, valor/ }).check();
  await page.getByRole('button', { name: 'Confirmar importação e registrar aposta' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: 'import.confirm',
    decision: {
      kind: 'create',
      betOrigin: 'hibrida',
      bet: { stake: '60.00', freebetId: credit },
    },
  });
});

test('upload recovers its original image, caption and key from durable browser storage after reload', async ({
  page,
}) => {
  await enabledProduct(page);
  await importRoutes(page);
  const sent: { key: string | undefined; body: unknown }[] = [];
  await page.route('**/api/v1/imports', async (route) => {
    sent.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON(),
    });
    if (sent.length === 1) await route.abort('failed');
    else await route.fulfill({ json: { id: importId } });
  });
  await page.goto('/#imports');
  await page.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
  await page.getByLabel('Imagem do comprovante').setInputFiles(imageFile);
  await page.getByLabel('Legenda (opcional)').fill('Analista\nBet365');
  await page.getByRole('button', { name: 'Enviar para revisão' }).click();
  await expect(page.getByRole('button', { name: 'Verificar envio' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
  await page.getByRole('button', { name: 'Verificar envio' }).click();
  await expect(
    page.getByRole('heading', { name: 'Revisar importação', exact: true }),
  ).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  await page.getByRole('button', { name: 'Fechar janela' }).click();
  await page.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
  await expect(page.getByLabel('Imagem do comprovante')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verificar envio' })).toHaveCount(0);
});
test('tabs with copied session storage recover their own uncertain uploads independently', async ({
  page,
  context,
}) => {
  await enabledProduct(page);
  await importRoutes(page);
  await page.goto('/#imports');
  await page.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Enviar para revisão' })).toBeEnabled();
  const inheritedSlot = await page.evaluate(() => sessionStorage.getItem('stakeframe.upload-slot'));
  expect(inheritedSlot).toBeTruthy();
  const duplicate = await context.newPage();
  await enabledProduct(duplicate);
  await importRoutes(duplicate);
  await duplicate.goto('/#imports');
  // Match the copied sessionStorage of a duplicated tab/opener before the form claims ownership.
  await duplicate.evaluate(
    (slot) => sessionStorage.setItem('stakeframe.upload-slot', slot!),
    inheritedSlot,
  );
  await duplicate.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
  await expect(duplicate.getByRole('button', { name: 'Enviar para revisão' })).toBeEnabled();
  expect(await duplicate.evaluate(() => sessionStorage.getItem('stakeframe.upload-slot'))).not.toBe(
    inheritedSlot,
  );
  const attempts: { key: string | undefined; body: unknown }[][] = [[], []];
  for (const [index, tab] of [page, duplicate].entries()) {
    await tab.route('**/api/v1/imports', async (route) => {
      attempts[index]!.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postDataJSON(),
      });
      if (attempts[index]!.length === 1) await route.abort('failed');
      else await route.fulfill({ json: { id: importId } });
    });
    await tab.getByLabel('Imagem do comprovante').setInputFiles(imageFile);
    await tab.getByLabel('Legenda (opcional)').fill(`Analista ${index + 1}\nBet365`);
    await tab.getByRole('button', { name: 'Enviar para revisão' }).click();
    await expect(tab.getByRole('button', { name: 'Verificar envio' })).toBeVisible();
  }
  expect(attempts[0]![0]!.key).not.toBe(attempts[1]![0]!.key);
  for (const [index, tab] of [page, duplicate].entries()) {
    await tab.reload();
    await tab.getByRole('button', { name: 'Enviar comprovante', exact: true }).click();
    await tab.getByRole('button', { name: 'Verificar envio' }).click();
    await expect(
      tab.getByRole('heading', { name: 'Revisar importação', exact: true }),
    ).toBeVisible();
    expect(attempts[index]).toHaveLength(2);
    expect(attempts[index]![0]).toEqual(attempts[index]![1]);
    expect(attempts[index]![1]!.body).toMatchObject({ caption: `Analista ${index + 1}\nBet365` });
  }
  await duplicate.close();
});
test('duplicate review links a selected existing bet without posting another stake', async ({
  page,
}) => {
  const detail = importFixture();
  detail.duplicates = [
    {
      betId,
      reference: 'Mesmo bilhete',
      bookmakerId: house,
      stake: '100.00',
      placedAt: bet.placedAt,
      reasons: ['image'],
    },
  ];
  detail.duplicateCount = 1;
  await enabledProduct(page, fixture(), [bet]);
  await importRoutes(page, detail);
  const commands: unknown[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: betId, version: 2 } });
  });
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  await expect(page.getByRole('heading', { name: 'Possíveis bilhetes repetidos' })).toBeVisible();
  await page.getByRole('button', { name: 'Vincular existente', exact: true }).click();
  await page.getByLabel('Aposta existente', { exact: true }).selectOption(betId);
  await page.getByLabel('Motivo do vínculo').fill('Mesmo bilhete reenviado');
  await page.getByRole('checkbox', { name: /Conferi que o comprovante/ }).check();
  await page.getByRole('button', { name: 'Vincular sem novo lançamento' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: 'import.confirm',
    decision: { kind: 'link', betId, reason: 'Mesmo bilhete reenviado' },
  });
  expect(commands[0]).not.toHaveProperty('decision.bet');
});

const selectionId = '10000000-0000-4000-8000-000000000010';
function calendarItem(): CalendarItem {
  return {
    selection: {
      ...bet.selections[0]!,
      id: selectionId,
      eventDate: '2026-09-05',
      dateStatus: 'confirmed',
    },
    betId,
    betReference: 'Bilhete 12',
    bookmaker: 'Bet365',
    betState: 'open',
    dateSource: 'manual',
    dateEvidence: null,
    scheduleStatus: 'scheduled',
  };
}
async function calendarRoutes(page: Page, item = calendarItem()) {
  await page.route('**/api/v1/calendar?*', (route) => {
    const { searchParams } = new URL(route.request().url());
    const pending = searchParams.get('view') === 'pending';
    return route.fulfill({
      json: {
        items: pending
          ? [
              {
                ...item,
                selection: {
                  ...item.selection,
                  eventDate: null,
                  eventAt: null,
                  dateStatus: 'pending',
                },
              },
            ]
          : [
              item,
              {
                ...item,
                selection: {
                  ...item.selection,
                  id: '10000000-0000-4000-8000-000000000011',
                  market: 'Gols',
                },
              },
            ],
        total: pending ? 1 : 2,
        distinctBets: 1,
        dailyResults: [
          { date: '2026-08-05', profit: '20.00', profitUnits: null },
          { date: '2026-09-05', profit: '25.00', profitUnits: '2.500000' },
          { date: '2026-09-10', profit: '-37.50', profitUnits: '-3.750000' },
        ].filter(
          ({ date }) => date >= searchParams.get('from')! && date <= searchParams.get('to')!,
        ),
        pendingSelections: 1,
        page: 1,
        pageSize: 25,
      },
    });
  });
}

test('includes the real portfolio, remaining exposure and Polymarket result on the game day', async ({
  page,
}) => {
  const workspace = fixture();
  workspace.bankroll = '1000.00';
  workspace.exposure = '20.00';
  await enabledProduct(page, workspace, [bet], bet, null);
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  await page.route('**/api/v1/reports/exchange-rates', (route) =>
    route.fulfill({
      json: ['USD', 'EUR', 'MXN'].map((quote) => ({
        base: 'BRL',
        quote,
        rate: 0.2,
        date: '2026-09-05',
      })),
    }),
  );
  const position = {
    id: 'signal',
    token: 'token',
    wallet: 'owner',
    market: 'Final',
    side: 'A',
    trader: 'Alpha',
    at: Date.parse('2026-09-02T20:00:00Z'),
    eventDate: '2026-09-03',
    odd: 2,
    stake: 10,
    shares: 20,
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          real: {
            requestedAt: null,
            balances: { checkedAt: Date.now(), available: 80, portfolio: 100 },
            entries: [
              {
                ...position,
                orderId: 'open',
                entryFees: 2,
                exit: { filled: 10, proceeds: 8, fingerprint: 'partial' },
              },
              {
                ...position,
                orderId: 'settled',
                eventDate: '2026-09-04',
                pnl: 4,
                settledAt: Date.parse('2026-09-06T01:00:00Z'),
              },
            ],
            annotations: {
              settled: { label: '', note: '', sport: '', startsAt: '2026-09-04T00:00:00Z' },
            },
          },
        },
      },
    }),
  );
  await calendarRoutes(page);
  await page.goto('/#overview?mensal');
  const cards = page.locator('.overview-dashboard-metrics section');
  await expect(cards.nth(0).locator('strong').first()).toHaveText(/1.500,00/);
  await expect(cards.nth(1).locator('strong').first()).toHaveText(/50,00/);
  await page.goto('/#calendar');
  await page.getByLabel('Mês do calendário').fill('2026-09');
  await expect(page.getByRole('status', { name: 'Resultado Polymarket no mês' })).toContainText(
    '6,00',
  );
  const grid = page.getByRole('region', { name: 'Escolher período' });
  await expect(
    grid.getByRole('button', { name: /5 de setembro.*resultado \+2,50 U/ }),
  ).toBeVisible();
  await expect(
    grid.getByRole('button', { name: /3 de setembro.*resultado \+0,57 U/ }),
  ).toBeVisible();
  await grid.getByLabel('Exibir resultado em').selectOption('money');
  await expect(
    grid.getByRole('button', { name: /3 de setembro.*resultado Polymarket.*6,00/ }),
  ).toBeVisible();
  await expect(grid.getByRole('button', { name: /3 de setembro.*2 da Polymarket/ })).toBeVisible();

  await page.clock.setFixedTime(new Date('2026-09-06T01:00:00Z'));
  await page.goto('/#pm-bot-results');
  await page.getByRole('combobox', { name: 'Modo', exact: true }).selectOption('real');
  const period = page.getByRole('combobox', { name: 'Período', exact: true });
  const realized = page.locator('.paper-metric').filter({ hasText: 'Resultado realizado' });
  await period.selectOption('day');
  await expect(realized).toContainText('0,00');
  await expect(page.getByRole('heading', { name: 'Posições encerradas (0)' })).toBeVisible();
  await period.selectOption('month');
  await expect(realized).toContainText('6,00');
  await expect(page.getByRole('heading', { name: 'Posições encerradas (1)' })).toBeVisible();
});

test('calendar filters real entries before grouping and keeps tipsters, dates and results aligned', async ({
  page,
}) => {
  const workspace = fixture();
  const tipsterId = '10000000-0000-4000-8000-000000000012';
  workspace.catalog.push({
    id: tipsterId,
    kind: 'tipster',
    name: 'Carol',
    aliases: [],
    active: true,
  });
  await enabledProduct(page, workspace, [], bet, null);
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  const entry = {
    token: 'final',
    wallet: '0x' + 'a'.repeat(40),
    trader: 'Alpha',
    sport: 'Basquete',
    market: 'Norte vs Sul',
    side: 'Norte',
    eventDate: '2026-09-05',
    at: Date.parse('2026-09-04T19:00:00Z'),
    settledAt: Date.parse('2026-09-06T09:00:00Z'),
    odd: 2,
    stake: 10,
    shares: 20,
  };
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        state: {
          settings: {},
          startedAt: null,
          entries: [],
          real: {
            requestedAt: null,
            entries: [
              { ...entry, id: 'a', orderId: 'first', pnl: 4 },
              {
                ...entry,
                id: 'b',
                orderId: 'second',
                wallet: '0x' + 'b'.repeat(40),
                trader: 'Beta',
                pnl: 2,
              },
              {
                ...entry,
                id: 'c',
                orderId: 'third',
                token: 'cup',
                sport: 'Tênis',
                market: 'Clara vs Lara',
                side: 'Clara',
                pnl: 6,
              },
            ],
          },
        },
      },
    }),
  );
  const manual = { ...calendarItem(), tipsterId, tipsterName: 'Carol', betState: 'settled' };
  await page.route('**/api/v1/bets?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('dateBasis') !== 'event') return route.fallback();
    const items =
      params.get('from') === entry.eventDate && params.get('to') === entry.eventDate
        ? [
            {
              ...bet,
              tipsterId,
              state: 'settled',
              profit: '25.00',
              returnAmount: '125.00',
              remaining: '0.00',
              selections: [
                { ...bet.selections[0], eventDate: entry.eventDate, dateStatus: 'confirmed' },
              ],
            },
          ]
        : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 100 } });
  });
  let manualFiltersSeen = false;
  await page.route('**/api/v1/calendar?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const sport = params.get('calendarSport');
    const tipster = params.get('calendarTipster');
    manualFiltersSeen ||= tipster === tipsterId && sport === 'futebol';
    const match =
      params.get('view') === 'scheduled' &&
      params.get('from')! <= entry.eventDate &&
      params.get('to')! >= entry.eventDate &&
      (!tipster || tipster === tipsterId) &&
      (!sport || sport.toLowerCase() === 'futebol');
    return route.fulfill({
      json: {
        items: match ? [manual] : [],
        dailyInvestment: match
          ? [
              {
                date: entry.eventDate,
                volume: '100.00',
                realizedCost: '100.00',
                cashProfit: '25.00',
              },
            ]
          : [],
        dailyResults: match
          ? [{ date: entry.eventDate, profit: '25.00', profitUnits: '2.500000' }]
          : [],
        total: Number(match),
        distinctBets: Number(match),
        pendingSelections: 0,
        page: 1,
        pageSize: 100,
      },
    });
  });
  await page.goto('/#calendar');
  await page.getByLabel('Mês do calendário').fill('2026-09');
  await page.getByLabel('Exibir resultado em').selectOption('money');
  const showMonth = page.getByRole('button', { name: 'Mês', exact: true });
  if (await showMonth.isVisible()) await showMonth.click();
  const grid = page.getByRole('group', { name: 'Dias do mês' });
  const cumulative = page.locator('.sf-cumulative');
  await expect(grid).toBeVisible();
  const toggle = page.locator('.sf-calendar-filter-toggle');
  if (await toggle.isVisible()) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
  }
  const controls = page.getByRole('group', { name: 'Filtros do calendário' });
  const origin = controls.getByLabel('Origem do calendário');
  const sport = controls.getByLabel('Esporte do calendário');
  const tipster = controls.getByLabel('Tipster do calendário');
  const day = page.getByRole('button', { name: /^sábado, 5 de setembro/i });
  const monthly = page.getByRole('status', { name: 'Resultado Polymarket no mês' });
  const summary = page.getByRole('group', { name: 'Resumo do mês' });
  const pmMetrics = summary.getByRole('group', { name: 'Polymarket · USD' });
  const otherMetrics = summary.getByRole('group', { name: 'Outras casas · BRL' });
  const agenda = page.getByRole('region', { name: 'Agenda de eventos' });
  await expect(day).toHaveAccessibleName(/4 apostas.*3 da Polymarket/);
  await expect(pmMetrics).toContainText(/Volume.*US\$\s*30,00.*ROI.*40%/);
  await expect(otherMetrics).toContainText(/Volume.*R\$\s*100,00.*ROI.*25%/);
  await day.click();
  if (await toggle.isVisible()) {
    await expect(grid.locator('.sf-week-label')).toBeHidden();
    await expect(grid.locator('.sf-week-index').first()).toBeVisible();
    await grid.screenshot({ path: test.info().outputPath('calendar-money.png'), scale: 'css' });
    await grid.getByRole('button', { name: /Ver agenda de 05\/09/ }).click();
    await expect(agenda).toBeFocused();
    await agenda.getByRole('button', { name: /Voltar aos dias/ }).click();
    await expect(grid).toBeFocused();
  }
  await origin.selectOption({ label: 'Polymarket' });
  await expect(otherMetrics).toHaveCount(0);
  await expect(day).toHaveAccessibleName(/3 apostas.*12,00/);
  await expect(monthly).toContainText('12,00');
  const insights = agenda.locator('.sf-daily-insights');
  await insights.getByText('Tipsters do dia · Polymarket').click();
  await expect(insights.locator('.sf-day-tipster')).toHaveText([
    /Alpha.*2 entradas.*10,00/,
    /Beta.*1 entrada.*2,00/,
  ]);
  await agenda.getByRole('button', { name: /Norte.*Sul/ }).click();
  await expect(agenda.locator('.sf-leg')).toHaveText([/Alpha/, /Beta/]);
  await tipster.selectOption({ label: 'Alpha' });
  await expect(pmMetrics).toContainText(/20,00.*ROI.*50%/);
  await expect(day).toHaveAccessibleName(/2 apostas.*10,00/);
  await expect(monthly).toContainText('10,00');
  await sport.selectOption({ label: 'Basquete' });
  await expect(pmMetrics).toContainText(/10,00.*ROI.*40%/);
  await expect(day).toHaveAccessibleName(/1 aposta.*4,00/);
  await expect(day).toHaveClass(/\bsf-positive\b/);
  await expect(page.locator('.sf-week-total').filter({ hasText: /4,00/ })).toHaveCount(1);
  await expect(cumulative).toContainText('4,00');
  await expect(monthly).toContainText('4,00');
  await expect(agenda.locator('.sf-game')).toHaveCount(1);
  await expect(agenda.locator('.sf-day-total')).toContainText('4,00');
  await controls.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(day).toHaveAccessibleName(/4 apostas.*3 da Polymarket/);
  await expect(monthly).toContainText('12,00');
  for (const section of [page.locator('.sf-dates'), cumulative, summary]) {
    await expect(section).toBeVisible();
    const overflow = await section.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
  await origin.selectOption({ label: 'Outras casas' });
  await expect(pmMetrics).toHaveCount(0);
  await expect(otherMetrics).toContainText(/Volume.*100,00.*ROI.*25%/);
  await tipster.selectOption({ label: 'Carol' });
  await sport.selectOption({ label: 'Futebol' });
  await expect.poll(() => manualFiltersSeen).toBe(true);
  await expect(day).toHaveAccessibleName(/1 aposta.*25,00/);
  await expect(cumulative).toContainText(/R\$\s*25,00/);
  await insights.getByText('Tipsters do dia · Outras casas').click();
  await expect(insights.locator('.sf-day-tipster')).toContainText(/Carol.*100,00.*25,00.*ROI 25%/);
  await expect(page.getByRole('status', { name: 'Resultado líquido do mês' })).toContainText(
    '25,00',
  );
  await agenda.getByRole('button', { name: /Aurora.*Central/ }).click();
  await expect(agenda.locator('.sf-leg')).toContainText('Carol');
  await expect(agenda.locator('.sf-leg')).toContainText('Bilhete 12');
});

test('calendar preserves counts and opens linked bets without date-review actions', async ({
  page,
}, info) => {
  await enabledProduct(
    page,
    { ...fixture(), warnings: ['UNIT_PENDING', 'NEGATIVE_BALANCE'] },
    [],
    bet,
    null,
  );
  await page.route('**/api/v1/polymarket/bot-uptime', (route) =>
    route.fulfill({ json: { status: 'online', minutes: 1563 } }),
  );
  await page.addInitScript(() =>
    localStorage.setItem(
      'bettrack.preview.preferences',
      JSON.stringify({ language: 'pt-BR', currency: 'BRL' }),
    ),
  );
  await calendarRoutes(page);
  const commands: Record<string, unknown>[] = [];
  await page.route('**/api/v1/commands', (route) => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: betId, version: 2 } });
  });
  await page.goto('/#calendar');
  await expect(page.getByText('1d 2h 3min')).toBeVisible();
  await expect(page.getByText(/Não há unidade positiva/)).toHaveCount(0);
  await expect(page.getByText(/Há saldo negativo/)).toBeVisible();
  await page.getByLabel('Mês do calendário').fill('2026-09');
  await expect(page.getByText('1 jogo · 1 aposta · 2 seleções')).toBeVisible();
  const agenda = page.getByRole('region', { name: 'Agenda de eventos' });
  const calendar = page.getByRole('region', { name: 'Escolher período' });
  const monthlyResult = calendar.getByRole('status', { name: 'Resultado líquido do mês' });
  if ((page.viewportSize()?.width ?? 0) > 1100) {
    const pickerSize = await calendar.boundingBox();
    const agendaSize = await agenda.boundingBox();
    expect(pickerSize!.y + pickerSize!.height).toBeLessThanOrEqual(agendaSize!.y);
  }
  const firstResultDay = calendar.getByRole('button', {
    name: /5 de setembro.*resultado \+2,50 U/,
  });
  await expect(firstResultDay).toBeVisible();
  await expect(firstResultDay).toContainText('1 aposta');
  await expect(monthlyResult).toHaveText('-1,25 U');
  await firstResultDay.click();
  await expect(monthlyResult).toHaveText('-1,25 U');
  await calendar.getByLabel('Exibir resultado em').selectOption('money');
  await expect(monthlyResult).toHaveText(/R\$ 12,50/);
  await expect(
    calendar.getByRole('button', { name: /5 de setembro.*resultado R\$ 25,00/ }),
  ).toBeVisible();
  await calendar.getByRole('button', { name: 'Mês anterior' }).click();
  await expect(calendar.getByLabel('Mês do calendário')).toHaveValue('2026-08');
  await expect(monthlyResult).toHaveText('R$ 20,00');
  await calendar.getByLabel('Exibir resultado em').selectOption('units');
  await expect(monthlyResult).toHaveText('Sem base em unidades');
  await calendar.getByRole('button', { name: 'Próximo mês' }).click();
  await expect(calendar.getByLabel('Mês do calendário')).toHaveValue('2026-09');
  await expect(agenda).not.toContainText('R$');
  await page.screenshot({ path: info.outputPath('product-calendar.png'), fullPage: true });
  await calendar.getByRole('button', { name: 'Hoje', exact: true }).click();
  await expect(calendar.locator('button[aria-current="date"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth),
    ),
  ).toBe(true);
  await expect(page.getByRole('button', { name: 'Conferir data', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Pendências (1)' }).click();
  await expect(page.getByRole('heading', { name: 'Datas a conferir' })).toBeVisible();
  await expect(agenda.getByText('Sem data', { exact: true })).toBeVisible();
  await agenda.getByRole('button', { name: /Sem data/ }).click();
  await expect(page.getByRole('button', { name: 'Conferir data', exact: true })).toHaveCount(0);
  await page
    .getByRole('button', { name: /^Ver aposta/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp('#bets/' + betId + '$'));
  await expect(page.getByRole('heading', { name: 'Seleções' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: bet.selections[0]!.selection, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Conferir data e fontes', exact: true }),
  ).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('overview and analytics expose their intended metric grids', async ({ page }) => {
  await enabledProduct(page);
  const report = reportFixture();
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(report.metrics) }),
  );
  await page.goto('/#overview?mensal');
  await expect(page.locator('.bettrack-page-overview > .metric-grid')).toBeHidden();
  await expect(page.locator('.bettrack-page-overview .overview-dashboard-metrics')).toBeVisible();
  await page.goto('/#analytics');
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();
  await expect(page.locator('.bettrack-page-analytics .report-metrics')).toBeVisible();
});

test('financial timeline separates movement date from event performance on desktop and mobile', async ({
  page,
}) => {
  await enabledProduct(page, fixture(), [bet]);
  await page.addInitScript(() => {
    const key = 'bettrack.preview.preferences';
    const preferences = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...preferences, currency: 'BRL' }));
  });
  const report = reportFixture();
  report.timeline = [
    {
      date: '2026-09-08',
      metrics: { ...emptyMetrics, bets: 1, profit: '100.00', realProfit: '100.00' },
    },
  ];
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: report }));
  await page.route('**/api/v1/analytics/financial-timeline?*', (route) =>
    route.fulfill({
      json: {
        from: '2026-09-01',
        to: '2026-09-15',
        timeZone: 'America/Sao_Paulo',
        generatedAt: '2026-09-15T12:00:00Z',
        version: 1,
        days: Array.from({ length: 15 }, (_, index) => {
          const date = '2026-09-' + String(index + 1).padStart(2, '0');
          const isSettlement = date === '2026-09-10';
          return {
            date,
            groups: isSettlement
              ? [
                  {
                    kind: 'settlement',
                    movementCount: 1,
                    cashIn: '200.00',
                    cashOut: '0.00',
                    netCashChange: '200.00',
                  },
                ]
              : [],
            netLiquidCashChange: isSettlement ? '200.00' : '0.00',
            openingBalanceChange: '0.00',
          };
        }),
      },
    }),
  );
  await page.goto('/#analytics');
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();
  await page.getByLabel('Data inicial da análise').fill('2026-09-01');
  await page.getByLabel('Data final da análise').fill('2026-09-15');
  await page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();

  await expect(
    page.getByRole('heading', { name: 'Movimentação financeira', exact: true }),
  ).toBeVisible();
  const movementRow = page
    .locator('.financial-timeline tbody tr')
    .filter({ hasText: '10/09/2026' });
  await expect(movementRow).toContainText('200,00');
  await expect(movementRow).toContainText('Liquidação');
  await expect(page.getByText('Movimentação, não lucro', { exact: false })).toBeVisible();
  await page.getByText('Ver valores por dia', { exact: false }).click();
  const performanceTable = page.getByRole('table', {
    name: 'Resultados exatos por data, inclusive períodos sem movimento',
  });
  await expect(performanceTable).toContainText('08/09/2026');
  await expect(performanceTable).toContainText('100,00');
  await expect(
    page.getByRole('heading', { name: 'Apostas que compõem o resultado', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('analytics filters reconcile visible results, CSV and bet drilldown on desktop and mobile', async ({
  page,
}, info) => {
  await enabledProduct(page, fixture(), [bet]);
  const report = reportFixture();
  report.metrics = {
    ...emptyMetrics,
    bets: 8,
    settledBets: 8,
    realStake: '800.00',
    realPrincipalClosed: '800.00',
    realReturns: '900.00',
    realProfit: '100.00',
    profit: '100.00',
    profitUnits: '10.000000',
    knownProfitUnits: '10.000000',
    roiReal: '12.50',
    yieldReal: '12.50',
    hitRateReal: '50.00',
    hitWinsReal: 4,
    hitEligibleReal: 8,
  };
  report.exclusions = { unknownDateBets: 2, estimatedDateBets: 1 };
  report.timeline = Array.from({ length: 8 }, (_, i) => ({
    date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    metrics: {
      ...emptyMetrics,
      bets: 1,
      settledBets: 1,
      profit: i === 0 ? '50.00' : i === 1 ? '40.00' : '-25.00',
      realProfit: i === 0 ? '50.00' : i === 1 ? '40.00' : '-25.00',
      profitUnits: i === 0 ? '1.000000' : i === 1 ? '2.000000' : '-0.500000',
    },
  }));
  report.byBookmaker = [{ key: house, label: 'Bet365', metrics: report.metrics }];
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: report }));
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(report.metrics) }),
  );
  await page.route('**/api/v1/reports/options', (route) =>
    route.fulfill({ json: { sports: [{ key: 'sport:futebol', label: 'Futebol' }] } }),
  );
  await page.route('**/api/v1/reports/bets?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: betId,
            reference: 'fixture',
            eventSummary: 'Aurora × Central',
            eventDate: '2026-09-08',
            dateStatus: 'confirmed',
            bookmakerId: house,
            bookmaker: 'Bet365',
            tipsterId: null,
            tipster: 'Sem tipster',
            sportKey: 'sport:futebol',
            sport: 'Futebol',
            state: 'settled',
            freebet: false,
            stake: '100.00',
            remaining: '0.00',
            returns: '200.00',
            profit: '100.00',
            profitUnits: '10.000000',
            placedAt: '2026-09-01T18:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
      },
    }),
  );
  await page.goto('/#analytics');
  await expect(page.getByRole('heading', { name: 'Análises', exact: true })).toBeVisible();
  const bestDay = page.locator('[data-testid="best-day"]');
  await expect(bestDay.locator('strong')).toHaveText('+2.0 U');
  await expect(bestDay.locator('small')).toContainText('2');
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();
  /* As DUAS bordas do período são preenchidas aqui, e as duas de propósito.

     A tela deriva `from` do primeiro dia do MÊS CORRENTE (analytics.tsx:213) e
     abre com `to` = hoje. O formulário recusa `from > to` (analytics.tsx:254):
     quando o recusa, o submit não roda, a requisição nunca sai e o teste morre
     em `waitForRequest` com um timeout que não parece com causa de data. Foi
     exatamente o que escondeu este bug — o stack apontava a espera, nunca o
     clique que falhou.

     Por que as duas juntas, e por que não basta uma:

     - A borda FINAL é a âncora DINÂMICA (`saoPauloDate(new Date())`, de
       STK-F2-18 pendência 3). Ela é a mesma data que a tela já está usando
       para `to`, então o `to` nunca é um literal do passado e o teste não
       quebra sozinho na virada do mês. Com um literal fixo, em 2026-10-01 o
       `to` de setembro ficaria antes do `from` de outubro: relógio de parede,
       não defeito de produto, e o mesmo `fill` e a mesma validação existem no
       4fb1273 sem mudança nenhuma na série.

     - A borda INICIAL é o que fecha a validação de forma DETERMINÍSTICA, e é
       coerente com a âncora acima: `to` é hoje e `from` é o dia 1 do mesmo
       mês corrente, então `from <= to` vale sempre, inclusive na virada do mês.
       Deixar `from` no valor derivado pela tela tornaria a validade do teste
       dependente de qual dia do mês a CI rodou — trocar só a borda final
       resolve o bug de hoje e deixa a classe aberta.

     É relógio de parede, não defeito de produto: nenhuma asserção foi
     relaxada. O teste continua exigindo que a requisição saia com
     `sport:futebol` e `includeEstimated=true`. As rotas de /reports são
     mockadas, então o período precisa apenas passar na validação — ele não
     filtra os dados que o teste compara. */
  await page
    .getByLabel('Data inicial da análise')
    .fill(saoPauloDate(new Date()).slice(0, 8) + '01');
  await page.getByLabel('Data final da análise').fill(saoPauloDate(new Date()));
  await page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();
  await expect(
    page.locator('.report-metrics').getByText('12,50%', { exact: true }).first(),
  ).toBeVisible();
  // STK-F2-02: ROI, P&L, yield e N juntos; N ao lado de cada métrica e
  // aviso de baixa amostra (N = 8 abaixo do mínimo configurado de 30).
  await expect(page.getByText('Yield real', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('N = 8 apostas', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Baixa amostra', { exact: true }).first()).toBeVisible();
  // STK-F2-03: os 12 splits com ROI, P&L, yield e N juntos, sob os mesmos
  // filtros, com unknown visível e aviso de baixa amostra por split.
  await expect(page.getByRole('heading', { name: 'Comparação por dimensão' })).toBeVisible();
  await expect(page.getByLabel('Dimensão da comparação')).toBeVisible();
  await expect(page.locator('td', { hasText: 'N = 6 apostas' })).toBeVisible();
  await expect(page.getByText('Esporte a conferir', { exact: true })).toBeVisible();
  await page.getByLabel('Dimensão da comparação').selectOption('live');
  await expect(page.locator('td', { hasText: 'Sem base' })).toBeVisible();
  await expect(page.getByText('2 apostas com datas incompletas', { exact: false })).toBeVisible();
  await expect(page.getByRole('img', { name: /Linhas dos resultados/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath('analytics.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByText('Mais filtros', { exact: true }).click();
  await page.getByLabel('Esporte', { exact: true }).selectOption('sport:futebol');
  await page.getByLabel('Incluir datas estimadas').check();
  const request = page.waitForRequest(
    (request) => request.url().includes('/reports?') && request.url().includes('sport%3Afutebol'),
    // Teto PRÓPRIO, deliberadamente curto: esta requisição é um clique local
    // sobre um mock de rota, ela não depende de rede nem de backend. O valor
    // não é folga para a página demorar — é para o waitForRequest NÃO herdar
    // o teto global do teste. Herdado, um clique que não dispara a requisição
    // só se revela quando o teste inteiro estoura 30s, e o stack aponta a
    // linha do waitForRequest em vez do clique que falhou (foi exatamente o
    // que mascarou o bug de validação de período). O timeout global do
    // playwright.config NÃO foi tocado: continua 30s para todo o resto.
    { timeout: 5_000 },
  );
  await page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();
  await request;
  const csv = page.getByRole('link', { name: 'Exportar apostas em CSV ↓' });
  await expect(csv).toHaveAttribute('href', /sport=sport%3Afutebol/);
  await expect(csv).toHaveAttribute('href', /includeEstimated=true/);
  await page.getByRole('button', { name: 'Aurora × Central', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('#bets/' + betId + '$'));
  await expect(page.getByRole('heading', { name: 'MAIS DE 2,5', exact: true })).toBeVisible();
});

test('analytics chart axis labels honour the same 12px floor as the rest of the product', async ({
  page,
}) => {
  /* STK-F2-18 (pendência 2) — este teste protege uma correção real que
     ninguém tinha protegido.

     `.report-chart { font-size: var(--text-xs) }` (product.css) alimenta os
     `<XAxis>`/`<YAxis>` do Recharts. Na base, `--text-xs` era 11,5px e os
     eixos herdavam esse valor — abaixo do piso de 12px que o próprio E2E
     exige na linha 648, e invisível para ele: o seletor de `smallText`
     coleta texto de elemento e não alcança nó de SVG.

     O PR-2 subiu o token e o eixo foi corrigido por consequência. Nada
     impedia que alguém voltasse a 11,5px: este é o teste que impede.

     ESCOLHA ENTRE AS DUAS OPÇÕES DO BRIEFING

     Mede no DOM, e não protege só o token. A versão fraca — "confere que
     `--text-xs` resolve para >= 12 e que `.report-chart` usa o token" — é
     verificável sem navegador e passaria mesmo se o Recharts decidisse
     declarar `font-size` próprio no `<text>` e o piso deixasse de valer.
     Ou seja, ela não cobre a regressão que aconteceu.

     Aqui o nó é medido: `getComputedStyle` no próprio `<text>` do eixo. A
     classe `recharts-cartesian-axis-tick-value` é a que a 3.10.1 emite
     para o valor do tick, verificada nesta execução e não presumida. Se
     uma versão futura mudar essa classe, o teste falha dizendo que o
     contrato mudou — que é a informação certa, e não um falso verde. */
  await enabledProduct(page, fixture(), [bet]);
  const report = reportFixture();
  report.metrics = { ...emptyMetrics, bets: 8, settledBets: 8 };
  report.timeline = Array.from({ length: 8 }, (_, i) => ({
    date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    metrics: { ...emptyMetrics, bets: 1 },
  }));
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: report }));
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(report.metrics) }),
  );
  await page.route('**/api/v1/reports/options', (route) =>
    route.fulfill({ json: { sports: [{ key: 'sport:futebol', label: 'Futebol' }] } }),
  );
  await page.goto('/#analytics');
  // Sincroniza antes de preencher: o painel re-monta quando a query de opções
  // resolve, e preencher durante o re-render faz o input ser detached a cada
  // tentativa (o id useId muda: _r_3g_, _r_3n_, _r_6i_…). É o mesmo guard do
  // teste de analytics acima, pela mesma razão.
  await expect(page.getByRole('heading', { name: 'Análises', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();
  /* AS DUAS BORDAS SÃO PREENCHIDAS AQUI — segunda ocorrência da mesma armadilha
     de calendário, e a mesma união de mecanismos já aplicada no teste de
     analytics acima.

     A tela deriva `from` do primeiro dia do mês corrente (analytics.tsx:213) e
     abre com `to` = hoje. O formulário recusa `from > to` (analytics.tsx:254):
     quando recusa, o submit não roda, o setFilter nunca acontece, o eixo do
     gráfico não aparece — e o clique em "Aplicar filtros" morre com "element
     was detached from the DOM", um erro que parece de flaky e não é. Com o
     fixture em 2026-09 e a máquina rodando em 2026-10, `from`=2026-10-01 >
     `to`=2026-09-30, e o teste morre só por causa do dia em que roda.

     - Borda FINAL: âncora DINÂMICA (`saoPauloDate(new Date())`), a mesma data
       que a tela já usa para `to`. Nunca é literal do passado, então não
       quebra na virada do mês.
     - Borda INICIAL: dia 1 DESSE MESMO mês corrente, coerente com a âncora
       acima. Assim `from <= to` vale sempre, inclusive no dia 1 (fica
       `from == to`, e a validação aceita igualdade).

     Não copiei os literais fixos '2026-09-01'/'2026-09-30' de propósito: eles
     consertam hoje e quebram em novembro. A âncora tem que ser derivada.

     PADRAO (as duas ocorrências agora seguem isto): nenhum teste de e2e depende
     de data fixa em fronteira de mês. Se um terceiro aparecer, é a MESMA
     armadilha — preencha as duas bordas com âncora derivada, não com literal. */
  await page
    .getByLabel('Data inicial da análise')
    .fill(saoPauloDate(new Date()).slice(0, 8) + '01');
  await page.getByLabel('Data final da análise').fill(saoPauloDate(new Date()));
  await page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click();

  const ticks = page.locator('.report-chart .recharts-cartesian-axis-tick-value');
  await expect(ticks.first()).toBeVisible();
  // O piso do produto, o mesmo da linha 648, aplicado ao eixo.
  await expect(ticks).not.toHaveCount(0);
  const sizes = await ticks.evaluateAll((nodes) =>
    nodes.map((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
  );
  expect(
    Math.min(...sizes),
    `tamanho de fonte dos rótulos do eixo: ${Math.min(...sizes)}px`,
  ).toBeGreaterThanOrEqual(12);
});

test('analytics distinguishes missing units and failed data from empty results', async ({
  page,
}) => {
  await enabledProduct(page);
  const report = reportFixture();
  report.metrics = {
    ...emptyMetrics,
    bets: 1,
    settledBets: 1,
    profit: '100.00',
    realProfit: '100.00',
    profitUnits: null,
    missingUnitBets: 1,
  };
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: report }));
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(report.metrics) }),
  );
  await page.route('**/api/v1/reports/options', (route) => route.fulfill({ json: { sports: [] } }));
  let detailAttempts = 0;
  await page.route('**/api/v1/reports/bets?*', (route) => {
    detailAttempts += 1;
    return detailAttempts <= 2
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
  });
  await page.goto('/#analytics');
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();
  await expect(
    page.locator('.report-metrics').getByText('Unidades a conferir', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('O total em reais está completo', { exact: false })).toBeVisible();
  const detailsError = page.getByRole('alert').filter({
    hasText: 'Não foi possível carregar os detalhes do relatório.',
  });
  await expect(detailsError).toBeVisible();
  await expect(detailsError.locator('svg[aria-hidden="true"]')).toBeVisible();
  await detailsError.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(
    page.getByText('Nenhuma aposta corresponde a estes filtros.', { exact: true }),
  ).toBeVisible();
  await expect(detailsError).toHaveCount(0);
  expect(detailAttempts).toBe(3);
});

test('overview analytics errors announce, show an icon and retry main and weekly reports', async ({
  page,
}) => {
  await enabledProduct(page);
  const report = reportFixture();
  const monthStart = `${saoPauloDate(new Date()).slice(0, 7)}-01`;
  let mainAttempts = 0;
  let weeklyAttempts = 0;
  let dashboardAttempts = 0;
  await page.route('**/api/v1/reports?*', async (route) => {
    const from = new URL(route.request().url()).searchParams.get('from');
    if (from === monthStart) {
      mainAttempts += 1;
      if (mainAttempts <= 2) return route.fulfill({ status: 503, json: {} });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return route.fulfill({ json: report });
    }
    weeklyAttempts += 1;
    return weeklyAttempts <= 2
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: report });
  });
  await page.route('**/api/v1/dashboard?*', (route) => {
    dashboardAttempts += 1;
    return route.fulfill({ json: dashboardFixture(report.metrics) });
  });
  await page.goto('/#analytics');

  const mainError = page.getByRole('alert').filter({
    hasText: 'Não foi possível carregar o relatório de análises.',
  });
  await expect(mainError).toBeVisible();
  await expect(page.getByRole('region', { name: 'Resumo carregado' })).toBeVisible();
  await expect(page.getByText('APOSTAS LIQUIDADAS', { exact: true })).toBeVisible();
  await expect(mainError.locator('svg[aria-hidden="true"]')).toBeVisible();
  await mainError.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByText('Carregando relatório de análises…', { exact: true })).toBeVisible();
  await expect(mainError).toHaveCount(0);
  await expect.poll(() => mainAttempts).toBe(3);
  expect(dashboardAttempts).toBe(1);

  const weeklyError = page.getByRole('alert').filter({
    hasText: 'Não foi possível carregar os resultados semanais.',
  });
  await expect(weeklyError).toBeVisible();
  await expect(weeklyError.locator('svg[aria-hidden="true"]')).toBeVisible();
  await weeklyError.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(weeklyError).toHaveCount(0);
  await expect.poll(() => weeklyAttempts).toBe(3);
});

test('analytics dashboard failure leaves the report visible and retries only the dashboard', async ({
  page,
}) => {
  await enabledProduct(page);
  const report = reportFixture();
  const today = saoPauloDate(new Date());
  const monthStart = `${today.slice(0, 7)}-01`;
  report.metrics = {
    ...emptyMetrics,
    bets: 1,
    settledBets: 1,
    profit: '10.00',
    realProfit: '10.00',
    profitUnits: '1.000000',
    knownProfitUnits: '1.000000',
    yieldReal: '10.00',
    hitRateReal: '100.00',
    hitWinsReal: 1,
    hitEligibleReal: 1,
  };
  report.timeline = [{ date: today, metrics: { ...report.metrics } }];
  let mainReportAttempts = 0;
  let dashboardAttempts = 0;
  await page.route('**/api/v1/reports?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('from') === monthStart)
      mainReportAttempts += 1;
    return route.fulfill({ json: report });
  });
  await page.route('**/api/v1/dashboard?*', (route) => {
    dashboardAttempts += 1;
    return dashboardAttempts <= 2
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: dashboardFixture(report.metrics) });
  });
  await page.goto('/#analytics');

  const dashboardError = page.getByRole('alert').filter({
    hasText: 'Não foi possível carregar os indicadores do painel.',
  });
  await expect(dashboardError).toBeVisible();
  await expect(page.getByRole('region', { name: 'Relatório carregado' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Resultados do relatório' })).toContainText(today);
  await dashboardError.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(dashboardError).toHaveCount(0);
  await expect.poll(() => dashboardAttempts).toBe(3);
  expect(mainReportAttempts).toBe(1);
});

test('sports options failure stays visible while more filters are collapsed and recovers', async ({
  page,
}) => {
  await enabledProduct(page);
  const report = reportFixture();
  await page.route('**/api/v1/reports?*', (route) => route.fulfill({ json: report }));
  await page.route('**/api/v1/dashboard?*', (route) =>
    route.fulfill({ json: dashboardFixture(report.metrics) }),
  );
  let optionsAttempts = 0;
  await page.route('**/api/v1/reports/options', (route) => {
    optionsAttempts += 1;
    return optionsAttempts <= 2
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { sports: [{ key: 'sport:futebol', label: 'Futebol' }] } });
  });
  await page.route('**/api/v1/reports/bets?*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }),
  );
  await page.goto('/#analytics');
  await page.getByRole('button', { name: 'Abrir análise detalhada', exact: true }).click();

  const filters = page
    .locator('details.report-definitions')
    .filter({ has: page.getByText('Mais filtros', { exact: true }) });
  await expect(filters).toBeVisible();
  await expect(filters).toHaveJSProperty('open', false);
  const optionsError = page.getByRole('alert').filter({
    hasText: 'Não foi possível carregar as opções de esportes.',
  });
  await expect(optionsError).toBeVisible();
  await optionsError.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(optionsError).toHaveCount(0);
  await expect.poll(() => optionsAttempts).toBe(3);
  await expect(filters).toHaveJSProperty('open', false);
});

test('confirms origin and event date on the canonical draft before importing (R5)', async ({
  page,
}) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.telegramReceivedAt = '2026-09-17T13:00:00Z';
  detail.credits = [
    {
      id: '10000000-0000-4000-8000-000000000009',
      bookmakerId: house,
      amount: '50.00',
      expiresOn: '2026-12-31',
      stakeReturned: false,
    },
  ];
  await importRoutes(page, detail);
  const patches: unknown[] = [];
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
      return route.fulfill({ json: { version: 3 } });
    }
    return route.fulfill({ json: detail });
  });
  await page.goto('/#imports');
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  // Data provisória do recebimento no Telegram, editável — nunca persistida como evento.
  await expect(
    page.getByText('Data provisória (envio no Telegram)', { exact: false }),
  ).toBeVisible();
  await page.getByLabel('Dinheiro real').check();
  await page.getByRole('button', { name: 'Salvar origem e data' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ version: 2, betOrigin: 'real', freebetId: null });
  // Salvar atualiza o registro e fecha o diálogo; reabre para o fluxo de freebet.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /Analista · Bet365/ }).click();
  // G0-20 B2b: o seletor de origem ganhou a opção Híbrida (contém 'freebet'
  // no texto) — o locator precisa ser exato para não casar dois labels.
  await page.getByLabel('Freebet', { exact: true }).check();
  await page.getByLabel('Crédito de freebet').selectOption('10000000-0000-4000-8000-000000000009');
  await page.getByRole('button', { name: 'Salvar origem e data' }).click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toMatchObject({
    betOrigin: 'freebet',
    freebetId: '10000000-0000-4000-8000-000000000009',
  });
});

test('edits the same canonical draft from the Telegram Mini App with validated initData (R5)', async ({
  page,
}) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.telegramReceivedAt = '2026-09-17T13:00:00Z';
  await importRoutes(page, detail);
  let patchHeaders: Record<string, string> = {};
  const patches: unknown[] = [];
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    if (route.request().method() === 'POST') {
      detail.item.version = 4;
      detail.telegramSyncState = 'synced';
      detail.telegramSyncedVersion = 4;
      return route.fulfill({
        json: {
          version: 4,
          betId: '10000000-0000-4000-8000-000000000099',
          betState: 'open',
        },
      });
    }
    if (route.request().method() === 'PATCH') {
      patchHeaders = route.request().headers();
      patches.push(route.request().postDataJSON());
      detail.item.version = 3;
      detail.telegramSyncState = 'synced';
      detail.telegramSyncedVersion = 3;
      return route.fulfill({ json: { version: 3 } });
    }
    return route.fulfill({ json: detail });
  });
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown; miniAppClosed: boolean }).Telegram = {
      WebApp: {
        initData: 'stub-initdata',
        close: () => {
          (window as unknown as { miniAppClosed: boolean }).miniAppClosed = true;
        },
        HapticFeedback: { notificationOccurred: () => undefined },
      },
    };
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await expect(page.getByRole('heading', { name: 'Editar aposta' })).toBeVisible();
  const countryPlaceholder = page
    .getByRole('button', { name: /Selecione o país ou região/ })
    .locator('.mini-placeholder');
  await expect(countryPlaceholder).toBeVisible();
  const placeholderStyles = await countryPlaceholder.evaluate((element) => {
    const trigger = element.closest('.mini-picker-trigger');
    if (!trigger) throw new Error('Mini App picker trigger missing');
    return {
      color: getComputedStyle(element).color,
      background: getComputedStyle(trigger).backgroundColor,
    };
  });
  expect(
    contrastRatio(placeholderStyles.color, placeholderStyles.background),
  ).toBeGreaterThanOrEqual(4.5);
  const segmentedHeights = await page
    .locator('.mini-segmented label')
    .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
  expect(segmentedHeights.length).toBeGreaterThan(0);
  expect(segmentedHeights.every((height) => height >= 44)).toBe(true);
  await page.getByRole('button', { name: /Futebol/ }).click();
  await page
    .getByRole('dialog', { name: 'Esporte' })
    .getByRole('option', { name: 'Basquete', exact: true })
    .click();
  await expect(page.getByLabel('Simples')).toBeVisible();
  await expect(page.getByLabel('Múltipla')).toBeVisible();
  await expect(page.getByLabel('BetBuild')).toBeVisible();
  await expect(page.getByText('Detectar automaticamente', { exact: true })).toHaveCount(0);
  await page.getByText('Híbrida', { exact: true }).click();
  await expect(page.getByRole('button', { name: /Selecione o crédito/ })).toBeVisible();
  await page.getByText('Dinheiro real', { exact: true }).click();
  await page.getByRole('button', { name: 'Salvar e confirmar aposta' }).click();
  await expect(page.getByRole('heading', { name: 'Alterações salvas' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean((window as unknown as { miniAppClosed?: boolean }).miniAppClosed),
      ),
    )
    .toBe(true);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ version: 2, betOrigin: 'real', sport: 'Basquete' });
  // O Mini App autentica pelo initData validado no servidor; nada de IDs no payload.
  expect(patchHeaders['x-telegram-init-data']).toBe('stub-initdata');
});

test('closes the Mini App after saving without waiting for Telegram sync', async ({ page }) => {
  await enabledProduct(page);
  const detail = importFixture();
  await importRoutes(page, detail);
  await page.route(`**/api/v1/imports/${importId}**`, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        json: {
          version: 3,
          betId: '10000000-0000-4000-8000-000000000099',
          betState: 'open',
        },
      });
    }
    if (route.request().method() === 'PATCH') {
      detail.item.version = 3;
      detail.telegramSyncState = 'failed';
      return route.fulfill({ json: { version: 3 } });
    }
    return route.fulfill({ json: detail });
  });
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown; miniAppClosed: boolean }).Telegram = {
      WebApp: {
        initData: 'stub-initdata',
        close: () => {
          (window as unknown as { miniAppClosed: boolean }).miniAppClosed = true;
        },
      },
    };
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await page.getByText('Dinheiro real', { exact: true }).click();
  await page.getByRole('button', { name: 'Salvar e confirmar aposta' }).click();
  await expect(page.getByRole('heading', { name: 'Alterações salvas' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean((window as unknown as { miniAppClosed?: boolean }).miniAppClosed),
      ),
    )
    .toBe(true);
});

test('saves an incomplete Telegram draft without sending a confirmation', async ({ page }) => {
  await enabledProduct(page);
  const detail = importFixture();
  const patches: unknown[] = [];
  let confirmations = 0;
  await importRoutes(page, detail);
  await page.route(`**/api/v1/imports/${importId}`, (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
      detail.item.version = 3;
      return route.fulfill({ json: { version: 3 } });
    }
    return route.fulfill({ json: detail });
  });
  await page.route(`**/api/v1/imports/${importId}/confirm`, (route) => {
    confirmations += 1;
    return route.fulfill({ status: 500, json: {} });
  });
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  await page.goto(`/miniapp#miniapp?import=${importId}`);
  await page.getByText('Dinheiro real', { exact: true }).click();
  await page.getByLabel('Valor apostado (R$)', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByRole('heading', { name: 'Alterações salvas' })).toBeVisible();
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ version: 2, betOrigin: 'real', stake: null });
  expect(confirmations).toBe(0);
});

test('opens the status section from the Telegram button and liquidates for real (R7)', async ({
  page,
}) => {
  await enabledProduct(page);
  const detail = importFixture();
  detail.item.state = 'imported';
  detail.item.betId = betId;
  detail.bet = {
    id: betId,
    state: 'open',
    completionState: 'complete',
    stake: '25.50',
    odds: '2.1000',
    remaining: '25.50',
    bookmakerId: house,
    bookmakerName: 'Bet365',
    tipsterId: null,
    tipsterName: null,
    freebetId: null,
    selections: [
      {
        id: '10000000-0000-4000-8000-00000000000a',
        event: 'Aurora × Central',
        market: 'Gols',
        selection: 'Mais de 2,5',
        eventAt: null,
        dateStatus: 'pending',
      },
    ],
  };
  await importRoutes(page, detail);
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  const posts: { body: unknown; headers: Record<string, string> }[] = [];
  await page.route(`**/api/v1/imports/${importId}/status`, (route) => {
    posts.push({ body: route.request().postDataJSON(), headers: route.request().headers() });
    return route.fulfill({ json: { version: 2, betState: 'settled' } });
  });
  await page.goto(`/#miniapp?import=${importId}&section=status`);
  await expect(page.getByRole('heading', { name: 'Alterar status' })).toBeVisible();
  await expect(page.getByText('Estado atual:', { exact: false })).toContainText('Odd 2,10');
  await page.getByLabel(/Ganhou/).check();
  await page.getByRole('button', { name: 'Continuar' }).click();
  // Confirmação explícita antes da gravação (dois passos).
  await page.getByRole('button', { name: 'Confirmar liquidação' }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]!.body).toMatchObject({ version: 2, action: 'win' });
  expect(posts[0]!.headers['x-telegram-init-data']).toBe('stub-initdata');
  await expect(page.getByText('Liquidação registrada', { exact: false })).toBeVisible();
});

test('opens the bookmaker section and never keeps an incompatible credit silently (R7)', async ({
  page,
}) => {
  await enabledProduct(page);
  const superbet = '10000000-0000-4000-8000-000000000002';
  const detail = importFixture();
  detail.bookmakers = [
    { id: house, name: 'Bet365' },
    { id: superbet, name: 'Superbet' },
  ];
  detail.betOrigin = 'freebet';
  detail.freebetId = '10000000-0000-4000-8000-000000000009';
  detail.credits = [
    {
      id: '10000000-0000-4000-8000-000000000009',
      bookmakerId: house,
      amount: '25.50',
      expiresOn: '2026-12-31',
      stakeReturned: false,
    },
  ];
  await importRoutes(page, detail);
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  const patches: unknown[] = [];
  // R8: a seção grava pela ROTA canônica (rascunho ou aposta importada).
  await page.route(`**/api/v1/imports/${importId}/bookmaker`, (route) => {
    patches.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        version: 2,
        betState: null,
        bookmakerId: superbet,
        bookmakerName: 'Superbet',
        freebetCleared: true,
      },
    });
  });
  await page.route(`**/api/v1/imports/${importId}`, (route) => route.fulfill({ json: detail }));
  await page.goto(`/#miniapp?import=${importId}&section=bookmaker`);
  await expect(page.getByRole('heading', { name: 'Alterar casa' })).toBeVisible();
  await page.getByLabel('Nova casa').selectOption(superbet);
  await page.getByRole('button', { name: 'Salvar casa' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ version: 2, bookmakerId: superbet });
  await expect(page.getByText('não é compatível', { exact: false })).toBeVisible();
});

test('opens an existing hybrid bet in the full editor and preserves it when saved unchanged', async ({
  page,
}) => {
  await enabledProduct(page);
  const credit = '10000000-0000-4000-8000-000000000009';
  const detail = importFixture();
  detail.item.state = 'imported';
  detail.item.betId = betId;
  detail.betOrigin = 'hibrida';
  detail.freebetId = credit;
  detail.bet = {
    id: betId,
    state: 'open',
    completionState: 'complete',
    stake: '60.00',
    odds: '2.0000',
    remaining: '60.00',
    bookmakerId: house,
    bookmakerName: 'Bet365',
    tipsterId: null,
    tipsterName: null,
    freebetId: credit,
    freebetAmount: '40.00',
    selections: [
      {
        id: '10000000-0000-4000-8000-00000000000a',
        event: 'Aurora × Central',
        market: 'Gols',
        selection: 'Mais de 2,5',
        eventAt: null,
        dateStatus: 'pending',
      },
    ],
  };
  detail.credits = [
    {
      id: credit,
      bookmakerId: house,
      amount: '40.00',
      expiresOn: '2026-12-31',
      stakeReturned: false,
    },
  ];
  await importRoutes(page, detail);
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: {
        initData: 'stub-initdata',
        close: () => undefined,
        HapticFeedback: { notificationOccurred: () => undefined },
      },
    };
  });
  const patches: unknown[] = [];
  await page.route(`**/api/v1/imports/${importId}`, (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
      return route.fulfill({ json: { version: 3 } });
    }
    if (route.request().method() === 'POST') {
      return route.fulfill({
        json: { version: 4, betId, betState: 'open' },
      });
    }
    return route.fulfill({ json: detail });
  });
  await page.route(`**/api/v1/imports/${importId}/credits*`, (route) =>
    route.fulfill({ json: { credits: detail.credits } }),
  );
  await page.goto(`/#miniapp?import=${importId}`);
  await expect(page.getByLabel('Híbrida', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Valor em dinheiro real (R$)', { exact: true })).toHaveValue(
    '60.00',
  );
  await expect(page.getByLabel('Odd', { exact: true })).toHaveValue('2.0000');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({
    betOrigin: 'hibrida',
    freebetId: credit,
    stake: '60.00',
    odds: '2.0000',
  });
});

test('the Mini App explains how to open it when Telegram is unavailable (R5)', async ({ page }) => {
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
  await page.goto('/#miniapp?import=10000000-0000-4000-8000-000000000005');
  await expect(page.getByText('Abra esta tela pelo Telegram', { exact: false })).toBeVisible();
});

test('owner panel footer shows the stamped release version', async ({ page }) => {
  await enabledProduct(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Painel', exact: true })).toBeVisible();
  await expect(page.locator('.product-footer')).toContainText('v0.1.0-beta.1');
});

test('freebet house change loads credits for the DESTINATION house and saves atomically (R9)', async ({
  page,
}) => {
  await enabledProduct(page);
  const superbet = '10000000-0000-4000-8000-000000000002';
  const bet365Credit = '10000000-0000-4000-8000-000000000009';
  const superbetCredit = '20000000-0000-4000-8000-0000000000aa';
  const detail = importFixture();
  detail.bookmakers = [
    { id: house, name: 'Bet365' },
    { id: superbet, name: 'Superbet' },
  ];
  detail.betOrigin = 'freebet';
  // Lista antiga VAZIA de propósito: a UI não pode reutilizá-la.
  detail.credits = [];
  detail.bet = {
    id: '30000000-0000-4000-8000-0000000000b1',
    state: 'open',
    completionState: 'complete',
    stake: '100.00',
    odds: '2.0000',
    remaining: '100.00',
    bookmakerId: house,
    bookmakerName: 'Bet365',
    tipsterId: null,
    tipsterName: null,
    freebetId: bet365Credit,
    selections: [
      {
        id: '30000000-0000-4000-8000-0000000000c1',
        event: 'Aurora × Central',
        market: 'Gols',
        selection: 'Mais de 2,5',
        eventAt: null,
        dateStatus: 'pending',
      },
    ],
  };
  await importRoutes(page, detail);
  await page.addInitScript(() => {
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'stub-initdata' },
    };
  });
  const creditCalls: string[] = [];
  await page.route(`**/api/v1/imports/${importId}/credits*`, (route) => {
    const bookmakerId = new URL(route.request().url()).searchParams.get('bookmakerId');
    creditCalls.push(String(bookmakerId));
    return route.fulfill({
      json: {
        credits:
          bookmakerId === superbet
            ? [
                {
                  id: superbetCredit,
                  bookmakerId: superbet,
                  amount: '100.00',
                  expiresOn: '2026-12-31',
                  stakeReturned: false,
                },
              ]
            : [],
      },
    });
  });
  const posts: unknown[] = [];
  await page.route(`**/api/v1/imports/${importId}/bookmaker`, (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        version: 3,
        betState: 'open',
        bookmakerId: superbet,
        bookmakerName: 'Superbet',
        freebetCleared: false,
      },
    });
  });
  await page.route(`**/api/v1/imports/${importId}`, (route) => route.fulfill({ json: detail }));
  await page.goto(`/#miniapp?import=${importId}&section=bookmaker`);
  await expect(page.getByRole('heading', { name: 'Alterar casa' })).toBeVisible();
  await expect(page.getByText('aposta registrada', { exact: false })).toBeVisible();
  // Escolhe a NOVA casa: os créditos carregam DA CASA DE DESTINO.
  // (regex ancorada: o nome do <select> concatena as opções; o label do
  // crédito contém "nova casa" no meio — só a âncora ^Nova casa o separa.)
  await page.getByLabel(/^Nova casa/).selectOption(superbet);
  // A MONTAGEM da seção já pede créditos da casa atual (BookmakerSection
  // dispara o efeito ao abrir), então `creditCalls.length > 0` nasce verdadeiro
  // e o poll antigo voltava antes da requisição da casa de DESTINO — o
  // `.at(-1)` lia a chamada antiga e a casa errada "vence". Aqui a espera é
  // pela PROPRIA afirmação: a última chamada tem que ser a da nova casa.
  await expect.poll(() => creditCalls.at(-1)).toBe(superbet);
  const creditSelect = page.getByLabel(/^Crédito de freebet para a nova casa/);
  await expect(creditSelect).toBeVisible();
  // Sem crédito escolhido, a confirmação fica DESABILITADA.
  const save = page.getByRole('button', { name: 'Salvar casa' });
  await expect(save).toBeDisabled();
  await creditSelect.selectOption(superbetCredit);
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ bookmakerId: superbet, freebetId: superbetCredit });
  await expect(page.getByText('Casa salva: Superbet', { exact: false })).toBeVisible();
});

// STK-G0-23-R2 — a revisão do Codex mostrou que `save()` mandava o PATCH com a
// versão capturada quando o PLANO foi montado, ignorando a versão devolvida
// pelo último comando canônico. Como cada comando canônico incrementa a versão
// da inbox, o PATCH chegava obsoleto e o servidor recusava por
// VERSION_CONFLICT — o salvamento ficava parcial. Os testes abaixo clicam o
// formulário REAL (desktop e mobile), não as rotas isoladas.
test.describe('STK-G0-23-R2 versao encadeada no salvamento completo', () => {
  const superbet = '10000000-0000-4000-8000-000000000002';
  const creditId = '10000000-0000-4000-8000-000000000009';
  const selectionId = '10000000-0000-4000-8000-00000000000a';
  // 18:00Z é 15:00 em São Paulo — o formulário abre com data e hora preenchidas.
  const eventAt = '2026-09-20T18:00:00.000Z';
  const openDate = '2026-09-20';
  const changedDate = '2026-09-21';

  // Aposta CONFIRMADA (complete) vinculada, com casa e crédito disponíveis.
  function confirmedEditor(): ImportDetail {
    const detail = importFixture();
    detail.item.state = 'imported';
    detail.item.betId = betId;
    detail.item.version = 2;
    detail.bookmakers = [
      { id: house, name: 'Bet365' },
      { id: superbet, name: 'Superbet' },
    ];
    detail.betOrigin = 'real';
    detail.freebetId = null;
    detail.credits = [
      {
        id: creditId,
        bookmakerId: house,
        amount: '60.00',
        expiresOn: '2026-12-31',
        stakeReturned: false,
      },
    ];
    detail.bet = {
      id: betId,
      state: 'open',
      completionState: 'complete',
      stake: '60.00',
      odds: '2.0000',
      remaining: '60.00',
      bookmakerId: house,
      bookmakerName: 'Bet365',
      tipsterId: null,
      tipsterName: null,
      freebetId: null,
      freebetAmount: null,
      selections: [
        {
          id: selectionId,
          event: 'Aurora × Central',
          market: 'Gols',
          selection: 'Mais de 2,5',
          eventAt,
          dateStatus: 'confirmed',
        },
      ],
    };
    return detail;
  }

  type Call = Record<string, unknown>;
  type Script = {
    afterBookmaker?: number;
    afterOrigin?: number;
    afterEvent?: number;
    // Versão devolvida pelo PATCH por tentativa. -1 simula 500 e -2 simula 409.
    patchResponses?: number[];
  };

  // Todo comando canônico devolve a versão NOVA da inbox — é isso que o PATCH
  // precisa reutilizar. `enabledProduct`/`importRoutes` cobrem a navegação.
  async function editorRoutes(page: Page, detail: ImportDetail, script: Script) {
    const calls = {
      bookmaker: [] as Call[],
      origin: [] as Call[],
      event: [] as Call[],
      patches: [] as Call[],
      confirm: [] as Call[],
    };
    let patchAttempts = 0;
    await enabledProduct(page);
    await importRoutes(page, detail);
    await page.addInitScript(() => {
      (window as unknown as { Telegram: unknown }).Telegram = {
        WebApp: {
          initData: 'stub-initdata',
          close: () => undefined,
          HapticFeedback: { notificationOccurred: () => undefined },
        },
      };
    });
    await page.route(`**/api/v1/imports/${importId}/credits*`, (route) =>
      route.fulfill({ json: { credits: detail.credits } }),
    );
    if (script.afterBookmaker !== undefined) {
      const version = script.afterBookmaker;
      await page.route(`**/api/v1/imports/${importId}/bookmaker`, (route) => {
        calls.bookmaker.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            version,
            betState: 'open',
            bookmakerId: superbet,
            bookmakerName: 'Superbet',
            freebetCleared: false,
          },
        });
      });
    }
    if (script.afterOrigin !== undefined) {
      const version = script.afterOrigin;
      await page.route(`**/api/v1/imports/${importId}/origin`, (route) => {
        calls.origin.push(route.request().postDataJSON());
        return route.fulfill({
          json: { version, betState: 'open', kind: 'freebet', freebetCleared: false },
        });
      });
    }
    if (script.afterEvent !== undefined) {
      const version = script.afterEvent;
      await page.route(`**/api/v1/imports/${importId}/event`, (route) => {
        calls.event.push(route.request().postDataJSON());
        return route.fulfill({ json: { version, betState: 'open' } });
      });
    }
    await page.route(`**/api/v1/imports/${importId}/confirm`, (route) => {
      calls.confirm.push(route.request().postDataJSON());
      return route.fulfill({ json: { version: 9, betId, betState: 'open' } });
    });
    // Registrada DEPOIS de importRoutes de propósito: em Playwright a última
    // rota registrada vence, então este PATCH não é engolido pelo GET do fixture.
    await page.route(`**/api/v1/imports/${importId}`, (route) => {
      if (route.request().method() !== 'PATCH') return route.fulfill({ json: detail });
      calls.patches.push(route.request().postDataJSON());
      const responses = script.patchResponses ?? [9];
      const next = responses[Math.min(patchAttempts, responses.length - 1)]!;
      patchAttempts += 1;
      if (next === -1)
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Não foi possível concluir a solicitação.',
              requestId: '00000000-0000-4000-8000-00000000ffff',
            },
          },
        });
      if (next === -2)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'VERSION_CONFLICT',
              message:
                'Os dados foram atualizados em outra operação. Recarregue e confira antes de tentar novamente.',
              requestId: '00000000-0000-4000-8000-00000000fffe',
            },
          },
        });
      return route.fulfill({
        json: { version: next, freebetCleared: false, automaticPolicy: 'absent' },
      });
    });
    return calls;
  }

  const saveButton = (page: Page) => page.getByRole('button', { name: 'Salvar alterações' });

  test('troca de casa: o PATCH usa a versao devolvida pelo comando canonico', async ({ page }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, { afterBookmaker: 3, patchResponses: [5] });
    await page.goto(`/#miniapp?import=${importId}`);
    await expect(page.getByLabel('Casa de aposta', { exact: true })).toHaveValue(house);
    await page.getByLabel('Casa de aposta', { exact: true }).selectOption(superbet);
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(1);
    // O comando canônico recebe a versão do detalhe e devolve a versão nova.
    expect(calls.bookmaker[0]).toMatchObject({ version: 2, bookmakerId: superbet });
    // O PATCH precisa usar a versão DEVOLVIDA (3) — a do plano era 2.
    expect(calls.patches[0]!.version).toBe(3);
    await expect(page.locator('.mini-save-error')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Alterações salvas' })).toBeVisible();
    expect(calls.confirm).toHaveLength(0);
  });

  test('troca de origem/credito: o PATCH usa a versao devolvida pelo comando canonico', async ({
    page,
  }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, { afterOrigin: 3, patchResponses: [5] });
    await page.goto(`/#miniapp?import=${importId}`);
    await page.getByLabel('Freebet', { exact: true }).click({ force: true });
    await expect(page.getByLabel('Freebet', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: /Selecione o crédito/ }).click();
    await page.getByRole('option', { name: /Aposta grátis/ }).click();
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(1);
    expect(calls.origin[0]).toMatchObject({ version: 2, kind: 'freebet', freebetId: creditId });
    expect(calls.patches[0]!.version).toBe(3);
    await expect(page.locator('.mini-save-error')).toHaveCount(0);
  });

  test('troca de data: o PATCH usa a versao devolvida pelo comando canonico', async ({ page }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, { afterEvent: 3, patchResponses: [5] });
    await page.goto(`/#miniapp?import=${importId}`);
    const date = page.getByLabel('Data do jogo', { exact: true });
    await expect(date).toHaveValue(openDate);
    await date.fill(changedDate);
    await page.getByLabel('Hora', { exact: true }).selectOption('18');
    await page.getByLabel('Minuto', { exact: true }).selectOption('37');
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(1);
    expect(calls.event[0]).toMatchObject({
      version: 2,
      selectionId,
      eventAt: `${changedDate}T21:37:00.000Z`,
    });
    expect(calls.patches[0]!.version).toBe(3);
    await expect(page.locator('.mini-save-error')).toHaveCount(0);
  });

  test('duas alteracoes canonicas no mesmo salvamento encadeiam as versoes ate o PATCH', async ({
    page,
  }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, {
      afterBookmaker: 3,
      afterEvent: 4,
      patchResponses: [5],
    });
    await page.goto(`/#miniapp?import=${importId}`);
    await page.getByLabel('Casa de aposta', { exact: true }).selectOption(superbet);
    await page.getByLabel('Data do jogo', { exact: true }).fill(changedDate);
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(1);
    expect(calls.bookmaker[0]).toMatchObject({ version: 2 });
    // A segunda operação recebe a versão que a primeira devolveu.
    expect(calls.event[0]).toMatchObject({ version: 3 });
    // E o PATCH recebe a versão da ÚLTIMA operação — não a do plano.
    expect(calls.patches[0]!.version).toBe(4);
    await expect(page.locator('.mini-save-error')).toHaveCount(0);
  });

  test('falha apos o primeiro comando: alteracao parcial, Mini App aberto e retry sem duplicar', async ({
    page,
  }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, {
      afterBookmaker: 3,
      patchResponses: [-1, 5],
    });
    await page.goto(`/#miniapp?import=${importId}`);
    await page.getByLabel('Casa de aposta', { exact: true }).selectOption(superbet);
    await saveButton(page).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Alteração parcial');
    await expect(alert).toContainText('Salvo: casa');
    await expect(alert).toContainText('Não aplicado');
    // Nada de sucesso falso e o Mini App continua utilizável.
    await expect(page.getByText('Alterações salvas')).toHaveCount(0);
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(2);
    // O comando já persistido NÃO é repetido...
    expect(calls.bookmaker.length).toBe(1);
    // ...e o retry usa a versão alcançada, não a original.
    expect(calls.patches[1]!.version).toBe(3);
    await expect(page.locator('.mini-save-error')).toHaveCount(0);
  });

  test('versao concorrente obsoleta: recusa honesta, sem sobrescrever e sem falso sucesso', async ({
    page,
  }) => {
    const detail = confirmedEditor();
    const calls = await editorRoutes(page, detail, { afterBookmaker: 3, patchResponses: [-2] });
    await page.goto(`/#miniapp?import=${importId}`);
    await page.getByLabel('Casa de aposta', { exact: true }).selectOption(superbet);
    await saveButton(page).click();
    await expect.poll(() => calls.patches.length).toBe(1);
    expect(calls.patches[0]!.version).toBe(3);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(
      'Os dados foram atualizados em outra operação. Recarregue e confira antes de tentar novamente.',
    );
    await expect(alert).toContainText('Salvo: casa');
    await expect(page.getByText('Alterações salvas')).toHaveCount(0);
  });
});

test('O diretório agrupa as páginas, respeita o modo e busca sem acentos', async ({
  page,
  isMobile,
}) => {
  await enabledProduct(page);
  await page.goto('/#overview');
  await page.getByRole('button', { name: 'Tema claro' }).click();
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const more = page.getByRole('button', { name: 'Buscar páginas' });
  await expect(more).toBeInViewport({ ratio: 0.98 });
  await more.click();
  const menu = page.getByRole('dialog', { name: 'Buscar páginas' });
  await expect(menu.locator('a[aria-current=page]')).toHaveText(/Painel/);
  await expect(menu.getByText('Laboratório de teste')).toHaveCount(0);
  const hrefs = await menu
    .getByRole('link')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href')));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  expect(hrefs.length).toBeGreaterThan(25);
  await test.info().attach('mais-claro', {
    body: await menu.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  });
  expect(await menu.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const search = menu.getByLabel('Filtrar páginas');
  await search.fill('zzzzzzzzz');
  await expect(menu.getByText('Nenhuma página encontrada')).toBeVisible();
  await menu.getByRole('button', { name: 'Limpar' }).click();
  await expect(search).toBeFocused();
  await search.fill('conciliacao');
  await expect(menu.getByRole('link')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(/#central\/conciliacao$/);
  await expect(menu).toHaveCount(0);
  await page.getByRole('button', { name: 'Minha conta' }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Sair da conta' }),
  ).toBeVisible();
});
