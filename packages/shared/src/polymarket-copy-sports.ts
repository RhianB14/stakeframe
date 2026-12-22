import { z } from 'zod';

export const sports = [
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

export const esports = [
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

export const copySportOptions = [...sports, ...esports];
export const copySportSchema = z.enum(copySportOptions.map(({ id }) => id));
export type CopySport = z.infer<typeof copySportSchema>;
export const copySportsSchema = z
  .array(copySportSchema)
  .min(1)
  .max(copySportOptions.length)
  .refine((values) => new Set(values).size === values.length)
  .nullable();

export const favoriteCopyRuleSchema = z.strictObject({
  paused: z.boolean(),
  sports: copySportsSchema,
});
export type FavoriteCopyRule = z.infer<typeof favoriteCopyRuleSchema>;
export const favoriteCopyChangeSchema = z.strictObject({
  id: z.uuid(),
  before: favoriteCopyRuleSchema,
  after: favoriteCopyRuleSchema,
});
export type FavoriteCopyChange = z.infer<typeof favoriteCopyChangeSchema>;

// A real-money allowlist needs an unambiguous classification. Never infer
// a sport from a team name or from words in the middle of a market title.
export function identifyCopySport(
  eventSlug: string,
  market: string,
  tags: { slug: string; label: string }[],
): CopySport | undefined {
  const matches = new Set<CopySport>();
  const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, '-');
  const slug = key(eventSlug);
  const prefix =
    ['american-football', 'counter-strike', 'league-of-legends', 'rocket-league'].find(
      (s) => slug === s || slug.startsWith(s + '-'),
    ) ?? slug.split('-')[0]!;
  const title = market.includes(':') ? key(market.split(':')[0]!) : '';
  const names = [prefix, title, ...tags.flatMap((tag) => [key(tag.slug), key(tag.label)])];
  // "Football" alone is used for both soccer and American football.
  for (const name of names) {
    if (!name || name === 'football') continue;
    const sport = copySportOptions.find(
      (s) => s.id === name || s.pattern.test(name) || key(s.label) === name,
    );
    if (sport) matches.add(sport.id);
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}
