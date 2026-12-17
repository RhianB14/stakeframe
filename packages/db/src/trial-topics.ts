// Additional competition codes grouped by the sport tags in
// https://gamma-api.polymarket.com/sports (15 Dec 2026). Some codes are also
// ordinary words, so use them only for a dated two-team fixture.
const competitions = [
  [
    'Futebol',
    'argpn aze1 bel2 bl3 cde cdr chl2 efl enl ere fpd gre1 gtm hr1 hun isr itc ja3 mar1 nlc nls nor per1 pt2 ptc serc sui svk1 tha1 tpe1 uae1 ukr1 uwcl ven1 wsl',
  ],
  ['Basquete', 'bkaba bkarg bkbsl bkcl bkeurocup bkisrsl bklkl bkseriea bkvtb'],
  ['Críquete', 'cricbbl criccsat20w cricilt20 cricwncl'],
  ['Hóquei', 'dehl hockeychl liiga snhl'],
  ['Dardos', 'pdcdarts'],
  ['Tênis de mesa', 'setkamecz setkamemd setkameua setkawoua'],
] as const;
const sports = new Map(
  competitions.flatMap(([sport, codes]) => codes.split(' ').map((code) => [code, sport] as const)),
);
export function fixtureSport(slug: string) {
  const match = /^([a-z0-9]+)-[a-z0-9]+-[a-z0-9]+-20\d{2}-\d{2}-\d{2}(?:-|$)/.exec(slug);
  return match ? sports.get(match[1]!) : undefined;
}

// These rules only fill gaps in the trial. No date, price or contract is
// inferred from a title. Keep isolated names and generic predictions unknown.
export function cryptoPrice(slug: string, title: string) {
  return (
    /-(?:fdv-above-.*-after-launch|launch-a-token)(?:-|$)/.test(slug) ||
    /^(?:what-price-will-|will-)(?:ethereum|eth|solana|sol|xrp|bnb|dogecoin|doge|hyperliquid|cardano|litecoin|zcash)-(?:hit|reach|dip|be-above|be-below)(?:-|$)/.test(
      slug,
    ) ||
    /^will (?:ethereum|solana|xrp|bnb|dogecoin|hyperliquid|cardano|litecoin|zcash) (?:reach|hit|dip to|be (?:above|below)) \$\d/i.test(
      title,
    )
  );
}

const futures = [
  /^(?:premier-league|serie-a|bundesliga|la-?liga|ligue-1)-(?:teams-relegated|top-\d+-finishers|last-place-finisher|20\d\d-champion)(?:-|$)/,
  /^uefa-(?:champions|europa)-league-team-to-(?:advance|finish-top)(?:-|$)/,
  /^pro-football-(?:(?:afc|nfc)-(?:north|east|south|west)-(?:winner|champion)|20\d\d-\d\d-(?:[a-z-]+-(?:leader|winner)|\d+-(?:receiving|passing|rushing)-yards))(?:-|$)/,
  /^(?:dreamleague-season-\d+-winner|liga-mx-20\d\d-(?:apertura|clausura)-champion|which-teams-will-make-the-(?:nfl|nba|nhl|mlb)-playoffs)(?:-|$)/,
];
export function seasonMarket(slug: string) {
  return futures.some((pattern) => pattern.test(slug));
}

const topics: readonly [string, RegExp][] = [
  ['Clima', /^(?:highest|lowest)-temperature-in-|^arctic-sea-ice-|-el-nino(?:-|$)/],
  [
    'Redes sociais',
    /(?:^|-)(?:of-tweets|of-truth-social-posts|peak-twitch-viewers|youtube-views|of-views-of-next-[a-z0-9]+-video)(?:-|$)/,
  ],
  ['Ciência', /(?:^|-)(?:millennium-prize|math-problems|p-vs-np|goldbach-conjecture)(?:-|$)/],
  [
    'Cinema e entretenimento',
    /(?:^|-)(?:box-office|highest-grossing-movie|rotten-tomatoes|total-domestic-gross|billboard-hot-100|top-spotify-artist|oscars-20\d\d|critics-choice-awards|avengers-doomsday|netflix-movie|netflix-show|steam-awards|gta-vi-units-sold)(?:-|$)/,
  ],
  [
    'Economia',
    /(?:^|-)(?:annual-inflation|gdp-growth|unemployment-rate|median-home-value|(?:reserve|national)-bank-decision|largest-company-end-of|net-worth-on|tesla-deliveries)(?:-|$)/,
  ],
  ['Economia', /^what-price-will-(?:xauusd|xagusd|nvda|meta|aapl|msft|tsla|amzn|googl)-hit-/],
  [
    'Economia',
    /^(?:(?:central-)?bank-of-[a-z-]+-decision|fed-decisions?|how-many-fed-rate|us-inflation|us-unemployment|us-gdp|us-cpi)(?:-|$)|(?:^|-)(?:valuation-hit|quarterly-earnings|(?:q[1-4]|20\d\d)-revenue|capex-guidance)(?:-|$)/,
  ],
  [
    'Tecnologia e IA',
    /^(?:[hb][123]00-average-rental-price-|gpt-)|(?:^|-)(?:next-claude-|nvidia-ceo-|broadcom-chip-)|(?:^|-)(?:ai-(?:models?|bubble|labs?|agent|compan(?:y|ies))|artificial-intelligence|data-center-moratorium)(?:-|$)/,
  ],
  [
    'Geopolítica',
    /(?:^|-)(?:ceasefire|peace-deal|prisoner-exchange|military-action|airspace-closure|russia-(?:capture|re-enter)|troops-enter|diplomatic-meeting|bilateral-meeting|iranian-blockade|g20-press-conference)(?:-|$)/,
  ],
  [
    'Política e eleições',
    /(?:^|-)(?:out-as-(?:secretary-of|pm-of)|leave-[a-z]+-administration|impeached|regime-falls|bills-will-become-law|votes-will-[a-z-]+-get-on-first-ballot)(?:-|$)/,
  ],
  [
    'Política e eleições',
    /(?:^|-)(?:elections?|presidential-(?:run|nominee|odds)|(?:republican|democratic)-nomination|politburo|prime-minister|approval-rating|senate-hearing|investiture-vote|government-pardon)(?:-|$)/,
  ],
];
export function otherTopic(slug: string) {
  return topics.find(([, pattern]) => pattern.test(slug))?.[0];
}

// For placeholders only. Reuse the codes from the specialties report.
export function trialTopic(slug: string, title: string) {
  if (/^(?:eth|sol|xrp|bnb|doge|hype)-updown-/.test(slug) || cryptoPrice(slug, title))
    return 'Outras criptos';
  if (seasonMarket(slug)) return 'Mercados futuros';
  return fixtureSport(slug) ?? otherTopic(slug);
}
