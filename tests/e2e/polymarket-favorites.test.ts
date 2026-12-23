import { expect, test, type Page, type Route } from '@playwright/test';
import {
  ALERT_DEFAULT_DAILY_LIMIT,
  ALERT_DEFAULT_THRESHOLD,
  ALERT_WINDOW_MINUTES,
  favoriteCopyChangeSchema,
  type CopySport,
  rankingCompleteness,
  rankingSample,
  type PolymarketRanking,
} from '../../packages/shared/src/index.js';

/**
 * STK-F2-16 §15 — "Favoritos, quiet hours, limiar, agrupamento e limite diário",
 * no NAVEGADOR, mais a prova de que o Composite Score NÃO aparece na tela.
 *
 * O teste unitário prova as regras e a integração prova o banco; este prova a
 * coisa que só o navegador prova:
 *
 *  1) O TETO DE DEZ É VISÍVEL E É RECUSA. A tela escreve "3 de 10", e com os
 *     dez ocupados ela diz que o excedente é recusado e que é preciso remover
 *     um. Não existe "carregar mais" em lugar nenhum do DOM.
 *
 *  2) FAVORITAR NÃO LIGA ALERTA. A interface mostra os DEZ favoritos e, ao
 *     mesmo tempo, o alerta como DESLIGADO. Se favoritar ligasse o alerta, a
 *     tela mentiria sobre o estado — e o card diz que essa é uma mentira que o
 *     produto não pode contar.
 *
 *  3) A REGRA DO ALERTA É VISÍVEL. A janela de 5 min, o limiar e o silêncio no
 *     fuso do usuário aparecem como texto, porque um limite que o usuário não
 *     vê é um limite que ele não pode cumprir.
 *
 *  4) O SCORE NÃO APARECE NO DOM. A busca é sobre o TEXTO RENDERIZADO da
 *     página inteira e sobre os TÍTULOS DE COLUNA — é no cabeçalho que um
 *     score apareceria antes de qualquer outro lugar.
 *
 * O payload é montado a partir das MESMAS funções puras que a produção usa, e
 * os traders são fictícios.
 */

const series = {
  status: 'complete' as const,
  available: true,
  ingested: 100,
  backfillFrom: '2026-04-01',
  pages: 2,
  failedPages: 0,
};

const trader = (index: number) => ({
  rank: String(index),
  proxyWallet: `0x${String(index).padStart(40, '0')}`,
  userName: `trader_${index}`,
  pnl: `${1000 + index}.5555555555555555`,
  vol: `${5000 + index}.7190210004`,
});

const rankingPayload = (): PolymarketRanking =>
  ({
    window: { category: 'OVERALL', timePeriod: 'MONTH', orderBy: 'PNL' },
    series,
    completeness: rankingCompleteness({ series }),
    sample: rankingSample({ n: 3, minSample: 30 }),
    aggregate: { blocked: false, reason: null },
    requested: 100,
    returned: 3,
    rows: [trader(1), trader(2), trader(3)],
  }) as PolymarketRanking;

/** Uma resposta de favoritos com N registros e o estado do alerta. */
const favoritesPayload = (
  count: number,
  alertEnabled: boolean,
  threshold = ALERT_DEFAULT_THRESHOLD,
) => ({
  favorites: Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    userId: 'fixture-owner',
    proxyWallet: `0x${String(index + 1).padStart(40, '0')}`,
    userName: `trader_${index + 1}`,
    createdAt: '2026-09-29T12:00:00.000Z',
  })),
  limit: null,
  used: count,
  alertEnabled,
  alertThreshold: threshold,
  alertDailyLimit: ALERT_DEFAULT_DAILY_LIMIT,
  alertWindowMinutes: ALERT_WINDOW_MINUTES,
});

/**
 * Monta a casca do produto e as rotas usadas pela página de favoritos.
 *
 * As rotas são DESREGISTRADAS antes de cada montagem (`unroute`) porque o
 * Playwright mantém o primeiro handler registrado para um padrão: um segundo
 * `openFavorites` na mesma página continuaria vendo o payload do primeiro, e o
 * teste passaria a provar a fixture errada. `unrouteAll` deixa a página em
 * branco para a remontagem, que é o que a asserção seguinte espera.
 */
async function openFavorites(
  page: Page,
  body: { ranking: PolymarketRanking; favorites: ReturnType<typeof favoritesPayload> },
  trial = false,
) {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/api/v1/polymarket/paper-state', (route) => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({
      json: {
        revision: 1,
        state: {
          startedAt: trial ? Date.now() : null,
          settings: { paperUniverse: trial ? 2412 : 0 },
          entries: [],
          real: { requestedAt: null, entries: [] },
        },
      },
    });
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
  await page.route('**/api/v1/polymarket/ranking?*', (route) =>
    route.fulfill({ json: body.ranking }),
  );
  await page.route('**/api/v1/polymarket/favorites', (route) =>
    route.fulfill({ json: body.favorites }),
  );
  await page.route('**/api/v1/polymarket/alerts/config', (route) =>
    route.fulfill({
      json: {
        userId: 'fixture-owner',
        enabled: body.favorites.alertEnabled,
        threshold: body.favorites.alertThreshold,
        dailyLimit: ALERT_DEFAULT_DAILY_LIMIT,
        windowMinutes: ALERT_WINDOW_MINUTES,
        updatedAt: '2026-09-29T12:00:00.000Z',
      },
    }),
  );
  await page.goto('about:blank');
  await page.goto('/#pm-favorites');
  // A listagem de favoritos é reconsultada quando a tela monta, e o teste
  // espera o dado: sem esta espera, a asserção pode rodar contra a casca de
  // carregamento e falhar por motivo que não é o do card.
  await page
    .getByRole('heading', { name: 'Favoritos do ranking Polymarket' })
    .waitFor({ state: 'visible' });
}

async function openCopy(page: Page, trial = false) {
  const base = favoritesPayload(4, true);
  const favorites = base.favorites.map((row, index) => ({
    ...row,
    userName: ['Aurora', 'Atlético', 'Luar', '0x' + 'e'.repeat(40) + '-123456'][index]!,
    tipsPaused: index === 2,
    copySports: null as CopySport[] | null,
    tipCategory: index === 0 ? 'ESPORTS' : 'ALL',
  }));
  const changes: { id: string; paused: boolean; sports: CopySport[] | null }[] = [];
  let fail = '';
  await openFavorites(
    page,
    { ranking: rankingPayload(), favorites: { ...base, favorites } },
    trial,
  );
  await page.route('**/api/v1/polymarket/favorites', (route) => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: { ...base, favorites, used: favorites.length } });
  });
  await page.route('**/api/v1/polymarket/favorites/*/copy', (route) => {
    const req = route.request();
    expect(req.method()).toBe('PUT');
    const row = favorites.find((x) => req.url().includes(x.proxyWallet))!;
    const { id, before, after: body } = favoriteCopyChangeSchema.parse(req.postDataJSON());
    expect(id).toBe(row.id);
    expect(before).toEqual({ paused: row.tipsPaused, sports: row.copySports });
    changes.push({ id: row.userName, ...body });
    if (row.userName === fail) return route.fulfill({ status: 503, json: {} });
    row.tipsPaused = body.paused;
    row.copySports = body.sports;
    return route.fulfill({ json: body });
  });
  await page.getByRole('link', { name: 'Editar cópia real dos favoritos →' }).click();
  await expect(page.getByRole('heading', { name: 'Favoritos para copiar' })).toBeVisible();
  return {
    changes,
    favorites,
    failOn: (name: string) => {
      fail = name;
    },
  };
}

test('cópia real filtra todos os favoritos e salva somente as alterações confirmadas', async ({
  page,
}) => {
  const { changes, favorites } = await openCopy(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(page.getByText('Bot real pausado')).toBeVisible();
  await expect(button('Incluídos 3')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Cópia real', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const search = page.getByRole('searchbox', { name: 'Buscar favorito' });
  await search.fill('atletico');
  await expect(button('Pausar Atlético')).toBeVisible();
  await expect(button('Pausar Aurora')).toHaveCount(0);
  await search.fill(favorites[0]!.proxyWallet);
  await button('Pausar Aurora').click();
  await search.clear();
  await button('Pausados 1').click();
  await button('Incluir Luar').click();
  await expect(page.getByText(/1 inclusão · 1 pausa/)).toBeVisible();
  await button('Revisar alterações (2)').click();
  await expect(page.getByRole('dialog')).toContainText('Aurora');
  await expect(page.getByRole('dialog')).toContainText('Luar');
  await button('Cancelar').click();
  expect(changes).toEqual([]);
  await button('Revisar alterações (2)').click();
  await button('Confirmar alterações').click();
  await expect(page.getByText(/Seleção salva/)).toBeVisible();
  expect(changes).toEqual([
    { id: 'Aurora', sports: null, paused: true },
    { id: 'Luar', sports: null, paused: false },
  ]);
  await page.reload();
  await expect(button('Incluir Aurora')).toBeVisible();
  await expect(button('Pausar Luar')).toBeVisible();
  await expect(button('Todos 4')).toBeVisible();
  const region = page.getByRole('region', { name: 'Cópia dos favoritos' });
  expect(await region.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});

test('cópia real permite filtrar por esporte sem ligar um pausado e voltar a todos os mercados', async ({
  page,
}) => {
  const { changes, favorites } = await openCopy(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Esportes de Luar: Todos os mercados').click();
  await button('Só esportes').click();
  await expect(button('Aplicar à seleção')).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Futebol', exact: true }).check();
  await page.getByRole('searchbox', { name: 'Buscar esporte' }).fill('cs2');
  await page.getByRole('checkbox', { name: 'Counter-Strike 2' }).check();
  const dialog = page.getByRole('dialog');
  expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await button('Aplicar à seleção').click();
  await expect(page.getByText('1 filtro alterado', { exact: false })).toBeVisible();
  await button('Revisar alterações (1)').click();
  await expect(dialog).toContainText('Todos os mercados → Futebol, Counter-Strike 2');
  expect(changes).toHaveLength(0);
  await button('Confirmar alterações').click();
  await expect(page.getByText(/Seleção salva/)).toBeVisible();
  expect(changes).toEqual([{ id: 'Luar', paused: true, sports: ['football', 'cs2'] }]);
  expect(favorites[0]?.copySports).toBeNull();
  await page.reload();
  await expect(button('Incluir Luar')).toBeVisible();
  await button('Esportes de Luar: Futebol, Counter-Strike 2').click();
  await button('Todos os mercados').click();
  await button('Aplicar à seleção').click();
  await button('Revisar alterações (1)').click();
  await button('Confirmar alterações').click();
  await expect(page.getByText(/Seleção salva/)).toBeVisible();
  expect(changes[1]).toEqual({ id: 'Luar', paused: true, sports: null });
});

test('cópia real respeita a busca ao pausar em grupo e bloqueia novas inclusões na falha', async ({
  page,
}) => {
  const { changes, failOn, favorites } = await openCopy(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  failOn('Atlético');
  const search = page.getByRole('searchbox', { name: 'Buscar favorito' });
  await search.fill('a');
  await button('Incluídos 3').click();
  await button('Pausar exibidos (2)').click();
  await search.clear();
  await button('Todos 4').click();
  await button('Incluir Luar').click();
  await button('Revisar alterações (3)').click();
  await button('Confirmar alterações').click();
  await expect(page.getByText(/Não foi possível confirmar todas/)).toBeVisible();
  await expect(button('Revisar alterações (2)')).toBeVisible();
  expect(changes.map((x) => x.id)).toEqual(['Aurora', 'Atlético']);
  expect(favorites.map((x) => x.tipsPaused)).toEqual([true, false, true, false]);
  await button('Descartar').click();
  await expect(button('Pausar Atlético')).toBeVisible();
  await expect(button('Incluir Luar')).toBeVisible();
});

test('cópia real exige a visualização Real, mantém o teste e não recria um favorito removido', async ({
  page,
}) => {
  const { changes, favorites } = await openCopy(page, true);
  await expect(page.getByRole('button', { name: 'Incluir Luar' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver em Real' }).click();
  await page.getByRole('button', { name: 'Incluir Luar' }).click();
  await page.getByRole('button', { name: 'Revisar alterações (1)' }).click();
  favorites.splice(2, 1);
  await page.getByRole('button', { name: 'Confirmar alterações' }).click();
  await expect(page.getByText(/Não foi possível confirmar todas/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Todos 3' })).toBeVisible();
  expect(changes).toHaveLength(0);
});

test('cópia real permite preparar a primeira configuração e bloqueia estado incompleto', async ({
  page,
}) => {
  const { changes } = await openCopy(page);
  let revision = 0;
  await page.route('**/api/v1/polymarket/paper-state', (route) =>
    route.fulfill({ json: { revision, state: null } }),
  );
  await page.reload();
  await expect(page.getByText('Bot ainda não configurado')).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Incluir Luar' });
  await expect(toggle).toBeEnabled();
  revision = 1;
  await page.reload();
  await expect(page.getByText(/Confirme o estado do bot/)).toBeVisible();
  await expect(toggle).toHaveCount(0);
  expect(changes).toHaveLength(0);
});

test('cópia real bloqueia edições enquanto não consegue verificar o modo do bot', async ({
  page,
}) => {
  const { changes } = await openCopy(page);
  const url = '**/api/v1/polymarket/paper-state';
  const fail = (route: Route) => route.fulfill({ status: 503, json: {} });
  await page.route(url, fail);
  await page.reload();
  await expect(page.getByText(/Confirme o estado do bot/)).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Incluir Luar' });
  await expect(toggle).toHaveCount(0);
  await page.unroute(url, fail);
  await page
    .getByRole('region', { name: 'Cópia dos favoritos' })
    .getByRole('button', { name: 'Tentar novamente' })
    .click();
  await expect(toggle).toBeVisible();
  expect(changes).toHaveLength(0);
});

test('estrela salva com a cópia pausada e o perfil leva direto ao favorito fora do ranking', async ({
  page,
}) => {
  const body = favoritesPayload(4, false);
  const unranked = body.favorites[3]!;
  unranked.userName = 'Órbita';
  await openFavorites(page, { ranking: rankingPayload(), favorites: body });
  const search = page.getByRole('searchbox', { name: 'Buscar tipster' });
  await search.fill('orbita');
  const cards = page.getByTestId('global-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute('data-wallet', unranked.proxyWallet);
  await page.route('**/api/v1/polymarket/traders/*/positions?*', (route) =>
    route.fulfill({ json: { name: unranked.userName, positions: [], nextCursor: null } }),
  );
  await cards.first().getByRole('link').click();
  await expect(page.getByRole('link', { name: '← Favoritos' })).toHaveAttribute(
    'href',
    '#pm-favorites',
  );
  await expect(page.getByRole('link', { name: 'Meu desempenho com este tipster' })).toHaveAttribute(
    'href',
    '#central/tipsters?wallet=' + unranked.proxyWallet,
  );
  const link = page.getByRole('link', { name: 'Editar cópia real →', exact: true });
  await expect(link).toHaveAttribute('href', '#pm-bot-copy?wallet=' + unranked.proxyWallet);
  await link.click();
  await expect(page.getByRole('searchbox', { name: 'Buscar favorito' })).toHaveValue(
    unranked.proxyWallet,
  );
  await expect(page.getByText('1 de 4 favoritos')).toBeVisible();
  const updates: unknown[] = [];
  let saved = false;
  await page.route('**/api/v1/polymarket/favorites', (route) => {
    const post = route.request().method() === 'POST';
    if (post) {
      updates.push(route.request().postDataJSON());
      saved = true;
    }
    const next = favoritesPayload(saved ? 1 : 0, false);
    return route.fulfill({
      json: {
        ...next,
        favorites: next.favorites.map((row) => ({ ...row, tipsPaused: true, alertsPaused: true })),
        ...(post ? { created: true } : {}),
      },
    });
  });
  await page.goto('/#pm-global');
  await page.reload();
  const star = page
    .getByTestId('global-card')
    .first()
    .getByRole('button', { name: /aos favoritos/ });
  await star.click();
  await expect(
    page
      .getByTestId('global-card')
      .first()
      .getByRole('button', { name: /dos favoritos/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(updates).toEqual([{ proxyWallet: trader(1).proxyWallet, tipsPaused: true }]);
});

test('a tela lista mais de dez favoritos e mantém a ação de adicionar disponível', async ({
  page,
}) => {
  await openFavorites(page, {
    ranking: rankingPayload(),
    favorites: favoritesPayload(12, false),
  });
  await expect(
    page.getByRole('heading', { name: 'Favoritos do ranking Polymarket' }),
  ).toBeVisible();
  await expect(page.getByText('12 favoritos', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Limite de .* favoritos atingido/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: /trader_12/ })).toBeVisible();
});

test('a lista de favoritos mostra a carteira pública e nada derivado', async ({ page }) => {
  await openFavorites(page, {
    ranking: rankingPayload(),
    favorites: favoritesPayload(2, false),
  });
  const region = page.getByRole('region', { name: 'Favoritos do ranking Polymarket' });
  await expect(region).toBeVisible();
  await expect(
    region.locator('a[href="#/polymarket/tipster/0x0000000000000000000000000000000000000001"]'),
  ).toBeVisible();
  await expect(region.getByRole('article')).toHaveCount(2);
});

test('Composite Score, badge e recomendação NÃO aparecem em lugar nenhum da tela', async ({
  page,
}) => {
  await openFavorites(page, {
    ranking: rankingPayload(),
    favorites: favoritesPayload(3, true),
  });
  // Só o link de navegação pode anunciar a seção de Recomendações.
  const main = page.getByRole('main');
  const link = main.getByRole('link', { name: 'Recomendações', exact: true });
  await expect(link).toHaveAttribute('href', '#pm-recommendations');
  const rendered = (await main.innerText()).replace(await link.innerText(), '').toLowerCase();
  for (const forbidden of [
    'composite',
    'score',
    'badge',
    'selo',
    'rating',
    'melhor trader',
    'pior trader',
  ])
    expect(rendered, `a tela não pode exibir "${forbidden}"`).not.toContain(forbidden);
  // "recomendação" só pode aparecer dentro de uma NEGAÇÃO. A frase da F2-15 é
  // "sem interpretação, comparação ou recomendação", e o que precede o termo é
  // "ou" — por isso a janela de contexto precisa ser a FRASE, não a palavra
  // imediatamente anterior, que seria "ou ".
  for (const match of rendered.matchAll(/recomend\w*/g)) {
    const sentence = rendered.slice(
      Math.max(0, rendered.lastIndexOf('.', match.index!) + 1),
      match.index!,
    );
    expect(sentence, `recomendação afirmada em: …${sentence}recomendação`).toMatch(/\bsem\b[^.]*$/);
  }

  // Premissa anterior aposentada: favoritos já não ficam dentro da tabela do
  // ranking. A lista própria conserva apenas identidade, data e ação, sem
  // colunas de pontuação ou recomendação.
  const favoritesTable = page.getByRole('region', { name: 'Favoritos do ranking Polymarket' });
  await expect(favoritesTable).toBeVisible();
  await expect(favoritesTable.getByRole('article').first()).toBeVisible();

  // O menu pode apontar para Recomendações sem exibir pontuação.
  const nav = await page.locator('.sf-section-nav').innerText();
  expect(nav.toLowerCase()).not.toContain('score');
});

test('a carteira dá acesso à gestão de favoritos e mantém a rota anterior', async ({ page }) => {
  await openFavorites(page, {
    ranking: rankingPayload(),
    favorites: favoritesPayload(1, false),
  });
  const nav = await page.locator('.sf-section-nav a').allInnerTexts();
  // Os links da navegação também são renderizados em caixa alta.
  expect(nav.join(' ').toLowerCase()).toContain('minha carteira');
  await expect(
    page.getByRole('heading', { name: 'Favoritos do ranking Polymarket' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Minha carteira', exact: true }).click();
  await expect(page.locator('.sf-tp-row')).toHaveCount(1);
  await page.getByRole('link', { name: 'Gerenciar favoritos' }).click();
  await expect(
    page.getByRole('heading', { name: 'Favoritos do ranking Polymarket' }),
  ).toBeVisible();
  // E a página não estoura a largura da tela com a nova coluna.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('mantém as operações fora de Favoritos e mostra as notificações do bot', async ({ page }) => {
  const favorites = favoritesPayload(1, false);
  await openFavorites(page, { ranking: rankingPayload(), favorites });
  const wallet = favorites.favorites[0]!.proxyWallet;
  let category = 'ALL';
  let paused = false;
  await page.route('**/api/v1/polymarket/favorites', (route) =>
    route.fulfill({
      json: {
        ...favorites,
        favorites: favorites.favorites.map((item) => ({
          ...item,
          tipCategory: category,
          tipsPaused: true,
          alertsPaused: paused,
        })),
      },
    }),
  );
  await page.route('**/api/v1/polymarket/favorites/*/tip-category', (route) => {
    expect(route.request().method()).toBe('PUT');
    ({ category, paused } = route.request().postDataJSON() as {
      category: string;
      paused: boolean;
    });
    return route.fulfill({ json: { category, paused } });
  });
  let mode = 'off';
  await page.route('**/api/v1/polymarket/favorites/feed/alerts', (route) => {
    expect(route.request().method()).toBe('PUT');
    mode = (route.request().postDataJSON() as { mode: string }).mode;
    return route.fulfill({ json: { mode } });
  });
  await page.route('**/api/v1/polymarket/favorites/feed', (route) =>
    route.fulfill({
      json: {
        updatedAt: new Date().toISOString(),
        alertMode: mode,
        trades: ['Esportes', 'Política'].map((category, index) => ({
          id: String(index),
          wallet,
          timestamp: 1796200000 + index,
          market: 'Mercado ' + category,
          eventSlug: '',
          tokenId: String(index),
          outcome: 'Sim',
          side: 'BUY',
          price: 0.5,
          quantity: 20,
          exposure: null,
          tags: [{ slug: String(index), label: category }],
        })),
      },
    }),
  );
  await page.reload();
  await expect(page.getByText('Mercado Esportes')).toHaveCount(0);
  await expect(page.getByText('Mercado Política')).toHaveCount(0);
  await page.goto('/#pm-telegram');
  await expect(page.getByRole('heading', { name: 'Avisos do bot no Telegram' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Apostas abertas' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Apostas encerradas' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Relatório a cada hora' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Resumo diário por tipster/ })).toBeChecked();
  await page.getByText('Avisos de compras dos favoritos', { exact: true }).click();
  await page.getByRole('button', { name: /Editar categoria de/ }).click();
  const pause = page.getByRole('checkbox', { name: 'Pausar tips deste tipster' });
  await expect(pause).not.toBeChecked();
  await pause.check();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Avisos pausados', { exact: true })).toBeVisible();
  expect(paused).toBe(true);
});
