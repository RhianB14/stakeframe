import { z } from 'zod';

// Only an explicit offset makes a timestamp independent of the worker's zone.
const iso = z.iso.datetime({ offset: true });
function instant(value?: string | null) {
  if (!value) return;
  const normalized = value
    .trim()
    .replace(' ', 'T')
    .replace(/([+-]\d\d)$/, '$1:00');
  if (!iso.safeParse(normalized).success) return;
  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

export const scheduleFields = z.object({
  slug: z.string().nullish(),
  question: z.string().nullish(),
  gameStartTime: z.string().nullish(),
  eventStartTime: z.string().nullish(),
  events: z
    .array(
      z.object({
        slug: z.string().nullish(),
        startTime: z.string().nullish(),
      }),
    )
    .nullish(),
});
export const scheduleSource = z.enum([
  'game',
  'market',
  'event',
  'round',
  'flexible',
  'conflict',
  'pending',
  'manual',
  'unavailable',
]);
export type MarketSchedule = {
  schedule: z.infer<typeof scheduleSource>;
  start?: string;
};

// A round is encoded in the exact contract identifier, never in the displayed
// title. A daily target, listing timestamp or resolution deadline is not a start.
export function roundStart(slug: string) {
  const match = /^(?:btc|eth|sol|xrp|bnb|doge|hype)-updown-(?:5m|15m|1h|4h)-(\d{10})$/i.exec(slug);
  if (!match) return;
  const seconds = Number(match[1]);
  if (seconds % 300 || seconds < 1577836800 || seconds >= 4102444800) return;
  return new Date(seconds * 1000).toISOString();
}

function noFixedStart(slug: string) {
  return (
    /^(?:what-price-will-[a-z0-9-]+-hit-|(?:bitcoin|ethereum|solana|xrp|dogecoin|bnb)-(?:above|below|price)-on-|(?:highest|lowest)-temperature-in-|highest-grossing-movie-in-)/.test(
      slug,
    ) ||
    /-(?:opening-weekend-box-office|season-winner|division-winner|rookie-of-the-year|team-to-(?:qualify-for|make)|winning-region|split-\d+-winner|best-ai-model-end-of|average-rental-price-in)(?:-|$)/.test(
      slug,
    ) ||
    /^(?:epl|nba|nfl|nhl|mlb|mls|lol|ucl|laliga)-.*-(?:champion|mvp|top-\d+-finishers)(?:-|$)/.test(
      slug,
    ) ||
    /^mls-cup-winner-/.test(slug)
  );
}

// A temperature contract has a daily measurement window. Its parent may
// have opened days before that window. Require a matching parent, an exact
// dated contract and a clock compatible with midnight in a civil time zone.
function measurementWindow(slug: string, parent: string, start: string) {
  const date =
    /^(?:highest|lowest)-temperature-in-[a-z0-9-]+-on-([a-z]+)-(\d{1,2})-(20\d{2})$/.exec(parent);
  if (!date || !slug.startsWith(parent + '-')) return false;
  const months =
    'january february march april may june july august september october november december'.split(
      ' ',
    );
  const month = months.indexOf(date[1]!);
  const midnight = Date.UTC(Number(date[3]), month, Number(date[2]));
  const offset = (Date.parse(start) - midnight) / 60000;
  return (
    new Date(midnight).getUTCMonth() === month &&
    offset >= -840 &&
    offset <= 720 &&
    offset % 15 === 0
  );
}

export function marketSchedule(m: z.infer<typeof scheduleFields>): MarketSchedule {
  const parent = m.events?.length === 1 ? m.events[0] : undefined;
  const slug = m.slug?.toLowerCase() ?? '';
  const eventSlug = parent?.slug?.toLowerCase() ?? '';
  // Never give an individual map the scheduled time of the whole series.
  const subgame = /(?:^|[\s-])(?:map|game)[\s-]?\d+\b/i.test(slug + ' ' + (m.question ?? ''));
  const game = instant(m.gameStartTime);
  const market = instant(m.eventStartTime);
  const event = subgame ? undefined : instant(parent?.startTime);
  const round = roundStart(slug);
  const parentRound = roundStart(eventSlug);
  if (
    market &&
    event &&
    !m.gameStartTime &&
    event < market &&
    measurementWindow(slug, eventSlug, market)
  )
    return { schedule: 'market', start: market };
  if (new Set([game, market, event, round, parentRound].filter(Boolean)).size > 1)
    return { schedule: 'conflict' };
  if (game) return { schedule: 'game', start: game };
  if (market) return { schedule: 'market', start: market };
  if (round || parentRound) return { schedule: 'round', start: (round ?? parentRound)! };
  if (event) return { schedule: 'event', start: event };
  if (m.events && m.events.length > 1) return { schedule: 'conflict' };
  return { schedule: noFixedStart(eventSlug || slug) ? 'flexible' : 'pending' };
}
