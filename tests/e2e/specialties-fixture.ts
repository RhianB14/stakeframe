import { specialties } from '../../packages/db/src/trial-specialties.js';
import { trialQuerySchema, type TrialGroup } from '../../packages/shared/src/index.js';
export function specialtiesFixture(params: URLSearchParams, now: number) {
  const q = trialQuerySchema.parse(Object.fromEntries(params));
  const names = [
    'Esporte Clube',
    'Arena Sul',
    'Norte',
    'Rede 12',
    'Linha Verde',
    'Centro',
    'Ponto Azul',
    'Pista 7',
  ];
  const ids = names.map((_, i) => '0x' + String(i + 1).repeat(40));
  const categories = [
    ['Basquete', 'nba-match', 'Spread: Celtics (-1.5)'],
    ['Futebol', 'epl-match', 'Arsenal vs. Chelsea'],
    ['Dota 2', 'dota-series', 'Dota 2: Map 2 Winner'],
    ['Tênis', 'wta-match', 'Match winner'],
    ['Bitcoin · 5 min', 'btc-updown-5m-', 'Bitcoin Up or Down'],
    ['Hóquei', 'nhl-game', 'Flyers vs. Rangers'],
  ] as const;
  const group = {
    captured: now - 100000000,
    selected: ids.slice(0, 4),
    rules: { paperCapital: 1000 },
    specialists: categories.map(([category]) => ({ category, wallets: [ids[0], ids[5]] })),
  } as unknown as TrialGroup;
  const board = specialties(q, now, q.freeze ? group : undefined);
  for (let k = 0; k < 32; k++)
    for (const [j, [category, slug, market]] of categories.entries())
      for (const [i, name] of names.entries()) {
        if ((j + i) % 6 === 0 && i > 0) continue;
        const at = now - (32 - k) * 600000,
          round = at - 60000;
        const won = (i * 7 + j * 5 + k * 3) % 19 < 12 - i + (j % 3);
        board.push({
          wallet: ids[i]!,
          name,
          market,
          side: 'A',
          category,
          slug: slug + (j === 4 ? round / 1000 : k),
          ...(j === 4 ? { round } : {}),
          at,
          signal: at - 12000,
          token: [i, j, k].join('-'),
          price: 0.5,
          stake: 5,
          fees: 0.1,
          entryFee: 0.1,
          odd: 2,
          ...(k < 30 ? { settled: at + 30000, pnl: won ? 4.9 : -5.1, received: won ? 10 : 0 } : {}),
        });
      }
  return {
    start: group.captured,
    until: now,
    now,
    drift: false,
    capital: 1000,
    dates: ['2026-12-15'],
    ...board.finish(),
  };
}
