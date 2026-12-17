import { expect, it } from 'vitest';
import { marketSchedule, roundStart } from '../../packages/shared/src/market-schedule.js';
import { classifyTrial, schedulePatch, trialMarkets } from '../../apps/worker/src/trial-markets.js';

const instant = '2026-12-18T00:30:00.000Z';
const pick = { slug: '', market: 'A vs B', category: 'Outros mercados' };
const round = 'eth-updown-15m-' + Date.parse(instant) / 1000;

it('normalizes market times with a timezone and rejects impossible dates and disagreements', () => {
  expect(
    marketSchedule({
      gameStartTime: '2026-12-18 00:30:00+00',
      eventStartTime: '2026-12-17T21:30:00-03:00',
    }),
  ).toEqual({ schedule: 'game', start: instant });
  expect(marketSchedule({ eventStartTime: instant })).toEqual({
    schedule: 'market',
    start: instant,
  });
  expect(marketSchedule({ events: [{ startTime: instant }] })).toEqual({
    schedule: 'event',
    start: instant,
  });
  for (const value of ['2026-02-30T10:00:00Z', '2026-01-02', '2026-12-17T10:00:00', 'bad'])
    expect(marketSchedule({ eventStartTime: value })).toEqual({ schedule: 'pending' });
  expect(
    marketSchedule({ gameStartTime: instant, events: [{ startTime: '2026-12-18T02:30:00Z' }] }),
  ).toEqual({ schedule: 'conflict' });
  expect(
    marketSchedule({ question: 'A vs B - Map 2 Winner', events: [{ startTime: instant }] }),
  ).toEqual({ schedule: 'pending' });
  expect(marketSchedule({ events: [{ startTime: instant }, { startTime: instant }] })).toEqual({
    schedule: 'conflict',
  });
});

it('separates contract rounds from price predictions and futures without guessing from titles', () => {
  expect(roundStart(round)).toBe(instant);
  expect(roundStart(round + '1')).toBeUndefined();
  expect(marketSchedule({ slug: round })).toEqual({ schedule: 'round', start: instant });
  expect(marketSchedule({ question: round })).toEqual({ schedule: 'pending' });
  for (const slug of [
    'what-price-will-bitcoin-hit-in-december-2026',
    'epl-2027-champion',
    'lol-lpl-2027-split-1-winner',
  ])
    expect(marketSchedule({ events: [{ slug }] })).toEqual({ schedule: 'flexible' });
  expect(marketSchedule({ slug: 'cs2-a-b-2026-12-18' })).toEqual({ schedule: 'pending' });
  expect(classifyTrial(round, 'ETH')).toBe('Outras criptos');
  expect(classifyTrial('bkarg-aaa-bbb-2026-12-18', 'A vs B')).toBe('Basquete');
  expect(classifyTrial('unknown', '??')).toBe('Outros mercados');
});

it('uses the measurement window of an exact daily weather contract, never its listing date', () => {
  const slug = 'highest-temperature-in-manila-on-december-15-2026';
  const parent = { slug, startTime: '2026-12-12T11:00:33Z' };
  const eventStartTime = '2026-12-14T16:00:00Z';
  const info = { slug: slug + '-31c', eventStartTime, events: [parent] };
  expect(marketSchedule(info)).toEqual({ schedule: 'market', start: '2026-12-14T16:00:00.000Z' });
  expect(classifyTrial(slug, '')).toBe('Clima');
  for (const patch of [
    { slug: 'another-city-31c' },
    { gameStartTime: '2026-12-12T11:00:33Z' },
    { eventStartTime: '2026-12-14T16:01:00Z' },
    { eventStartTime: '2026-12-16T16:00:00Z' },
    { events: [{ ...parent, startTime: '2026-12-14T17:00:00Z' }] },
  ])
    expect(marketSchedule({ ...info, ...patch })).toEqual({ schedule: 'conflict' });
  expect(classifyTrial('nlc-gvv-fey-2026-12-16', '')).toBe('Futebol');
  expect(classifyTrial('sui-bsc-zrh-2026-12-16', '')).toBe('Futebol');
  expect(classifyTrial('snhl-a-b-2026-12-16', '')).toBe('Hóquei');
  expect(classifyTrial('sui-random', '')).toBe('Outros mercados');
});

it('preserves known manual values and refuses a conflicting contract or token', () => {
  const times = new Map();
  const row = {
    clobTokenIds: '["12","13"]',
    eventStartTime: instant,
    events: [{ slug: 'cs2-a-b' }],
  };
  const meta = trialMarkets([row], ['12'], 1, times).get('12');
  expect(times.size).toBe(1);
  expect(schedulePatch(pick, times.get('12'), meta)).toMatchObject({
    start: instant,
    category: 'Counter-Strike 2',
  });
  const manual = { ...pick, start: '2026-01-11T01:00:00Z', category: 'Manual' };
  expect({ ...manual, ...schedulePatch(manual, times.get('12'), meta) }).toMatchObject(manual);
  expect(schedulePatch({ ...pick, slug: 'different' }, times.get('12'), meta)).toEqual({
    schedule: 'conflict',
  });
  expect(trialMarkets([row, row], ['12'], 1, times).size).toBe(0);
  expect(times.get('12')).toEqual({ schedule: 'conflict' });
  expect(
    schedulePatch({ ...pick, slug: round }, { schedule: 'unavailable' }, undefined),
  ).toMatchObject({ start: instant, schedule: 'round' });
});
