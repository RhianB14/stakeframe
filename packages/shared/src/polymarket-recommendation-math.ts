import type { PolymarketProfile } from './polymarket-profile.js';
import type { PolymarketPaperStateUpdate } from './polymarket-trades.js';
import {
  daySeconds,
  recommendationDays,
  recommendationStart,
  type RecommendationBotMetrics,
  type RecommendationFilters,
  type RecommendationMetrics,
} from './polymarket-recommendations.js';

const sports = [
  {
    id: 'football',
    label: 'Futebol',
    pattern:
      /^(?:football|soccer|epl|ucl|uel|mls|lal|bun|lig1|sea|itsb|bra|por|chi1|col1|fif|tur|spl|mex|arg|uec|col|el1|el2|bl2|elc|aseanc|aus|jap|tur2|bol1|pol|es3|ja2|es2|cze1|fl1|isp|aut|bel1|fr2|scop|sclc|ned2|rou1|aze2|ecu1|egy1|idn1)$/,
  },
  {
    id: 'basketball',
    label: 'Basquete',
    pattern:
      /^(?:basketball|nba|wnba|ncaab|ncaawb|cbb|euroleague|cba|bkcba|bkkbl|bknbl|bkplk|bkkls|bkligend|cwbb|bkjpn|bknbb|bkfr1)$/,
  },
  { id: 'tennis', label: 'Tênis', pattern: /^(?:tennis|atp|wta|itf|challenger|utr)$/ },
  {
    id: 'american-football',
    label: 'Futebol americano',
    pattern: /^(?:american-football|nfl|ncaaf|cfb)$/,
  },
  { id: 'hockey', label: 'Hóquei', pattern: /^(?:hockey|nhl|ahl|khl)$/ },
  { id: 'baseball', label: 'Beisebol', pattern: /^(?:baseball|mlb|npb|kbo)$/ },
  { id: 'mma', label: 'MMA', pattern: /^(?:ufc|mma|pfl|bellator)$/ },
  { id: 'boxing', label: 'Boxe', pattern: /^(?:zuffa|boxing)$/ },
  { id: 'cricket', label: 'Críquete', pattern: /^(?:crint|cricket)$/ },
  { id: 'rugby', label: 'Rúgbi', pattern: /^(?:rugby|rueuchamp)$/ },
  { id: 'chess', label: 'Xadrez', pattern: /^chess$/ },
  { id: 'darts', label: 'Dardos', pattern: /^(?:modus|darts)$/ },
  { id: 'motorsport', label: 'Automobilismo', pattern: /^(?:motorsport|f1|nascar|motogp)$/ },
] as const;

const esports = [
  { id: 'cs2', label: 'Counter-Strike 2', pattern: /^(?:counter-strike(?:-2)?|csgo|cs2|pgl)$/ },
  { id: 'dota', label: 'Dota 2', pattern: /^(?:dota-?2|dota)$/ },
  { id: 'lol', label: 'League of Legends', pattern: /^(?:league-of-legends|lol)$/ },
  { id: 'valorant', label: 'Valorant', pattern: /^(?:val|valorant)$/ },
  {
    id: 'other-esports',
    label: 'Outros e-sports',
    pattern: /^(?:overwatch|ow2|r6|rl|rocket-league|sc2|cod|codmw|mlbb|hok)$/,
  },
] as const;

const marketLabels: Readonly<Record<string, string>> = {
  moneyline: 'Vencedor',
  spreads: 'Handicap',
  spread: 'Handicap',
  totals: 'Total',
  total: 'Total',
  'team-totals': 'Total da equipe',
  'both-teams-to-score': 'Ambos marcam',
  'player-props': 'Desempenho de jogador',
  futures: 'Futuro',
};
const unknowns = ['sports', 'esports', 'all', 'games', 'sport', 'e-sports'];

export type RecommendationClassification = {
  category: 'SPORTS' | 'ESPORTS' | 'OVERALL';
  sport: string;
  sportLabel: string;
  league: string;
  leagueLabel: string;
  market: string;
  marketLabel: string;
};

type MarketMetadata = {
  tags: { slug: string; label: string }[];
  league?: string | null | undefined;
  leagueLabel?: string | null | undefined;
  marketType?: string | null | undefined;
};

function identifier(value: string | null | undefined) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

export function classifyRecommendationMarket(
  row: { title: string; eventSlug?: string; sport?: string | undefined },
  metadata?: MarketMetadata,
): RecommendationClassification {
  const tags = metadata?.tags ?? [];
  const leagueTag = tags.find(
    ({ slug }) =>
      !unknowns.includes(slug.toLowerCase()) &&
      [...sports, ...esports].some(
        ({ id, pattern }) => slug !== id && pattern.test(identifier(slug)),
      ),
  );
  const prefix = row.eventSlug?.split('-')[0] ?? '';
  const names = [
    ...tags.flatMap((tag) => [identifier(tag.slug), identifier(tag.label)]),
    identifier(row.sport),
    identifier(prefix),
    identifier(row.title.split(':')[0]),
  ];
  const game = esports.find(({ pattern }) => names.some((name) => pattern.test(name)));
  const sport = game ?? sports.find(({ pattern }) => names.some((name) => pattern.test(name)));
  const category =
    game || names.includes('esports') || names.includes('e-sports')
      ? 'ESPORTS'
      : sport || names.includes('sports')
        ? 'SPORTS'
        : 'OVERALL';
  const league = identifier(
    metadata?.league ||
      leagueTag?.slug ||
      (sport?.pattern.test(prefix) && prefix !== sport.id ? prefix : ''),
  );
  const leagueLabel = (metadata?.leagueLabel || leagueTag?.label || league.toUpperCase()).slice(
    0,
    100,
  );
  const kind = identifier(metadata?.marketType);
  const fallback = /^spread:|handicap/i.test(row.title)
    ? 'spread'
    : /\bO\/U\b|^total[s]?:/i.test(row.title)
      ? 'total'
      : /\b(?:game|map)\s*\d+\s+winner|match winner/i.test(row.title)
        ? 'moneyline'
        : '';
  const market =
    ({ spreads: 'spread', totals: 'total' } as Record<string, string>)[kind] ?? (kind || fallback);
  return {
    category,
    sport: sport?.id ?? '',
    sportLabel: sport?.label ?? '',
    league,
    leagueLabel,
    market,
    marketLabel: marketLabels[market] ?? market.replaceAll('-', ' '),
  };
}

export type RecommendationPosition = PolymarketProfile['positions'][number] &
  RecommendationClassification;

export type RecommendationMetricRow = RecommendationClassification & {
  days: RecommendationFilters['days'];
  complete: boolean;
  metrics: RecommendationMetrics;
};

function summarize(rows: RecommendationPosition[], from: number) {
  const weeks = new Map<number, number>();
  const curve = new Map([[from - 1, 0]]);
  let profit = 0;
  let invested = 0;
  let units = 0;
  let peak = 0;
  let drawdown = 0;
  let gross = 0;
  let best = 0;
  let positions = 0;
  for (const row of rows) {
    if (row.activityAt === null || row.pnl === null || row.entryCost === null || row.entryCost <= 0)
      continue;
    const result = row.pnl / row.entryCost;
    if (!Number.isFinite(result)) continue;
    profit += row.pnl;
    invested += row.entryCost;
    units += result;
    peak = Math.max(peak, units);
    drawdown = Math.max(drawdown, peak - units);
    gross += Math.max(0, result);
    best = Math.max(best, result);
    const day = Math.floor(row.activityAt / daySeconds);
    const week = Math.floor((day + 3) / 7);
    weeks.set(week, (weeks.get(week) ?? 0) + result);
    curve.set(day * daySeconds, units);
    positions++;
  }
  return {
    positions,
    profit,
    invested,
    roi: invested > 0 ? profit / invested : null,
    units,
    drawdown,
    positiveWeeks: [...weeks.values()].filter((value) => value > 0).length,
    activeWeeks: weeks.size,
    bestShare: gross > 0 ? best / gross : null,
    curve: [...curve].map(([at, units]) => ({ at, units })),
  };
}

const overall: RecommendationClassification = {
  category: 'OVERALL',
  sport: '',
  sportLabel: '',
  league: '',
  leagueLabel: '',
  market: '',
  marketLabel: '',
};

export function calculateRecommendationHistory(
  positions: RecommendationPosition[],
  options: {
    now: number;
    exhausted: boolean;
    ordered: boolean;
    coveredFrom: number | null;
    openPositions?: RecommendationPosition[];
  },
): RecommendationMetricRow[] {
  const latest = new Map<string, RecommendationPosition>();
  for (const row of positions) {
    const previous = latest.get(row.tokenId);
    if (!previous || (row.activityAt ?? -1) > (previous.activityAt ?? -1))
      latest.set(row.tokenId, row);
  }
  const ordered = [...latest.values()].sort(
    (a, b) => (a.activityAt ?? -1) - (b.activityAt ?? -1) || a.tokenId.localeCompare(b.tokenId),
  );
  const undated = ordered.some((row) => row.activityAt === null);
  const observations = [
    ...ordered.map((row) => ({ row, closed: true })),
    ...(options.openPositions ?? []).map((row) => ({ row, closed: false })),
  ];
  return recommendationDays.flatMap((days) => {
    const from = recommendationStart(options.now, days);
    const covered =
      !undated &&
      (options.exhausted ||
        (options.ordered && options.coveredFrom !== null && options.coveredFrom < from));
    const groups = new Map<
      string,
      {
        segment: RecommendationClassification;
        rows: RecommendationPosition[];
        lastActivity: number | null;
      }
    >();
    groups.set('OVERALL|||', { segment: overall, rows: [], lastActivity: null });
    for (const { row, closed } of observations) {
      if (row.activityAt === null || row.activityAt < from || row.activityAt > options.now / 1000)
        continue;
      for (const category of new Set(['OVERALL', row.category] as const)) {
        for (const sport of new Set(['', row.sport])) {
          for (const league of new Set(['', row.league])) {
            for (const market of new Set(['', row.market])) {
              const key = [category, sport, league, market].join('|');
              const group = groups.get(key);
              if (group) {
                if (closed) group.rows.push(row);
                group.lastActivity = Math.max(group.lastActivity ?? 0, row.activityAt);
              } else
                groups.set(key, {
                  segment: {
                    category,
                    sport,
                    league,
                    market,
                    sportLabel: sport ? row.sportLabel : '',
                    leagueLabel: league ? row.leagueLabel : '',
                    marketLabel: market ? row.marketLabel : '',
                  },
                  rows: closed ? [row] : [],
                  lastActivity: row.activityAt,
                });
            }
          }
        }
      }
    }
    return [...groups.values()].map(({ segment, rows, lastActivity }) => {
      const metrics = { ...summarize(rows, from), lastActivity };
      return { ...segment, days, complete: covered && metrics.positions === rows.length, metrics };
    });
  });
}

export function matchesRecommendationFilters(
  row: RecommendationClassification,
  { category, sport, league, market }: RecommendationFilters,
) {
  return (
    (category === 'OVERALL' || category === row.category) &&
    (!sport || sport === row.sport) &&
    (!league || league === row.league) &&
    (!market || market === row.market)
  );
}

export function summarizeRecommendationBot(
  real: PolymarketPaperStateUpdate['state']['real'],
  wallet: string,
  filters: RecommendationFilters,
  marketOf: (token: string) => RecommendationClassification | undefined,
  now: number,
): RecommendationBotMetrics {
  const from = recommendationStart(now, filters.days) * 1000;
  const inRange = (ms: number) => ms >= from && ms <= now;
  const matches = (row: {
    wallet: string;
    token: string;
    market: string;
    sport?: string | undefined;
  }) =>
    row.wallet.toLowerCase() === wallet &&
    matchesRecommendationFilters(
      marketOf(row.token) ?? classifyRecommendationMarket({ title: row.market, sport: row.sport }),
      filters,
    );
  const entries = (real?.entries ?? []).filter(matches);
  const confirmed = new Map(
    entries.filter((row) => inRange(row.executedAt ?? row.at)).map((row) => [row.id, row]),
  );
  const filledIds = new Set(entries.map((row) => row.id));
  const declined = new Map(
    (real?.rejected ?? [])
      .filter((row) => matches(row) && inRange(row.decisionAt ?? row.at) && !filledIds.has(row.id))
      .map((row) => [row.id, row]),
  );
  const decided = new Set([...entries, ...(real?.rejected ?? [])].map((row) => row.id));
  const blocked = new Set(
    (real?.blockedSignals ?? [])
      .filter((row) => matches(row) && inRange(row.decisionAt ?? row.at) && !decided.has(row.id))
      .map((row) => row.id),
  );
  const reasons = new Map<string, number>();
  for (const { reason } of declined.values()) {
    const label = reason?.trim() || 'Motivo indisponível';
    reasons.set(label, (reasons.get(label) ?? 0) + 1);
  }
  const settled = entries.filter(
    (row) => row.pnl !== undefined && row.settledAt !== undefined && inRange(row.settledAt),
  );
  const realizedCost = settled.reduce((sum, row) => sum + row.stake + (row.entryFees ?? 0), 0);
  const realizedPnl = settled.length ? settled.reduce((sum, row) => sum + row.pnl!, 0) : null;
  const opened = [...confirmed.values()];
  const odds = opened.filter(
    (row) => row.signalOdd !== undefined && row.signalOdd > 0 && row.odd > 0,
  );
  const delays = opened.flatMap((row) =>
    row.signalAt !== undefined && row.executedAt !== undefined && row.executedAt >= row.signalAt
      ? [(row.executedAt - row.signalAt) / 1000]
      : [],
  );
  const fees = opened.flatMap((row) => (row.entryFees === undefined ? [] : [row.entryFees]));
  return {
    signals: confirmed.size + declined.size,
    confirmed: confirmed.size,
    rejected: declined.size,
    reasons: [...reasons]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    oddsSamples: odds.length,
    meanSignalOdd: odds.length
      ? odds.reduce((sum, row) => sum + row.signalOdd!, 0) / odds.length
      : null,
    meanExecutedOdd: odds.length ? odds.reduce((sum, row) => sum + row.odd, 0) / odds.length : null,
    meanOddChange: odds.length
      ? odds.reduce((sum, row) => sum + row.odd - row.signalOdd!, 0) / odds.length
      : null,
    latencySamples: delays.length,
    meanLatencySeconds: delays.length
      ? delays.reduce((sum, n) => sum + n, 0) / delays.length
      : null,
    realizedCount: settled.length,
    realizedPnl,
    realizedRoi: realizedPnl !== null && realizedCost > 0 ? realizedPnl / realizedCost : null,
    blocked: blocked.size,
    knownEntryFees: fees.length ? fees.reduce((sum, n) => sum + n, 0) : null,
    feeSamples: fees.length,
  };
}
