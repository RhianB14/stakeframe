export const recommendationSports = [
  {
    id: 'football',
    label: 'Futebol',
    category: 'SPORTS',
    slug: /^(?:epl|ucl|uel|mls|lal|bun|lig1|sea|itsb|bra|por|chi1|col1|fif|tur|spl|mex|arg|uec)-/i,
  },
  {
    id: 'basketball',
    label: 'Basquete',
    category: 'SPORTS',
    slug: /^(?:nba|wnba|ncaab|ncaawb|cbb|euroleague|cba)-/i,
    title:
      /\b(?:Fujian Sturgeons|Guangzhou Loong Lions|Golden State Warriors|New Orleans Pelicans)\b|\bWarriors\b.+\bPelicans\b/i,
  },
  { id: 'tennis', label: 'Tênis', category: 'SPORTS', slug: /^(?:atp|wta|itf|challenger)-/i },
  {
    id: 'american-football',
    label: 'Futebol americano',
    category: 'SPORTS',
    slug: /^(?:nfl|ncaaf|cfb)-/i,
  },
  { id: 'hockey', label: 'Hóquei', category: 'SPORTS', slug: /^(?:nhl|ahl|khl)-/i },
  { id: 'baseball', label: 'Beisebol', category: 'SPORTS', slug: /^(?:mlb|npb|kbo)-/i },
  { id: 'mma', label: 'MMA', category: 'SPORTS', slug: /^(?:ufc|mma|pfl|bellator)-/i },
  { id: 'motorsport', label: 'Automobilismo', category: 'SPORTS', slug: /^(?:f1|nascar|motogp)-/i },
  {
    id: 'cs2',
    label: 'Counter-Strike 2',
    category: 'ESPORTS',
    slug: /^(?:cs2|csgo)-/i,
    title: /^Counter-Strike:|\bPGL Major\b/i,
  },
  {
    id: 'dota',
    label: 'Dota 2',
    category: 'ESPORTS',
    slug: /^(?:dota2|dota)-/i,
    title: /^Dota 2:/i,
  },
  {
    id: 'lol',
    label: 'League of Legends',
    category: 'ESPORTS',
    slug: /^lol-/i,
    title: /^League of Legends:/i,
  },
  {
    id: 'valorant',
    label: 'Valorant',
    category: 'ESPORTS',
    slug: /^(?:val|valorant)-/i,
    title: /^Valorant:/i,
  },
  {
    id: 'other-esports',
    label: 'Outros e-sports',
    category: 'ESPORTS',
    slug: /^(?:ow2|r6|rl|sc2|cod|mlbb|hok)-/i,
    title: /^(?:Overwatch|Rocket League):/i,
  },
] as const;

export function recommendationSportOf(row: { eventSlug: string; title: string }) {
  return recommendationSports.find(
    (sport) => sport.slug.test(row.eventSlug) || ('title' in sport && sport.title.test(row.title)),
  );
}
