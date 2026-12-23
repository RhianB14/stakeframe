import { expectTableFits } from './table-layout.js';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { riskBook } from '../../packages/db/src/trial-risk.js';
import { trialReplay } from '../../packages/db/src/trial-replay.js';
import { specialtiesFixture } from './specialties-fixture.js';
import { enabledProduct } from './product-fixtures.js';

async function trialFixture(
  page: Page,
  audit = false,
  now = Date.now(),
  incorrectNet = false,
  recovery = false,
  reentry = false,
) {
  let reviewed: number | null = null;
  if (audit)
    await page.route(
      '**/api/v1/polymarket/telegram-receipts/' + 'a'.repeat(64) + '/review',
      (r) => {
        reviewed = Date.now();
        return r.fulfill({ json: { reviewed: true } });
      },
    );
  const a = '0x' + '1'.repeat(40),
    b = '0x' + '2'.repeat(40);
  const btc = 'Bitcoin · 5 min';
  await enabledProduct(page);
  await page.route('**/api/v1/polymarket/paper-state', (r) =>
    r.fulfill({
      json: {
        revision: 1,
        executor: { lastSeenAt: new Date(now).toISOString() },
        state: {
          startedAt: now - 2500000,
          settings: { paperCapital: 1000, paperUniverse: 2, maxOdd: 3.5, maxOddDrop: 0.15 },
          entries: [],
          real: { requestedAt: null, entries: [] },
        },
      },
    }),
  );
  const trader = {
    wallet: a,
    name: 'Esporte Clube',
    cash: 999.8,
    net: 4.9,
    cost: 5.1,
    fees: 0.1,
    open: 0,
    closed: 1,
    wins: 1,
    losses: 0,
    btc: 1,
    invested: 5,
    oddsSum: 2,
    exposure: 0,
  };
  const football = {
    ...trader,
    category: 'Futebol',
    open: 1,
    closed: 0,
    wins: 0,
    net: 0,
    cost: 0,
    btc: 0,
    exposure: 5.1,
  };
  const picks = [
    {
      wallet: a,
      token: '123',
      category: btc,
      ...(reentry ? { cycle: 2, previousSettled: now - 410000 } : {}),
      market: 'Bitcoin Up or Down',
      side: 'Up',
      at: now - 380000,
      signal: now - 397000,
      stake: 5,
      entryFee: 0.1,
      fees: 0.1,
      odd: 2,
      price: 0.5,
      settled: now - 200000,
      received: 10,
      pnl: 4.9,
      reason: 'Resultado oficial',
      name: trader.name,
    },
  ];
  const roster = [
    {
      wallet: a,
      name: trader.name,
      groups: ['global', 'favoritos'],
      ...(recovery
        ? { recovery: { signals: 3, entered: 1, skipped: 2, repeated: 0, queued: 0 } }
        : {}),
    },
    { wallet: b, name: 'Outro perfil', groups: ['recomendacoes'] },
  ];
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/polymarket/') && r.method() !== 'GET') requests.push(r.method());
  });
  await page.route('**/api/v1/polymarket/paper-trial*', (r) => {
    const params = new URL(r.request().url()).searchParams;
    requests.push(r.request().method());
    const cat = params.get('category'),
      w = params.get('wallet'),
      empty = w === b;
    if (params.get('pairing') === '1') {
      const filtered = empty || (cat && cat !== btc) ? [] : picks;
      return r.fulfill({
        json: {
          pairing: {
            wallet: w,
            category: cat,
            from: params.get('pairFrom'),
            to: params.get('pairTo'),
            asOf: new Date(now).toISOString(),
            limited: false,
          },
          latest: filtered,
          matched: filtered.length,
          results: [],
          queued: 0,
          seen: null,
          total: 2,
          gaps: 0,
          started: new Date(now - 2500000).toISOString(),
        },
      });
    }
    const replay = trialReplay(now - 24 * 3600000, now, 1000, params.get('compare') ?? undefined);
    replay.push({
      ...picks[0]!,
      round: now - 410000,
      lab: {
        seen: now - 390000,
        attempts: 1,
        quotes: [],
        credits: [],
        minOdd: 1.2,
        maxOdd: 3.5,
        drop: 0.15,
      },
    });
    const book = riskBook(now);
    // Like the other browser fixtures this is the wire response, independent of
    // any workspace package build. Unit and PostgreSQL tests exercise the engine.
    const blocked = params.get('caps') === '4,0,0,0,0,0,0,0,0';
    const limits = {
      name: 'limits',
      members: null,
      membersActive: blocked ? 0 : 1,
      entries: blocked ? 0 : 1,
      closed: blocked ? 0 : 1,
      net: blocked ? 0 : 4.9,
      cost: blocked ? 0 : 5.1,
      fees: blocked ? 0 : 0.1,
      cash: blocked ? 1000 : 1004.9,
      peak: blocked ? 0 : 5.1,
      drawdown: 0,
      rejectedCash: 0,
      rejectedBook: 0,
      blocked: Number(blocked),
      missing: 0,
      causes: [Number(blocked), 0, 0, 0, 0, 0, 0, 0, 0],
    };
    const sample = { ...picks[0]!, slug: 'btc-updown-5m-1797000000', round: now - 410000 };
    const fixed = params.has('freeze')
      ? {
          windowGaps: 0,
          group: {
            start: now - 8 * 86400000,
            cut: now - 86400000,
            captured: now - 86400000,
            version: 1,
            gaps: 0,
            roster: 2,
            rosterId: 'test',
            origins: roster,
            old: [b, a],
            selected: [a],
            specialists: [],
            rules: {
              paperCapital: 1000,
              stake: 5,
              minOdd: 1.2,
              maxOdd: 3.5,
              maxOddDrop: 0.15,
              autoSell999: 1,
              minExitPrice: 0,
              maxExposure: 0,
              maxOpen: 0,
            },
          },
          forward: [
            {
              wallet: a,
              name: trader.name,
              old: 2,
              rank: 1,
              entries: 1,
              closed: 1,
              net: 4.9,
              cost: 5.1,
            },
            {
              wallet: b,
              name: 'Sem entradas',
              old: 1,
              rank: 0,
              entries: 0,
              closed: 0,
              net: 0,
              cost: 0,
            },
          ],
          scenarios: ['top20', 'previous'].map((name, i) => ({
            ...limits,
            name,
            members: i + 1,
            reconciliation: {
              active: [a],
              checked: incorrectNet && !i ? 0 : 1,
              incomplete: 0,
              divergent: incorrectNet && !i ? 1 : 0,
              flagged: incorrectNet && !i ? [a] : [],
              differences: incorrectNet && !i ? ['cash', 'net'] : [],
              expected: {
                cash: incorrectNet && !i ? 1003.9 : 1004.9,
                net: incorrectNet && !i ? 3.9 : 4.9,
                fees: 0.1,
                cost: 5.1,
                committed: 0,
              },
            },
            audit: {
              considered: 1,
              withoutBook: 0,
              unverifiedEntries: 0,
              committed: 0,
              skippedCost: 0,
              skippedClosed: 0,
              skippedNet: 0,
              withoutBestEvent: 0,
            },
          })),
        }
      : {};
    book.push(sample);
    return r.fulfill({
      json: {
        ...(params.has('health') && {
          health: {
            now,
            active: true,
            feed: now - 1000,
            observedSince: now - 500000,
            diagnostics: {
              from: now - 3600000,
              skipped: 20,
              data: 3,
              unmatched: 1,
              failedReads: 1,
              coverage: 1,
              conflict: 0,
              impacted: 2,
              profiles: [
                {
                  wallet: a,
                  name: 'Esporte Clube',
                  decided: 10,
                  data: 1,
                  conflict: 0,
                  coverage: 1,
                  waiting: 2,
                  recovered: 1,
                },
              ],
              recovered: 6,
              waiting: 1,
              clutchSample: now - 3200,
              clutchCycle: now - 1500,
              examples: [
                {
                  at: now - 30000,
                  wallet: a,
                  name: 'Esporte Clube',
                  market: 'Mandante x visitante',
                  side: 'Sim',
                  reason: 'Dados do mercado indisponíveis · tentativas esgotadas',
                  marketRead: 'unmatched',
                  attempts: 4,
                },
              ],
            },
            recoveryDay: {
              from: now - 86400000,
              cycles: 305,
              incomplete: 4,
              failed: 0,
              repaired: 2,
              unresolved: 1,
              retries: 1,
            },
            last: {
              at: now,
              ms: 740,
              pages: 3,
              report: false,
              books: 0,
              metadata: 0,
              outcome: 'ok',
            },
            incidents: [
              {
                at: now - 45000,
                ms: 1560,
                pages: 18,
                report: false,
                books: 0,
                metadata: 0,
                outcome: 'pagination',
              },
            ],
            infrastructure: { cpu: 21.3, ram: 57, disk: 44.2, backup: 'running' },
            hour: {
              cycles: 84,
              partial: 1,
              failed: 0,
              feeds: 0,
              cursors: 0,
              pagination: 1,
              books: 0,
              metadata: 0,
              reports: 0,
              median: 700,
              p95: 1500,
              normal: 1400,
              during: 1700,
              normalCount: 75,
              duringCount: 9,
              normalFailures: 0,
              duringFailures: 1,
              slow: 2,
              peakCpu: 67.9,
              peakRam: 71,
            },
            recent: {
              signals: 12,
              entered: 4,
              skipped: 6,
              waiting: 1,
              repeated: 1,
              entries: 4,
              queue: 2,
              oldest: now - 35000,
              open: 5,
              priced: 4,
              median: 2200,
              p95: 5600,
            },
            delivery: [{ state: 'unconfirmed', kind: 'entry', count: 1, latest: now }],
            windows: [{ state: 'unconfirmed', kind: 'entry', part: 2, at: now }],
            ...(audit && {
              batches: [
                {
                  at: now,
                  kind: 'entry',
                  incomplete: false,
                  audit: {
                    id: 'A127BCDF9012',
                    parts: 2,
                    from: now - 300000,
                    entries: 15,
                    stake: 75,
                    fees: 1.45,
                    closed: 0,
                    net: 0,
                    cost: 0,
                    open: 5,
                    eventNet: null,
                    eventCount: null,
                    differences: [],
                  },
                  items: [
                    { part: 1, state: 'sent', key: '', reviewed: null },
                    { part: 2, state: 'unconfirmed', key: 'a'.repeat(64), reviewed },
                  ],
                },
                {
                  at: now - 3600000,
                  kind: 'hourly',
                  incomplete: false,
                  audit: {
                    id: 'A127BCDF9013',
                    parts: 1,
                    from: now - 7200000,
                    entries: 27,
                    stake: 135,
                    fees: 2.5,
                    closed: 23,
                    net: 20,
                    cost: 116,
                    open: 4,
                    eventNet: 10,
                    eventCount: 15,
                    differences: ['Taxas'],
                  },
                  items: [{ part: 1, state: 'sent', key: '', reviewed: null }],
                },
              ],
            }),
          },
        }),
        ...(params.has('specialties') && { specialties: specialtiesFixture(params, now) }),
        ...(params.has('validation') && {
          validation: {
            start: now - 86400000,
            now,
            cut: now,
            scope: cat ?? '',
            categories: [btc],
            dates:
              now >= Date.parse('2026-12-21T03:00:00Z')
                ? ['2026-12-21', '2026-12-14']
                : ['2026-12-14'],
            queued: 1,
            scopeQueued: 1,
            queueStake: 5,
            oldest: now - 1000,
            feed: now - 2000,
            recent: 2,
            windows: [],
            health: [{ kind: 'hourly', state: 'sent', count: 1, latest: now }],
            drift: false,
            ...book.finish(),
            scenarios: [limits],
            forward: [],
            excluded: 0,
            ...fixed,
          },
        }),
        ...(params.has('lab') && {
          experiment: {
            ...replay.finish(),
            categories: [btc],
            gaps: 0,
            signals: {
              entered: 1,
              skipped: 1,
              queued: 0,
              repeat: 0,
              reasons: [{ reason: 'Sem oferta', count: 1 }],
            },
          },
        }),
        seen: new Date(now).toISOString(),
        selection: {
          expected: '2026-12-14',
          checked: now,
          state: 'late',
          latest: {
            date: '2026-12-14',
            captured: Date.parse('2026-12-14T10:37:06Z'),
            current: 20,
            previous: 20,
          },
        },
        ...(params.has('clutch') && {
          clutch: {
            since: now - 90000,
            cycle: now,
            sampled: now,
            gaps: 0,
            wallets: 100,
            comparison: {
              paired: 0,
              forecasts: 0,
              brier: null,
              market: null,
              ai: 0,
              both: 0,
              smart: 0,
              bins: [],
            },
            matched: 1,
            totals: ['ai', 'smart', 'both'].map((strategy) => ({
              strategy,
              open: 1,
              closed: 0,
              queued: 0,
              skipped: 0,
              wins: 0,
              net: 0,
              cash: 994.9,
              cost: 0,
              fees: 0.1,
            })),
            rows: [
              {
                strategy: 'both',
                market: 'Tenista A x Tenista B',
                side: 'Tenista A',
                category: 'Tênis',
                signal: now - 1000,
                token: '4'.repeat(77),
                stage: 'open',
                price: 0.5,
                source: a,
                smartAt: now - 1000,
                aiAt: now - 2000,
                probability: 0.63,
                confidence: 4,
                edge: 12,
              },
            ],
          },
        }),
        started: new Date(now - 2500000).toISOString(),
        gaps: recovery ? 8 : 0,
        ...(recovery
          ? {
              coverage: {
                since: now - 650000,
                repaired: 2,
                pending: 1,
                unresolved: 1,
                oldest: now - 50000,
                lastRepair: now - 30000,
                lastLoss: now - 550000,
                lastFailure: null,
              },
            }
          : {}),
        total: 2,
        queued: params.get('stage') === 'queue' ? 1 : 0,
        pending:
          params.get('stage') === 'queue'
            ? [
                {
                  wallet: a,
                  token: '713',
                  market: 'Teste de reconsulta',
                  side: 'Yes',
                  category: btc,
                  name: 'Esporte Clube',
                  signal: now - 40000,
                  price: 0.5,
                  lab: { round: now - 200000 },
                  waitReason: 'Taxa não confirmada',
                  dataRetry: {
                    reason: 'Taxa não confirmada',
                    firstAt: now - 35000,
                    retries: 1,
                    nextAt: now + 25000,
                  },
                },
              ]
            : [],
        members: roster.filter((x) => !w || w === x.wallet),
        decisions: { entered: 1, skipped: 1, repeat: 0, queued: 0 },
        signals:
          params.get('stage') === 'skipped'
            ? [
                {
                  wallet: a,
                  category: btc,
                  market: 'BTC',
                  side: 'Yes',
                  signal: now - 300000,
                  id: 'lost',
                  token: '456',
                  stage: 'skipped',
                  price: 0.5,
                  reason: 'Prazo encerrado · Sem oferta',
                  dataRetry: {
                    reason: 'Livro de ofertas indisponível',
                    firstAt: now - 290000,
                    retries: 2,
                  },
                },
              ]
            : [],
        categories: empty ? [] : [{ ...trader, category: btc }, football],
        ...(reentry && !empty && cat !== 'Futebol'
          ? { reentries: { open: 0, closed: 1, cost: 5.1, net: 4.9 } }
          : {}),
        valuation: {
          asOf: new Date(now).toISOString(),
          priced: !cat && !empty ? 1 : 0,
          openNet: !cat && !empty ? -1.2 : 0,
          closedFees: cat === 'Futebol' || empty ? 0 : 0.1,
        },
        results: empty
          ? []
          : cat === btc
            ? [trader]
            : cat === 'Futebol'
              ? [football]
              : [{ ...trader, invested: 10, fees: 0.2, open: 1, exposure: 5.1, oddsSum: 4 }],
        ...(params.has('calendar') &&
          !cat &&
          !empty && {
            scheduleCounts: {
              period: params.get('day') ?? params.get('month') ?? '',
              confirmed: 1,
              flexible: 1,
              pending: 0,
              conflict: 0,
              unavailable: 0,
            },
            days: [
              {
                day: new Date(now - 3 * 3600000).toISOString().slice(0, 10),
                entries: 2,
                closed: 1,
                net: 4.9,
                fees: 0.2,
                fallback: 1,
                otherMonths: [{ month: '2026-04', entries: 1 }],
              },
            ],
          }),
        curve: cat === 'Futebol' || empty ? [] : [{ at: now - 200000, net: 4.9, closed: 1 }],
        latest: cat === 'Futebol' || empty ? [] : picks,
      },
    });
  });
  return { btc, requests, view: page.locator('.tr-view') };
}

test('audits specialties, filters independent accounts and compares frozen groups', async ({
  page,
}) => {
  const { view, requests } = await trialFixture(page, false, Date.parse('2026-12-16T10:00:00Z'));
  await page.goto('/#pm-bot-results?lab=specialties');
  const board = view.locator('.sp-board');
  await expect(board.getByRole('heading', { name: 'Especialidades', exact: true })).toBeVisible();
  await expect(board.locator('tbody tr')).toHaveCount(8);
  await expectTableFits(board.locator('.sp-scroll table'));
  await expect(page.getByRole('link', { name: 'Especialidades · Teste' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await test.info().attach('Matriz de especialidades', {
    body: await board.screenshot({ animations: 'disabled', scale: 'css' }),
    contentType: 'image/png',
  });
  await board.getByLabel('Ordenar por').selectOption('roi');
  await board.getByLabel('Buscar tipster').fill('esporte');
  await board.getByRole('button', { name: /Esporte Clube · Basquete/ }).click();
  await expect(board.getByRole('region', { name: 'Ficha da especialidade' })).toContainText(
    'Maior queda',
  );
  await expect(board.getByRole('link', { name: 'Histórico da sessão · Basquete' })).toHaveAttribute(
    'href',
    /categoria=Basquete/,
  );
  await board.getByRole('button', { name: 'Fechar ficha' }).click();
  await board.getByRole('combobox', { name: 'Modalidade', exact: true }).selectOption('Basquete');
  await board.getByRole('button', { name: 'Comparar listas →' }).click();
  await expect(board.locator('.sp-duel')).toContainText('Basquete');
  await expect(board.locator('.sp-duel')).toContainText('Top 20 geral');
  await board.getByLabel('Exigir livro na comparação').check();
  await expect(board.locator('.sp-duel')).toContainText('0 de 0 encerradas');
  await board.getByRole('combobox', { name: 'Liga', exact: true }).selectOption('NBA');
  await board.getByLabel('Tipo de mercado').selectOption('Handicap');
  await expect(board.locator('tbody tr')).toHaveCount(1);
  const down = page.waitForEvent('download');
  await board.getByRole('button', { name: 'Exportar CSV' }).click();
  const csv = await readFile(await (await down).path(), 'utf8');
  expect(csv).toContain('Basquete');
  expect(csv).not.toContain('Futebol');
  await board.getByRole('button', { name: 'Cripto' }).click();
  await board.locator('.sp-clock summary').click();
  await expect(board.locator('.sp-clock')).toContainText('Tempo restante mediano');
  expect(requests.every((m) => m === 'GET')).toBe(true);
});
test('shows a 25-row preview then applies only changed rows and recovers a lost base', async ({
  page,
  isMobile,
}) => {
  const { view } = await trialFixture(page);
  let release!: () => void;
  const ready = new Promise<void>((done) => {
    release = done;
  });
  const versions = [
    '71000000-1111-4555-a001-000000000000',
    '71000000-1111-4555-a001-000000000001',
    '71000000-1111-4555-a001-000000000002',
  ];
  const roster = Array.from({ length: 56 }, (_, i) => ({
    wallet: '0x' + String(i).padStart(40, '0'),
    name: 'Perfil ' + i,
    groups: ['global'],
  }));
  const rows = roster.map(({ wallet, name }, i) => ({
    wallet,
    name,
    net: 100 - i,
    cost: 110,
    fees: 0.2,
    open: 0,
    closed: 40,
    wins: 25,
    btc: 0,
    cash: 1100 - i,
  }));
  const indexes = rows.map((_, i) => i);
  const common = {
    seen: new Date().toISOString(),
    total: rows.length,
    gaps: 0,
    queued: 0,
    latest: [],
  };
  const calls: string[] = [];
  await page.route('**/api/v1/polymarket/paper-trial*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const kind = params.get('ranking');
    if (!kind) return route.fallback();
    const revision = params.get('revision');
    calls.push(kind);
    if (kind === 'start')
      return route.fulfill({
        json: {
          ...common,
          results: rows.slice(0, 25),
          transfer: { revision: versions[0], preview: rows.length },
        },
      });
    if (kind === 'finish') {
      expect(revision).toBe(versions[0]);
      await ready;
      return route.fulfill({
        json: { ...common, results: rows, members: roster, transfer: { revision: versions[0] } },
      });
    }
    if (revision) {
      const second = revision === versions[1];
      return route.fulfill({
        json: {
          ...common,
          results: [{ ...rows[0], name: 'Atualizado' }],
          members: [],
          transfer: {
            revision: versions[second ? 2 : 1],
            patch: { base: versions[0], members: indexes, results: [-1, ...indexes.slice(1)] },
          },
        },
      });
    }
    return route.fulfill({
      json: {
        ...common,
        results: [{ ...rows[0], name: 'Recarregado' }, ...rows.slice(1)],
        members: roster,
        transfer: { revision: versions[2] },
      },
    });
  });
  await page.goto('/#pm-bot-results');
  const preview = view.getByRole('region', { name: 'Prévia do ranking' });
  try {
    await expect(preview.getByRole('link')).toHaveCount(25);
    await expect(preview).toContainText('25 de 56 perfis');
    await expect(view.getByLabel('Exportar ranking filtrado em CSV')).toHaveCount(0);
    if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
    expect(await preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    release();
  }
  await expect(view.getByText(/56 perfis · Selecione/)).toBeVisible();
  await view.getByRole('button', { name: 'Atualizar relatório' }).click();
  await expect(view.getByRole('link', { name: /Auditar Atualizado/ })).toBeVisible();
  await view.getByRole('button', { name: 'Atualizar relatório' }).click();
  await expect(view.getByRole('link', { name: /Auditar Recarregado/ })).toBeVisible();
  await view.getByLabel('Buscar tipster ou carteira').fill('Perfil 55');
  await expect(view.getByRole('link', { name: /Auditar Perfil 55/ })).toBeVisible();
  expect(calls).toEqual(['start', 'finish', 'refresh', 'refresh', 'refresh']);
});
test('keeps all tipster metrics and audit controls inside the ranking as it resizes', async ({
  page,
  isMobile,
}) => {
  const { view } = await trialFixture(page);
  await page.goto('/#central/painel');
  const table = view.locator('.tr-table');
  const row = table.locator('tbody tr').first();
  await expect(row.locator('td')).toHaveCount(13);
  for (const width of isMobile ? [390, 320, 768] : [1920, 1280, 1140, 1024, 1440]) {
    await page.setViewportSize({ width, height: 920 });
    await expectTableFits(table);
    await expect(row.locator('[data-label="Líquido"]')).toBeVisible();
    await expect(row.locator('[data-label="ROI"]')).toBeVisible();
    await expect(row.getByRole('link', { name: /Auditar/ })).toBeVisible();
  }
  if (isMobile) {
    await view.getByRole('button', { name: 'Mudar para ordem crescente' }).click();
    await expect(view.getByRole('button', { name: 'Mudar para ordem decrescente' })).toBeVisible();
  } else {
    await table.getByRole('button', { name: 'ROI' }).click();
    await expect(view.getByLabel('Ordenar tipsters')).toHaveValue('roi');
  }
});

test('explains recovered signals without claiming complete coverage or hiding other metrics', async ({
  page,
  isMobile,
}) => {
  const { view, requests } = await trialFixture(page, false, Date.now(), false, true);
  await page.goto('/#central/painel');
  await view.getByLabel('Amostra por tipster').selectOption('recovered');
  await expect(view.locator('.tr-table tbody tr')).toHaveCount(1);
  await expect(view.getByText('Revisar · 3 na releitura')).toBeVisible();
  await view.getByRole('link', { name: /Auditar Esporte Clube/ }).click();
  const card = page.getByRole('region', { name: 'Cobertura do tipster' });
  await expect(card).toContainText('2 descartados');
  await expect(card).toContainText('períodos sem cobertura confirmada');
  await page.goto('/#pm-bot-results?lab=health');
  const health = page.getByRole('region', { name: 'Cobertura da coleta' });
  await expect(health).toContainText('4 lacunas anteriores sem rastreamento');
  await expect(health).toContainText('Janelas recuperadas');
  await expect(health).toContainText('Últimas 24 h · 305 ciclos · 4 incompletos');
  await expect(health).toContainText('2 janelas recuperadas no período');
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const diagnostics = page.getByRole('region', { name: 'Auditoria técnica' });
  await expect(diagnostics).toContainText('4 de 20');
  await expect(diagnostics).toContainText('CLUTCH');
  await diagnostics.getByText('Conferir descartes recentes', { exact: false }).click();
  await expect(diagnostics).toContainText('Resposta sem mercado válido · 4 tentativas');
  await expect(diagnostics.getByRole('link')).toHaveAttribute(
    'href',
    '#pm-bot-results?tipster=0x' + '1'.repeat(40),
  );
  expect(await diagnostics.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  expect(await health.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('reviews capital alerts and unfunded signals without changing the simulation', async ({
  page,
}) => {
  const { view } = await trialFixture(page);
  const at = Date.now();
  const wallet = '0x' + '1'.repeat(40);
  const account = {
    wallet,
    name: 'Clube de teste',
    cash: 1.5,
    committed: 988,
    net: -10.5,
    open: 175,
    missed: 132,
    unique: 7,
    documented: 5,
    eligible: 4,
  };
  const calls: string[] = [];
  await page.route('**/api/v1/polymarket/paper-trial*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('capital')) return route.fallback();
    const accounts = params.has('wallet')
      ? [account]
      : [
          account,
          {
            ...account,
            wallet: '0x' + '2'.repeat(40),
            name: 'Perfil Basquete',
            cash: 22.8,
            committed: 920.2,
            net: -57,
            open: 180,
            missed: 58,
            unique: 2,
          },
          {
            ...account,
            wallet: '0x' + '3'.repeat(40),
            name: 'Perfil Tênis',
            cash: 607.75,
            committed: 488.75,
            net: 96.5,
            open: 95,
            missed: 0,
            unique: 0,
            documented: 0,
            eligible: 0,
          },
        ];
    calls.push(route.request().method());
    const detail = params.has('wallet')
      ? {
          wallet,
          first: at - 10000,
          observations: 5,
          scenarios: [1, 2.5, 5, 5].map((stake, i) => ({
            stake,
            unlimited: i === 3,
            open: 1,
            closed: 1,
            fees: 0.2,
            cost: stake + 0.1,
            net: stake * 0.8 - 0.1,
            locked: stake + 0.1,
            missing: 1,
            limits: 0,
            insufficient: 0,
            duplicates: 2,
            fromDeclines: 1,
            declinedClosed: 1,
            declinedNet: stake * 0.8 - 0.1,
            peakFunding: stake * 2 + 0.2,
          })),
          declined: [
            {
              at,
              market: 'Final da liga',
              side: 'Sim',
              category: 'Futebol',
              quote: { at, cash: 1.5, stake: 5, fees: 0.1, odd: 2, otherLimit: false },
            },
            { at, market: 'Seleção antiga', side: 'Não', category: 'Bitcoin' },
          ],
        }
      : undefined;
    return route.fulfill({
      json: {
        seen: new Date(at).toISOString(),
        gaps: 0,
        queued: 0,
        total: 3,
        latest: [],
        results: [],
        capital: { asOf: at, initial: 1000, stake: 5, accounts, detail },
      },
    });
  });
  await page.goto('/#central/painel');
  await view.getByRole('button', { name: 'Bancas virtuais', exact: true }).click();
  await expect(view.getByText('Clube de teste')).toBeVisible();
  const board = view.locator('.cap-board');
  await expect(board.getByText(/132 · 7 seleções/)).toBeVisible();
  await board
    .locator('.cap-strip')
    .getByRole('button', { name: /Saldo baixo/ })
    .click();
  await expect(board.getByText('Perfil Basquete')).toBeVisible();
  await expect(board.getByText('Clube de teste')).toHaveCount(0);
  await board.getByLabel('Situação da banca').selectOption('all');
  expect(await board.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await board.getByRole('searchbox').fill('Clube');
  await board.getByRole('button', { name: /Clube de teste/ }).press('Enter');
  await expect(board.getByText('Sem limite de caixa')).toBeVisible();
  await expect(board.getByText(/Faltaram.*3,60/)).toBeVisible();
  await expect(board.getByText('Histórico sem cotação registrada')).toBeVisible();
  await expect(board.locator('.cap-scenarios article')).toHaveCount(4);
  expect(await board.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await board.getByRole('button', { name: /Todas as bancas/ }).click();
  await expect(board.getByRole('searchbox')).toHaveValue('Clube');
  expect(calls.length).toBeGreaterThanOrEqual(2);
  expect(calls.every((m) => m === 'GET')).toBe(true);
});

test('audits missed opportunities and changes only the hypothetical odds', async ({ page }) => {
  const { view } = await trialFixture(page);
  const at = Date.now(),
    wallet = '0x' + '1'.repeat(40);
  const requests: URLSearchParams[] = [];
  await page.route('**/api/v1/polymarket/paper-trial*', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('capital') !== 'opportunities') return route.fallback();
    expect(route.request().method()).toBe('GET');
    requests.push(q);
    const base = { min: 1.15, max: 3.5, drop: 0.15 };
    const scenario = q.get('auditLimits') === '1.15,3.5,0.4';
    const first = {
      wallet,
      name: 'Esporte Clube',
      market: 'Flamengo × Palmeiras',
      category: 'Futebol',
      side: 'Mais de 2,5 gols',
      signal: at - 60000,
      seen: at - 58000,
      attempts: 4,
      leader: 2,
      quote: { at: at - 50000, odd: 1.96, stake: 5, fees: 0.1 },
      cause: 'liquidity',
      reason: 'Prazo encerrado · Liquidez insuficiente dentro da odd permitida.',
      kind: 'price',
      payout: 1,
      resolved: at - 10000,
      net: 4.7,
      state: 'win',
      test: { at: at - 50000, stake: 5, odd: 1.96, floor: 1.6, fees: 0.1, allowed: scenario },
    };
    const records = [
      first,
      {
        ...first,
        market: 'FUT Esports × Natus Vincere',
        category: 'Counter-Strike 2',
        state: 'unknown',
        cause: 'data',
        reason: 'Dados do mercado indisponíveis',
        kind: null,
        leader: null,
        quote: null,
        payout: null,
        resolved: null,
        net: null,
        test: null,
      },
    ];
    const items = records.filter(
      (x) =>
        (!q.get('auditCause') || q.get('auditCause') === x.cause) &&
        (!q.get('auditState') || q.get('auditState') === x.state),
    );
    await route.fulfill({
      json: {
        seen: new Date(at).toISOString(),
        gaps: 0,
        queued: 0,
        total: 1,
        latest: [],
        results: [],
        opportunities: {
          asOf: at,
          since: at - 86400000,
          categories: ['Futebol', 'Counter-Strike 2'],
          count: items.length,
          page: 1,
          size: 20,
          skipped: 2,
          entered: 10,
          paired: 9,
          worse: 3,
          meanDrop: 0.04,
          seenCount: 12,
          copyCount: 10,
          seenP95: 3200,
          copyP95: 9300,
          cycles: [{ backup: 'running', count: 42, slow: 1, p95: 9345 }],
          base,
          limits: scenario ? { ...base, drop: 0.4 } : base,
          breakdown: [
            { cause: 'liquidity', count: 1 },
            { cause: 'data', count: 1 },
          ],
          sample: {
            win: 1,
            loss: 0,
            flat: 0,
            pending: 0,
            unknown: 1,
            copied: 0,
            duplicate: 0,
            fees: 0.1,
            cost: 5.1,
            net: 4.7,
          },
          scenario: {
            observed: 1,
            eligible: scenario ? 1 : 0,
            win: scenario ? 1 : 0,
            loss: 0,
            flat: 0,
            pending: 0,
            fees: scenario ? 0.1 : 0,
            cost: scenario ? 5.1 : 0,
            net: scenario ? 4.7 : 0,
          },
          items,
        },
      },
    });
  });
  await page.goto('/#central/painel');
  await view.getByRole('button', { name: 'Oportunidades', exact: true }).click();
  const panel = view.getByRole('region', { name: 'Auditoria de oportunidades' });
  await expect(panel.getByText('Flamengo × Palmeiras', { exact: false })).toBeVisible();
  const row = panel.locator('details.opp-row').first();
  await row.locator('summary').click();
  await expect(row).toContainText('Pior odd 1,60');
  await expect(row).toContainText('Fora dos limites');
  expect(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await panel.getByLabel('Odd mínima').fill('4');
  await panel.getByRole('button', { name: 'Simular', exact: true }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  expect(requests.some((q) => q.has('auditLimits'))).toBe(false);
  await panel.getByLabel('Odd mínima').fill('1,15');
  await panel.getByLabel('Queda máxima').fill('0,4');
  await panel.getByRole('button', { name: 'Simular', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('1 de 1');
  expect(requests.at(-1)?.get('auditLimits')).toBe('1.15,3.5,0.4');
  await panel.getByRole('button', { name: 'Restaurar' }).click();
  await expect(panel.getByRole('status')).toContainText('0 de 1');
  await panel.getByRole('button', { name: /Liquidez/ }).click();
  await expect(panel.locator('.opp-row')).toHaveCount(1);
  await panel.getByLabel('Resultado do descarte').selectOption('loss');
  await expect(panel).toContainText('Nenhum sinal neste recorte');
  await panel.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(panel.locator('.opp-row')).toHaveCount(2);
  await row.locator('summary').click();
  await row.getByRole('link', { name: /Abrir ficha/ }).click();
  await view.getByRole('button', { name: 'Auditar oportunidades deste tipster' }).click();
  await expect(panel.getByText(/Este tipster/)).toBeVisible();
  await expect(panel.locator('.opp-row')).toHaveCount(2);
  expect(requests.at(-1)?.get('wallet')).toBe(wallet);
  expect(requests.at(-1)?.get('category')).toBe('Futebol');
});

test('compares entry sizes and filtered alternate fills, with wallet isolation', async ({
  page,
}) => {
  const { view } = await trialFixture(page);
  const at = Date.now();
  const wallet = '0x' + '1'.repeat(40);
  const name = 'Clube de teste';
  const perf = { open: 3, closed: 8, cost: 40.37, locked: 15.2, fees: 0.57, net: 6.1 };
  const causes = ['cash', 'liquidity', 'odds'].map((cause, i) => ({
    ...perf,
    cause,
    net: i === 1 ? -4.58 : 6.1,
    signals: 35,
    unique: 14,
    documented: 20,
    otherLimit: 0,
  }));
  const calls: URLSearchParams[] = [];
  await page.route('**/api/v1/polymarket/paper-trial*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('capital')) return route.fallback();
    expect(route.request().method()).toBe('GET');
    const base = {
      seen: new Date(at).toISOString(),
      gaps: 0,
      queued: 0,
      total: 1,
      latest: [],
      results: [],
    };
    if (params.get('capital') === '1') {
      const account = {
        wallet,
        name,
        cash: 990.9,
        committed: perf.locked,
        net: perf.net,
        open: perf.open,
        missed: 35,
        unique: 14,
        documented: 20,
        eligible: 11,
      };
      const detail = params.has('wallet')
        ? { wallet, first: null, observations: 0, scenarios: [], declined: [] }
        : undefined;
      return route.fulfill({
        json: {
          ...base,
          capital: { asOf: at, initial: 1000, stake: 5, accounts: [account], detail },
        },
      });
    }
    calls.push(params);
    const filtered = params.get('category') === 'Hóquei';
    return route.fulfill({
      json: {
        ...base,
        efficiency: {
          asOf: at,
          since: at - 86400000,
          first: filtered ? null : at - 40000,
          observations: filtered ? 0 : 56,
          initial: 1000,
          categories: ['Basquete', 'Hóquei'],
          firstEntries: perf,
          reentries: { ...perf, net: -3.25 },
          scenarios: [1, 2.5, 5, 5].map((stake, i) => ({
            ...perf,
            stake,
            unlimited: i === 3,
            unpriced: i === 0 ? 22 : 0,
          })),
          paired: [2.5, 5].map((stake) => ({ ...perf, stake })),
          discarded: causes,
          profiles: causes.map((c) => ({ ...c, wallet, name })),
        },
      },
    });
  });
  await page.goto('/#central/painel');
  await view.getByRole('button', { name: 'Bancas virtuais', exact: true }).click();
  await view.getByRole('button', { name: /Eficiência das entradas/ }).click();
  const board = view.getByRole('region', { name: 'Eficiência das entradas' });
  await expect(board.getByText('Primeiras entradas', { exact: true })).toBeVisible();
  await expect(board.locator('.eff-values>div')).toHaveCount(4);
  await expect(board.getByText('22 sem preço executável')).toBeVisible();
  await expect(board.getByRole('heading', { name: /Mesmas entradas/ })).toBeVisible();
  await board.getByRole('button', { name: /Liquidez insuficiente/ }).click();
  await expect(board.locator('.eff-evidence')).toContainText('20 de 35');
  await expect(board.locator('.eff-profile')).toContainText('4,58');
  await board.getByLabel('Categoria da análise').selectOption('Hóquei');
  await expect(board.getByText(/Aguardando cotação/)).toBeVisible();
  await board.getByRole('button', { name: /Clube de teste/ }).press('Enter');
  await expect(board.getByRole('button', { name: /Liquidez insuficiente/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(board.getByText('Tipsters afetados')).toHaveCount(0);
  expect(calls.at(-1)?.get('wallet')).toBe(wallet);
  expect(calls.at(-1)?.get('category')).toBe('Hóquei');
  await board.getByRole('button', { name: /Todos os tipsters/ }).click();
  await expect(board.getByLabel('Categoria da análise')).toHaveValue('Hóquei');
  await expect(board.locator('.eff-profile')).toBeVisible();
  expect(await board.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await board.getByRole('button', { name: /Bancas virtuais/ }).click();
  await expect(board).toHaveCount(0);
  const capital = view.locator('.cap-board');
  await capital.getByRole('button', { name: /Clube de teste/ }).click();
  await capital.getByRole('button', { name: /Eficiência das entradas/ }).click();
  await expect(board.getByText('Primeiras entradas', { exact: true })).toBeVisible();
  expect(calls.at(-1)?.get('wallet')).toBe(wallet);
  await board.getByRole('button', { name: /Voltar à carteira/ }).press('Enter');
  await expect(board).toHaveCount(0);
  await expect(capital.getByRole('heading', { name })).toBeVisible();
});
test('separates reentry ROI and the previous exit on the trial dashboard', async ({ page }) => {
  const { view, requests } = await trialFixture(page, false, Date.now(), false, false, true);
  await page.goto('/#central/painel');
  const breakdown = view.getByRole('region', { name: 'Desempenho das reentradas' });
  await expect(breakdown.getByText('Primeiras entradas', { exact: true })).toBeVisible();
  await expect(breakdown.locator('.tr-cycle').last()).toContainText('96,08%');
  await expect(breakdown.locator('.tr-cycle').last()).toContainText('4,90');
  expect(await breakdown.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await view.getByRole('button', { name: /Entradas simuladas/ }).press('Enter');
  await expect(view.getByText(/Reentrada · 2ª compra · Saída anterior/)).toBeVisible();
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('keeps the ranking filters after a keyboard visit to a profile and opens the underlying entries', async ({
  page,
}) => {
  const { view, requests } = await trialFixture(page);
  await page.goto('/#central/painel');
  const audit = view.locator('.e9-audit');
  await expect(audit.locator('summary')).toContainText('Totais conferidos');
  await audit.locator('summary').press('Enter');
  await expect(audit.getByText('Calendário · taxas')).toBeVisible();
  const search = view.getByLabel('Buscar tipster ou carteira'),
    group = view.getByLabel('Grupo de origem'),
    sort = view.getByLabel('Ordenar tipsters');
  await search.fill('Esporte');
  await group.selectOption('favoritos');
  await sort.selectOption('exposure');
  await view.getByRole('link', { name: /Auditar Esporte Clube/ }).press('Enter');
  await expect(view.getByText('Histórico individual')).toBeVisible();
  await view.locator('.tr-back').press('Enter');
  await expect(page).toHaveURL(/#central\/painel$/);
  await expect(search).toHaveValue('Esporte');
  await expect(group).toHaveValue('favoritos');
  await expect(sort).toHaveValue('exposure');
  await view.getByRole('button', { name: /Entradas simuladas/ }).press('Enter');
  await expect(view.locator('.tr-data')).toBeFocused();
  const term = view.getByLabel('Pesquisar nas entradas');
  await term.fill('Bitcoin');
  await expect(view.getByText(/A busca filtra apenas a lista/)).toBeVisible();
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('clearing the trial category retires the previous search before the next input', async ({
  page,
}) => {
  const { btc, view } = await trialFixture(page);
  await page.goto('/#pm-bot-activate?categoria=' + encodeURIComponent(btc));
  await expect(view.getByLabel('Categoria do teste')).toHaveValue(btc);
  const search = view.getByLabel('Buscar tipster ou carteira');
  await expect(search).toBeEditable();
  // Observe the gap before the router processes the new URL, without adding a wait to the search.
  const oldSearchAvailable = await view
    .getByRole('button', { name: /Limpar categoria/ })
    .evaluate(async (button) => {
      (button as HTMLButtonElement).click();
      await Promise.resolve();
      const category = document.querySelector<HTMLSelectElement>(
        '[aria-label="Categoria do teste"]',
      );
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Buscar tipster ou carteira"]',
      );
      return !!category?.value && !!input && !input.disabled;
    });
  expect(oldSearchAvailable).toBe(false);
  await search.fill('Outro');
  await expect(view.getByRole('link', { name: /Outro perfil/ }).first()).toBeVisible();
  await expect(search).toHaveValue('Outro');
});

test('reviews an unresolved entry, sends a retry or an explicit Brasilia time and never trades', async ({
  page,
  isMobile,
}) => {
  const now = Date.parse('2026-12-17T17:15:01.000Z');
  await page.clock.setFixedTime(now);
  const { view } = await trialFixture(page, false, now);
  const edits: Record<string, unknown>[] = [];
  await page.route('**/api/v1/polymarket/paper-trial/schedule', (r) => {
    edits.push(r.request().postDataJSON());
    return r.fulfill({ json: { result: edits.length === 1 ? 'queued' : 'saved' } });
  });
  const lookup = page.waitForRequest((r) => r.url().includes('review=flexible'));
  await page.goto('/#calendar');
  const scope = view.getByRole('region', { name: 'Horários dos eventos' });
  await scope.getByRole('button', { name: 'Sem horário fixo 1' }).click();
  expect((await lookup).url()).toContain('month=2026-12');
  await scope.getByRole('button', { name: 'Reconsultar' }).click();
  await expect(scope.getByRole('status')).toContainText('Consulta solicitada');
  await scope.getByRole('button', { name: 'Informar horário' }).click();
  await scope.getByLabel('Início do evento · Brasília').fill('2026-12-16T21:00');
  await expect(scope).toContainText('16/12/2026');
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
  expect(await scope.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await scope.getByRole('button', { name: 'Salvar horário' }).click();
  await expect(scope.getByRole('status')).toContainText('Horário salvo');
  expect(edits).toEqual(
    ['refresh', '2026-12-16T21:00:00-03:00'].map((correction) => ({
      correction,
      started: new Date(now - 2500000).toISOString(),
      wallet: '0x' + '1'.repeat(40),
      token: '123',
      at: now - 380000,
    })),
  );
});

test('queries the selected calendar month or day in Brasilia and drills down to category costs', async ({
  page,
}) => {
  const instant = new Date('2026-04-01T01:30:00Z');
  await page.clock.setFixedTime(instant);
  const { view, requests } = await trialFixture(page, false, instant.valueOf());
  const requestsFor = (period: string) =>
    page.waitForRequest(
      (req) =>
        req.url().includes('paper-trial') &&
        req.url().includes('calendar=1') &&
        req.url().includes(period),
    );
  const march = requestsFor('month=2026-03');
  await page.goto('/#calendar');
  await march;
  const calendar = view.locator('.e9-calendar');
  const counts = calendar.getByRole('region', { name: 'Horários dos eventos' });
  await expect(counts).toContainText('Horários do mês');
  await expect(counts).toContainText('Sem horário fixo 1');
  await expect(counts).toContainText('Confirmados 1');
  expect(await counts.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  const today = requestsFor('day=2026-03-31');
  await calendar.getByRole('button', { name: 'Hoje', exact: true }).click();
  await today;
  await expect(counts).toContainText('Horários do dia');
  await expect(view.getByText('Entradas de 31/03/2026')).toBeVisible();
  await calendar.getByLabel('Unidade do resultado').selectOption('u');
  await expect(calendar.locator('.e9-day')).toContainText('0,98 U');
  const april = requestsFor('month=2026-04');
  await calendar.getByLabel('Próximo mês').click();
  expect((await april).url()).not.toContain('day=');
  await expect(calendar).toContainText('0 entradas');
  await expect(calendar.locator('.e9-day')).toHaveCount(0);
  await calendar.getByText('1 entrada deste mês aparece em outro mês').click();
  // This day's report may still be fresh in the query cache.
  await calendar.getByRole('button', { name: '31/03/2026 · 1 entrada', exact: true }).click();
  await expect(
    calendar.getByRole('button', { name: /^31\/03\/2026 · 2 entradas/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(view.getByText('Entradas de 31/03/2026')).toBeVisible();
  await expect(calendar.locator('.tr-calendar-dates')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await page.goto('/#central/relatorio');
  await view.getByLabel('Comparar categorias por').selectOption('fees');
  await view
    .locator('.e9-cats')
    .getByRole('button', { name: /Futebol/ })
    .click();
  await expect(view.locator('.e9-cats button')).toHaveCount(1);
  await expect(view.locator('.tr-breakdown')).toHaveCount(0);
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('keeps the last report marked as stale and recovers on refresh', async ({ page }) => {
  const { view } = await trialFixture(page);
  let unavailable = true;
  await page.route('**/api/v1/polymarket/paper-trial*', (route) =>
    unavailable
      ? route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR' } })
      : route.fallback(),
  );
  await page.goto('/#pm-bot-results');
  await expect(view.getByText(/Não foi possível carregar o relatório/)).toBeVisible({
    timeout: 15000,
  });
  await expect(view.getByRole('button', { name: 'Validação', exact: true })).toBeVisible();
  unavailable = false;
  await view.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(view.getByRole('heading', { name: 'Teste por tipster' })).toBeVisible();
  unavailable = true;
  const refresh = view.getByRole('button', { name: 'Atualizar relatório' });
  await refresh.click();
  await expect(view.getByText('Dados desatualizados', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(view.getByText(/Atualização indisponível. Exibindo dados do ciclo/)).toBeVisible();
  unavailable = false;
  await refresh.click();
  await expect(view.getByText('Dados desatualizados', { exact: true })).toHaveCount(0);
});

test('compares fixed lists, requires recorded liquidity and separates the revised closing', async ({
  page,
}) => {
  const { view, requests } = await trialFixture(page, false, Date.parse('2026-12-15T03:00:00Z'));
  await page.goto('/#pm-bot-activate');
  await view.getByRole('button', { name: 'Validação', exact: true }).click();
  await view.getByRole('button', { name: 'Estratégias', exact: true }).click();
  await view.getByRole('button', { name: 'Usar lista mais recente' }).click();
  await expect(view.locator('.tv-cohort')).toHaveCount(2);
  await expectTableFits(view.locator('.lab-scroll table').first());
  await expect(view.getByText(/1 em comum/)).toBeVisible();
  await expect(view.getByText('Lacunas no período · 0')).toBeVisible();
  await expect(view.locator('.tv-verdict')).toHaveText(['Conferido', 'Conferido']);
  const duel = view.locator('.tv-duel');
  await duel.getByText('1 tipster sem compra').click();
  await expect(duel.getByRole('link', { name: 'Sem entradas' })).toHaveAttribute(
    'href',
    /tipster=0x2+/,
  );
  await duel.getByText('Compras conferidas · 1 de 1').first().click();
  await expect(duel.getByText('Caixa recalculado').first()).toBeVisible();
  const inactive = view.locator('tbody').getByText('Sem entradas', { exact: true });
  await expect(inactive).toBeVisible();
  await view.getByLabel('Mostrar participantes').selectOption('overlap');
  await expect(inactive).toHaveCount(0);
  await view.getByLabel('Mostrar participantes').selectOption('inactive');
  await expect(inactive).toBeVisible();
  await view.getByLabel('Acompanhamento').selectOption('11');
  await expect(view.getByText('Confirmação · 11 dias')).toBeVisible();
  await view.getByLabel('Liquidações da lista').selectOption('revised');
  await expect(view.getByText(/Revisão com liquidações até a consulta/)).toBeVisible();
  const sent = page.waitForRequest((req) => {
    const q = new URL(req.url()).searchParams;
    return (
      q.get('verified') === '1' &&
      q.get('freeze') === '2026-12-14' &&
      q.get('extend') === '1' &&
      q.get('revised') === '1'
    );
  });
  await view.getByRole('checkbox', { name: /Exigir livro de ofertas/ }).check();
  await sent;
  await expect(view.getByRole('checkbox', { name: /Exigir livro de ofertas/ })).toBeChecked();
  await expect(view.locator('.tv-duel')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await test.info().attach('Comparação dos grupos', {
    body: await view.locator('.tv-duel').screenshot({ animations: 'disabled', scale: 'css' }),
    contentType: 'image/png',
  });
  const download = page.waitForEvent('download');
  await view.getByRole('button', { name: 'Exportar estratégias em CSV' }).click();
  const csv = await download;
  expect(csv.suggestedFilename()).toBe('estrategias-stakeframe.csv');
  expect(await readFile(await csv.path(), 'utf8')).toContain('Top 20 anterior');
  expect(await readFile(await csv.path(), 'utf8')).toContain('Caixa recalculado USD');
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('rehearses the latest Top 20 before the target date and withholds a divergent comparison', async ({
  page,
}) => {
  const { view, requests } = await trialFixture(
    page,
    false,
    Date.parse('2026-12-15T03:00:00Z'),
    true,
  );
  await page.goto('/#pm-bot-results?lab=validation');
  await view.getByRole('button', { name: /Ensaiar com a lista de 14\/12/ }).click();
  await expect(view.getByLabel('Período de validação')).toHaveValue('2026-12-14');
  const duel = view.locator('.tv-duel');
  await expect(duel.getByText('Comparação suspensa por divergência')).toBeVisible();
  await expect(duel.getByText('Revise os valores divergentes')).toBeVisible();
  await expect(duel.locator('.tv-verdict')).toHaveText(['Divergência', 'Conferido']);
  await duel.locator('summary').first().click();
  await expect(duel.locator('.tv-people a').first()).toHaveAttribute('href', /tipster=0x1+/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('audits risk, cost, ranking, virtual caps and delivery health without changing the bot', async ({
  page,
}) => {
  const { view, requests, btc } = await trialFixture(page);
  await page.goto('/#pm-bot-activate');
  await view.getByRole('button', { name: 'Validação', exact: true }).click();
  await expect(view.getByText('Concentração por evento')).toBeVisible();
  await view.getByLabel('Categoria da validação').selectOption(btc);
  await expect(view.getByText('Concentração por evento')).toBeVisible();
  await view.locator('.tv-event summary').first().focus();
  await page.keyboard.press('Enter');
  await expect(view.locator('.tv-event[open]')).toHaveCount(1);
  await expect(view.getByText('Perda potencial', { exact: true })).toBeVisible();
  await expect(view.getByText('1 sinal · sem reserva')).toBeVisible();
  await view.getByText('Como calculamos o risco').click();
  await expect(view.getByText(/Consideramos apenas cotas restantes/)).toBeVisible();
  for (const [tab, headline] of [
    ['Custos', 'Do bruto ao líquido'],
    ['Classificação', '0 perfis com nota'],
    ['Estratégias', 'Uma banca compartilhada por estratégia'],
    ['Saúde', 'Telegram · 24 horas'],
  ] as const) {
    await view.getByRole('button', { name: tab, exact: true }).click();
    await expect(view.getByText(headline, { exact: true })).toBeVisible();
    if (tab === 'Custos') {
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        view.getByRole('button', { name: 'Exportar custos em CSV' }).click(),
      ]);
      const csv = await readFile(await file.path(), 'utf8');
      expect(csv).toContain('Líquido USD');
      expect(csv).toContain('Bitcoin · 5 min');
      expect(csv).toContain('"4,9"');
      expect(csv.trim().split(/\r?\n/)).toHaveLength(2);
    }
    if (tab === 'Estratégias') {
      const field = view.getByLabel('Evento', { exact: true });
      await field.fill('-5');
      const apply = view.getByRole('button', { name: 'Simular limites' });
      await expect(apply).toBeDisabled();
      await field.fill('4');
      const req = page.waitForRequest(
        (r) => new URL(r.url()).searchParams.get('caps') === '4,0,0,0,0,0,0,0,0',
      );
      await apply.click();
      await req;
      await expect(view.getByText(headline, { exact: true })).toBeVisible();
      await expect(view.getByText('Com limites · Evento 1')).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  await expect(view.getByText(/Resumo da hora · Enviado/)).toBeVisible();
  await view.getByRole('link', { name: /Abrir diagnóstico/ }).click();
  await expect(page.getByRole('heading', { name: 'Saúde do bot', exact: true })).toBeVisible();
  await expect(page.getByText('Coleta ativa', { exact: true })).toBeVisible();
  await expect(page.getByText('Limite de páginas', { exact: true })).toBeVisible();
  await expect(page.getByText('P95 durante backup · 9 ciclos')).toBeVisible();
  const quality = page.locator('.th-profiles');
  await quality.locator('summary').click();
  await expect(quality.getByRole('link', { name: 'Esporte Clube' })).toBeVisible();
  await expect(quality.locator('b')).toHaveText(/^80(,0+)?%$/);
  await quality.getByRole('searchbox').fill('ausente');
  await expect(quality.getByText('Nenhum perfil encontrado.')).toBeVisible();
  await quality.getByRole('searchbox').fill('esporte');
  await expect(quality.getByText('8 de 10 com dados suficientes')).toBeVisible();
  await expect(quality.getByRole('progressbar')).toHaveAttribute('value', '8');
  expect(await quality.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await test.info().attach('Qualidade da coleta', {
    body: await quality.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
  await page.getByText('Conferir janelas e partes').click();
  await expect(page.getByText(/Entradas · parte 2/)).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await test.info().attach('Saúde do bot', {
    body: await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
    contentType: 'image/png',
  });
  await page.reload();
  await expect(view.getByText('Coleta ativa', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await page.goto('/#pm-bot-results?lab=validation');
  await expect(view.getByText('Concentração por evento')).toBeVisible();
  expect(requests.every((m) => m === 'GET')).toBe(true);
});
test('checks a trial delivery without sending it again and separates value mismatches', async ({
  page,
}) => {
  const { view } = await trialFixture(page, true);
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/telegram-receipts/')) writes.push(r.url());
  });
  await page.goto('/#pm-bot-results?lab=health');
  const lots = view.locator('.th-batches');
  await lots.getByLabel('Filtrar lotes').selectOption('issues');
  await lots.getByText('Conferir entrega · 1/2').click();
  await expect(lots.getByText(/Lote A127BCDF9012/)).toBeVisible();
  await expect(lots.getByText(/15 · US/)).toBeVisible();
  await expect(lots.getByText('Tentar reenviar')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await lots.getByRole('button', { name: 'Marcar como conferida' }).click();
  await expect(lots.getByText('Conferir entrega · 1/2')).toHaveCount(0);
  await lots.getByText('Valores divergentes · 1/1').click();
  await expect(lots.getByText(/Divergência com os registros de teste em Taxas/)).toBeVisible();
  await lots.getByLabel('Filtrar lotes').selectOption('entry');
  await lots.getByText('Conferido manualmente · 1/2').click();
  await expect(lots.getByText(/Conferida em/)).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatch(/\/review$/);
});
test('compares laboratory scenarios and CLUTCH from the trial and the Telegram link', async ({
  page,
}) => {
  const { btc, requests, view } = await trialFixture(page);
  await page.goto('/#pm-bot-activate');
  await expect(view.getByText('Teste por tipster', { exact: true })).toBeVisible();
  await view.getByRole('button', { name: 'Laboratório' }).click();
  const lab = view.locator('.lab-layout');
  await expect(lab.getByText('Banca compartilhada', { exact: true })).toBeVisible();
  await expect(lab.getByText('Bancas individuais · referência')).toBeVisible();
  await expectTableFits(lab.locator('table').first());
  await lab.getByLabel('Período do laboratório').selectOption('week');
  await lab.getByLabel('Categoria do laboratório').selectOption(btc);
  await expect(lab.getByText('Banca compartilhada', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await lab.locator('a[href*="tipster="]').first().click();
  await expect(view.getByText('Histórico individual')).toBeVisible();
  await page.goBack();
  await expect(lab.getByLabel('Período do laboratório')).toHaveValue('week');
  await expect(lab.getByLabel('Categoria do laboratório')).toHaveValue(btc);
  const download = page.waitForEvent('download');
  await lab.getByRole('button', { name: /CSV/ }).click();
  expect((await download).suggestedFilename()).toBe('laboratorio-bancas.csv');
  await lab.getByRole('button', { name: 'Execução' }).click();
  await expect(lab.getByText('+60 s')).toBeVisible();
  await lab.getByRole('button', { name: 'Bitcoin 5 min' }).click();
  await expect(lab.getByText('Primeiro minuto')).toBeVisible();
  await lab.getByRole('button', { name: 'Saídas' }).click();
  await expect(lab.getByText('Esperar a resolução')).toBeVisible();
  await lab.getByRole('button', { name: 'Decisões' }).click();
  await expect(lab.getByText('Sem oferta', { exact: true })).toBeVisible();
  await view.getByRole('button', { name: 'Estratégias CLUTCH' }).click();
  await expect(view.getByText(/Comparação pareada · 0/)).toBeVisible();
  await expect(view.locator('.cl-cards button')).toHaveCount(3);
  await view.getByRole('button', { name: /Concordância/ }).click();
  await expect(view.getByLabel('Estratégia CLUTCH')).toHaveValue('both');
  await view.locator('.cl-row summary').click();
  await expect(view.getByText(/Vantagem após taxa/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await view.getByRole('button', { name: 'Por tipster' }).click();
  await expect(view.getByText('Teste por tipster', { exact: true })).toBeVisible();
  await page.goto('/#pm-bot-results?lab=day&day=2026-12-12');
  await page.reload();
  await expect(lab.getByLabel('Período do laboratório')).toHaveValue('fixed');
  await expect(lab.getByText('Banca compartilhada', { exact: true })).toBeVisible();
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('compares a whole trial profile across ledger pages and refuses incomplete periods', async ({
  page,
}) => {
  const now = Date.parse('2026-12-16T10:00:00Z');
  const wallet = '0x' + '1'.repeat(40);
  const { view, btc, requests } = await trialFixture(page, false, now);
  const signal = now - 500000;
  const samples = Array.from({ length: 51 }, (_, i) => ({
    wallet,
    token: String(i + 1),
    category: btc,
    market: 'Entrada ' + (i + 1),
    side: 'Up',
    at: now - i - 5000,
    signal: signal + i,
    name: 'Esporte Clube',
    odd: 2,
    entryFee: 0.01,
    stake: 5,
    settled: now,
    pnl: 4.99,
  }));
  const reads: URLSearchParams[] = [];
  await page.route('**/api/v1/polymarket/paper-state', (r) =>
    r.fulfill({
      json: {
        revision: 1,
        state: {
          startedAt: now - 2500000,
          settings: { paperCapital: 1000, paperUniverse: 2, maxOdd: 3.5, maxOddDrop: 0.15 },
          entries: [],
          real: {
            requestedAt: null,
            entries: [
              {
                wallet,
                token: '51',
                orderId: 'last-order',
                id: 'test-buy',
                side: 'Up',
                trader: 'Esporte Clube',
                at: now - 4000,
                signalAt: signal + 50,
                stake: 5,
                shares: 9,
                market: 'Entrada 51',
                odd: 1.8,
                entryFees: 0.03,
                settledAt: now,
                pnl: 3.97,
              },
            ],
          },
        },
      },
    }),
  );
  await page.route('**/api/v1/polymarket/paper-trial*', (r) => {
    const params = new URL(r.request().url()).searchParams;
    if (params.get('pairing') !== '1') return r.fallback();
    reads.push(params);
    const from = params.get('pairFrom'),
      to = params.get('pairTo');
    const limited = from === '2026-12-01';
    const latest = limited ? [] : samples;
    return r.fulfill({
      json: {
        seen: null,
        started: new Date(now - 2500000).toISOString(),
        total: 2,
        gaps: 0,
        queued: 0,
        results: [],
        pairing: { wallet, category: btc, from, to, asOf: new Date(now).toISOString(), limited },
        latest,
        matched: from === '2026-12-02' ? 100 : latest.length,
      },
    });
  });
  await page.goto('/#pm-bot-results?tipster=' + wallet + '&categoria=' + encodeURIComponent(btc));
  const compare = view.locator('.sf-compare');
  await expect(compare).toBeVisible();
  expect(reads).toHaveLength(0);
  await compare.locator('summary').first().click();
  await expect(compare).toContainText('1 de 51 entradas do período com par único');
  expect(reads).toHaveLength(1);
  expect(reads[0]!.get('wallet')).toBe(wallet);
  expect(reads[0]!.get('category')).toBe(btc);
  expect(reads[0]!.has('page')).toBe(false);
  expect(reads[0]!.has('stage')).toBe(false);
  await expect(compare.locator('.sf-pairs > div')).toHaveCount(20);
  await compare.getByLabel('Mostrar na lista').selectOption('matched');
  await expect(compare.locator('.sf-pairs > div')).toHaveCount(1);
  await expect(compare.locator('.sf-pairs')).toContainText('Entrada 51');
  await compare.getByText('Detalhes da ordem real').click();
  await expect(compare.getByText('Ordem last-order')).toBeVisible();
  await expect(compare.locator('.sf-pair-kpis')).toContainText('3,97');
  expect(await compare.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const from = compare.getByLabel('Comparar a partir de');
  const to = compare.getByLabel('Comparar até');
  await from.fill('2026-12-18');
  await to.fill('2026-12-16');
  await expect(compare.getByRole('alert')).toContainText('data final');
  expect(reads).toHaveLength(1);
  await from.fill('2026-12-01');
  await compare.getByRole('button', { name: 'Aplicar período' }).click();
  await expect(compare.getByRole('alert')).toContainText('Reduza o período');
  expect(reads.at(-1)?.get('pairTo')).toBe('2026-12-16');
  await from.fill('2026-12-02');
  await compare.getByRole('button', { name: 'Aplicar período' }).click();
  await expect(compare.getByRole('alert')).toContainText('confirmar o período completo');
  await expect(compare.locator('.sf-pairs')).toHaveCount(0);
  await compare.getByRole('button', { name: 'Todo o período' }).click();
  await expect(compare).toContainText('1 de 51 entradas do período com par único');
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('audits a trial tipster, preserving the category, global cash and virtual-only controls', async ({
  page,
}) => {
  const { btc, requests, view } = await trialFixture(
    page,
    false,
    Date.parse('2026-12-16T10:00:00Z'),
  );
  await page.goto('/#pm-bot-activate');
  await expect(view.getByText('Teste por tipster', { exact: true })).toBeVisible();
  const estimate = view.getByRole('region', { name: 'Impacto das posições abertas' });
  await expect(estimate).toContainText('Total estimado');
  await expect(estimate).toContainText('3,70');
  await view.getByLabel('Categoria do teste').selectOption('Futebol');
  await expect(estimate).toContainText('1 aberta sem cotação ficou de fora');
  await expect(estimate).toContainText('Aguardando cotações');
  await expect(estimate).not.toContainText('3,70');
  await view.getByLabel('Categoria do teste').selectOption(btc);
  await expect(estimate).toHaveCount(0);
  await expect(view.locator('.tr-metrics')).toContainText('0 abertas');
  await expect(view.locator('.tr-table')).toContainText('96,08%');
  await view
    .getByRole('link', { name: /Esporte Clube/ })
    .first()
    .click();
  await expect(page).toHaveURL(/#pm-bot-results\?tipster=0x1+&categoria=/);
  await expect(view.getByLabel('Categoria do teste')).toHaveValue(btc);
  await expect(view.locator('.tr-metrics')).toContainText('999,80');
  await view.locator('.tr-entries summary').first().click();
  await expect(view.getByText(/Resultado conferido/)).toBeVisible();
  await expect(view.locator('.tr-record')).toContainText('17,00 s');
  await view.getByText('Comparar Teste × Real por período').click();
  await expect(view.locator('.sf-compare')).toContainText(
    '0 de 1 entradas do período com par único',
  );
  await expect(view.locator('.sf-compare')).toContainText('Somente leitura');
  await expect(page).toHaveURL(/#pm-bot-results\?tipster=/);
  await view.getByRole('button', { name: 'Comparar a banca com e sem este tipster' }).click();
  const impact = view.getByRole('region', { name: 'Impacto do tipster' });
  await expect(impact.getByText('Sem o tipster', { exact: true })).toBeVisible();
  await expect(impact).toContainText('4,90');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await page.reload();
  await expect(view.getByText('Histórico individual')).toBeVisible();
  const url = page.url();
  await view.getByRole('button', { name: /Não executadas/ }).click();
  await expect(view.getByText(/Prazo encerrado · Sem oferta/)).toBeVisible();
  await expect(view.getByText(/2 reconsultas · Livro de ofertas indisponível/)).toBeVisible();
  await view.getByRole('button', { name: /Em avaliação \d+/ }).click();
  const pending = view.locator('.tr-wait').filter({ hasText: 'Teste de reconsulta' });
  await expect(pending).toContainText('1 reconsulta · Taxa não confirmada');
  await expect(pending).toContainText('Próxima a partir de');
  await expect(pending).toContainText('Até 07:01:40');
  expect(await pending.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await view.getByRole('button', { name: /Limpar categoria/ }).click();
  await view.getByText(/← Teste por tipster/).click();
  await expect(page).toHaveURL(/#pm-bot-activate\?categoria=/);
  await expect(view.getByLabel('Categoria do teste')).toHaveValue(btc);
  await view.getByRole('button', { name: /Limpar categoria/ }).click();
  await view.getByLabel('Buscar tipster ou carteira').fill('Outro');
  await view
    .getByRole('link', { name: /Outro perfil/ })
    .first()
    .click();
  await expect(view.getByText(/Nenhuma entrada neste recorte/)).toBeVisible();
  const switcher = page.getByRole('group', { name: 'Dados exibidos' });
  for (const [route, title] of [
    ['central/painel', 'Painel'],
    ['central/apostas', 'Apostas'],
    ['central/acompanhar', 'Acompanhar'],
    ['calendar', 'Calendário'],
    ['central/banca', 'Banca'],
    ['central/relatorio', 'Análises'],
    ['telegram-bilhetes', 'Bilhetes'],
    ['central/bot', 'Atividade do bot'],
  ] as const) {
    await page.goto('/#' + route);
    await expect(view.locator('h2')).toHaveText(title + ' · Teste');
    await expect(switcher.getByRole('button', { name: 'Teste' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  await page.goto('/#pm-bot-activate');
  await switcher.getByRole('button', { name: 'Real' }).click();
  await expect(view).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ativar bot', exact: true })).toBeDisabled();
  await page.reload();
  await expect(switcher.getByRole('button', { name: 'Real' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(page.getByLabel('Banca exibida')).toBeVisible();
  for (const name of ['Real', 'Teste']) {
    const button = switcher.getByRole('button', { name });
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  if (viewport) await page.setViewportSize(viewport);
  await page.goto(url);
  await expect(view.getByText('Histórico individual')).toBeVisible();
  await switcher.getByRole('button', { name: 'Teste' }).click();
  await page.goto('/#central/banca');
  await expect(view.getByText('Bancas virtuais independentes')).toBeVisible();
  await view.getByRole('button', { name: 'Validação', exact: true }).click();
  await expect(view.getByText('Risco das posições abertas')).toBeVisible();
  await page.goto('/#central/relatorio');
  await view.getByRole('button', { name: 'Validação', exact: true }).click();
  await expect(view.getByText('Do bruto ao líquido', { exact: true })).toBeVisible();
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('daily selection links to the exact saved Top 20 and the directory keeps test links accessible', async ({
  page,
  isMobile,
}) => {
  const { view, requests } = await trialFixture(page);
  await page.goto('/#central/painel');
  const daily = view.getByRole('region', { name: 'Seleção diária' });
  await expect(daily).toContainText('Gravada com atraso');
  await expect(daily).toContainText('07:37:06 BRT');
  await test.info().attach('selecao-diaria', {
    body: await daily.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  });
  const more = page.getByRole('button', { name: 'Buscar páginas' });
  await expect(more).toBeInViewport({ ratio: 0.98 });
  await more.click();
  const menu = page.getByRole('dialog', { name: 'Buscar páginas' });
  await expect(menu.getByRole('link', { name: 'Saúde do bot' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Comparar Top 20' })).toHaveAttribute(
    'href',
    /#pm-bot-results\?lab=validation&strategy=1/,
  );
  await test.info().attach(isMobile ? 'mais-celular' : 'mais-computador', {
    body: await menu.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await daily.getByRole('link', { name: 'Comparar Top 20' }).click();
  await expect(view.getByRole('button', { name: 'Estratégias', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(view.locator('.tv-cohort')).toHaveCount(2);
  await expect(view.getByLabel('Período de validação')).toHaveValue('2026-12-14');
  expect(requests.every((m) => m === 'GET')).toBe(true);
});

test('planned comparison selects 21 December without substituting another cohort', async ({
  page,
}) => {
  const { view } = await trialFixture(page, false, Date.parse('2026-12-22T03:00:00Z'));
  await page.goto('/#pm-bot-results?lab=validation&freeze=2026-12-14&extend=1');
  await view.getByRole('button', { name: 'Comparar 21/12 →' }).click();
  await expect(view.getByLabel('Período de validação')).toHaveValue('2026-12-21');
  await expect(view.getByText('Avaliação · 7 dias')).toBeVisible();
  await expect(view.locator('.tv-cohort')).toHaveCount(2);
});

test('explicit Top 20 links replace the retained tab, date and filters in results', async ({
  page,
}) => {
  const { view, requests } = await trialFixture(page, false, Date.parse('2026-12-22T03:00:00Z'));
  await page.goto('/#pm-bot-results?lab=validation&freeze=2026-12-14&extend=1');
  const period = view.getByLabel('Período de validação');
  const strategy = view.getByRole('button', { name: 'Estratégias', exact: true });
  await expect(period).toHaveValue('2026-12-14');
  await expect(view.getByLabel('Acompanhamento')).toHaveValue('11');
  await view.getByLabel('Liquidações da lista').selectOption('revised');
  await view.getByRole('button', { name: 'Custos', exact: true }).click();
  const open = async () => {
    await page.getByRole('button', { name: 'Buscar páginas' }).click();
    await page
      .getByRole('dialog', { name: 'Buscar páginas' })
      .getByRole('link', { name: 'Comparar Top 20' })
      .click();
  };
  await open();
  await expect(strategy).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });
  await expect(period).toHaveValue('');
  await period.selectOption('2026-12-14');
  await view.getByRole('button', { name: 'Custos', exact: true }).click();
  await open();
  await expect(strategy).toHaveAttribute('aria-pressed', 'true');
  await expect(period).toHaveValue('');
  await period.selectOption('2026-12-14');
  await view.getByRole('button', { name: 'Custos', exact: true }).click();
  await page.goto('/#pm-bot-results?lab=validation&strategy=1&freeze=2026-12-21');
  await expect(strategy).toHaveAttribute('aria-pressed', 'true');
  await expect(period).toHaveValue('2026-12-21');
  await expect(view.getByLabel('Acompanhamento')).toHaveValue('7');
  await expect(view.getByLabel('Liquidações da lista')).toHaveValue('cut');
  expect(requests.every((m) => m === 'GET')).toBe(true);
});
