import { classifyRecommendationMarket, type SpecialtyFamily } from '@stakeframe/shared';
import { cryptoPrice, fixtureSport, otherTopic, seasonMarket } from './trial-topics.js';
import type { Observation } from './trial-risk.js';

const otherFootball = new Set(['ere', 'nor', 'ukr1', 'cdr', 'aze1', 'gre1']);
const digital =
  /^(?:eth|ethereum|sol|solana|doge|dogecoin|xrp|bnb|hype|hyperliquid|ada|cardano|ltc|litecoin|sui|zec|zecash|usdc|usdt|crypto)$/i;
const game = new Set([
  'Counter-Strike 2',
  'Dota 2',
  'League of Legends',
  'Outros e-sports',
  'Valorant',
]);
const athletics = new Set([
  'Futebol',
  'Basquete',
  'Tênis',
  'Tênis de mesa',
  'Futebol americano',
  'Hóquei',
  'Beisebol',
  'MMA',
  'Boxe',
  'Críquete',
  'Rúgbi',
  'Xadrez',
  'Dardos',
  'Automobilismo',
]);
export const five = 'Bitcoin · 5 min';
export const unclear = 'Bitcoin · rodada incerta';

// Only allow a verified, unexpired five-minute contract to influence a frozen comparison.
export function comparable(p: Observation, category: string) {
  return category !== unclear && (category !== five || (!!p.round && p.at < p.round + 300000));
}

// A displayed interval is not a verified contract. Never manufacture a round ID from a title.
function looksLikeFive(title: string) {
  const m = title.match(
    /(?:bitcoin|btc) up or down.*?(\d{1,2}):(\d{2})(AM|PM)\s*[-–]\s*(\d{1,2}):(\d{2})(AM|PM)/i,
  );
  if (!m) return false;
  const mins = (i: number) =>
    ((Number(m[i]) % 12) + (m[i + 2]?.toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(m[i + 1]);
  return (mins(4) - mins(1) + 1440) % 1440 === 5;
}
export function discipline(p: Observation, expanded = true) {
  const title = p.market ?? '',
    slug = p.slug?.trim().toLowerCase() ?? '',
    prefix = slug.split('-')[0]!;
  const meta = classifyRecommendationMarket({ title, eventSlug: slug });
  const football =
    otherFootball.has(prefix) &&
    / vs\.? |halftime|both teams to score|exact score| win on \d{4}-/i.test(title);
  const fixture = expanded ? fixtureSport(slug) : undefined;
  const league =
    meta.leagueLabel || (football || fixture ? prefix.toUpperCase() : 'Liga não identificada');
  let category = p.category,
    family: SpecialtyFamily = 'Outros';
  const unknown = !category || ['Outros mercados', 'Sem categoria'].includes(category);
  const fillGap = expanded && unknown && !meta.sportLabel && !football && !fixture;
  const future =
    (fillGap && seasonMarket(slug)) ||
    /\b(?:futures|champion(?:ship)? winner|outright|win (?:the )?(?:20\d\d(?:[-/]\d+)? )?.*(?:championship|super bowl|stanley cup|world cup|pgl major|premier league|nba finals|mvp|ballon d.or|champions league)|win (?:the )?.{1,55} (?:season|tournament|major) 20\d\d)\b/i.test(
      title,
    );
  const bitcoin =
    category === five ||
    category === 'Bitcoin' ||
    /^btc-updown-/.test(slug) ||
    /\b(?:bitcoin|btc)\b/i.test(title);
  if (bitcoin) {
    family = 'Cripto';
    category = p.round
      ? five
      : category === five || (!slug && looksLikeFive(title))
        ? unclear
        : 'Bitcoin';
  } else if (
    unknown &&
    ((fillGap && cryptoPrice(slug, title)) ||
      digital.test(prefix) ||
      /^(?:ethereum|solana|xrp|bnb|dogecoin|hyperliquid)\b/i.test(title))
  ) {
    family = 'Cripto';
    category = 'Outras criptos';
  } else if (future) {
    family = 'Futuros';
    category = 'Mercados futuros';
  } else {
    if (unknown)
      category =
        meta.sportLabel ||
        fixture ||
        (football ? 'Futebol' : undefined) ||
        (fillGap && otherTopic(slug)) ||
        'Sem identificação';
    if (game.has(category)) family = 'E-sports';
    else if (athletics.has(category)) family = 'Esportes';
  }
  const market =
    family === 'Futuros'
      ? 'Futuro'
      : /\bup or down\b/i.test(title)
        ? 'Alta ou baixa'
        : /\bboth teams to score\b/i.test(title)
          ? 'Ambos marcam'
          : /\b(?:points|rebounds|assists|steals|strikeouts|passing yards|player props)\b/i.test(
                title,
              )
            ? 'Desempenho de jogador'
            : /^exact score\b/i.test(title)
              ? 'Placar exato'
              : meta.marketLabel ||
                (/\b(?:over|under)\s+\d/i.test(title)
                  ? 'Total'
                  : (family === 'Esportes' || family === 'E-sports') &&
                      (/^[^:?]+ vs\.? [^:?]+$/i.test(title) ||
                        /\bwin on \d{4}-\d{2}-\d{2}\?/i.test(title))
                    ? 'Vencedor'
                    : 'Mercado não identificado');
  return { category, family, league, market };
}
