import { describe, it, expect } from 'vitest';
import { discipline, five, unclear } from '../../packages/db/src/trial-discipline.js';
import { specialties } from '../../packages/db/src/trial-specialties.js';
import type { Observation } from '../../packages/db/src/trial-risk.js';
import { trialQuerySchema, type TrialGroup } from '../../packages/shared/src/index.js';

const now = Date.parse('2026-12-15T10:00:00-03:00');
function fill(o: Partial<Observation> = {}): Observation {
  return {
    token: '123',
    wallet: 'alice',
    name: 'Alice',
    market: 'Celtics vs. Spurs',
    side: 'Spurs',
    at: now - 10000,
    signal: now - 20000,
    slug: 'nba-bos-sas-2026-12-15',
    category: 'Basquete',
    price: 0.5,
    stake: 5,
    odd: 2,
    entryFee: 0.1,
    fees: 0.1,
    ...o,
  };
}
const win = fill({ settled: now - 7000, pnl: 4.8, fees: 0.2, received: 10 });
const loss = fill({
  token: '456',
  at: now - 4000,
  market: 'Spread: New York (-2.5)',
  pnl: -5.1,
  settled: now - 2000,
  received: 0,
});
const group = {
  captured: now - 30000,
  selected: ['alice', 'bob'],
  specialists: [{ category: 'Basquete', wallets: ['alice'] }],
  rules: { paperCapital: 1000 },
} as unknown as TrialGroup;
describe('specialties in the virtual trial', () => {
  it('keeps exclusive assignments, league and market filters', () => {
    expect(discipline(win)).toEqual({
      category: 'Basquete',
      family: 'Esportes',
      league: 'NBA',
      market: 'Vencedor',
    });
    expect(discipline(loss).market).toBe('Handicap');
    for (const [slug, market, expected] of [
      ['nba-final', 'Will Boston win the 2027 NBA Finals?', 'Mercados futuros'],
      ['eth-updown-5m-123', 'Ethereum Up or Down', 'Outras criptos'],
      ['', 'Unknown', 'Sem identificação'],
      ['cs2-g2', 'Counter-Strike: G2 vs NIP', 'Counter-Strike 2'],
      ['ere-fey-aja', 'Feyenoord vs. Ajax: O/U 2.5', 'Futebol'],
    ] as const)
      expect(discipline(fill({ slug, market, category: 'Outros mercados' })).category).toBe(
        expected,
      );
    const s = specialties({ league: 'NBA', marketKind: 'Handicap' }, now);
    s.push(win);
    s.push(loss);
    s.push(fill({ slug: 'wta-other', category: 'Tênis' }));
    expect(s.finish().total).toMatchObject({ closed: 1, open: 0, net: -5.1 });
    expect(trialQuerySchema.safeParse({ specialties: '1', family: 'Other' }).success).toBe(false);
  });
  it.each([
    ['efl-mnc-bra-2026-12-15-halftime-result', 'Futebol', 'EFL'],
    ['cdr-zar-fcb-2026-12-15-more-markets', 'Futebol', 'CDR'],
    ['BKEUROCUP-BAS-BAH-2026-12-15', 'Basquete', 'BKEUROCUP'],
    ['cricilt20-dub-emi-2026-12-13', 'Críquete', 'CRICILT20'],
    ['setkameua-player1-player2-2026-12-13', 'Tênis de mesa', 'SETKAMEUA'],
    ['liiga-tps-luk-2026-12-14', 'Hóquei', 'LIIGA'],
    ['pdcdarts-smi-klinge-2026-12-14', 'Dardos', 'PDCDARTS'],
  ])(
    'recognizes the date and competition in %s without a sport in the title',
    (slug, category, league) => {
      const p = fill({ slug, market: 'Spread: Team A (-1.5)', category: 'Outros mercados' });
      expect(discipline(p)).toEqual({ family: 'Esportes', category, league, market: 'Handicap' });
      const b = specialties({ family: 'Esportes', league, marketKind: 'Handicap' }, now);
      b.push(p);
      expect(b.finish().rows[0]?.cells[0]).toMatchObject({ category, original: false });
    },
  );
  it.each([
    ['what-price-will-ethereum-hit-on-december-12-2026', 'Outras criptos', 'Cripto'],
    ['uefa-champions-league-team-to-advance-to-2027-round-of-16', 'Mercados futuros', 'Futuros'],
    ['highest-temperature-in-manila-on-december-14-2026', 'Clima', 'Outros'],
    ['next-french-presidential-election', 'Política e eleições', 'Outros'],
    ['bank-of-canada-decision-in-march-2027', 'Economia', 'Outros'],
    ['h100-average-rental-price-in-january-2027', 'Tecnologia e IA', 'Outros'],
    ['us-iran-effective-ceasefire-continues', 'Geopolítica', 'Outros'],
    ['which-math-problems-will-be-solved-by-end-of-2027', 'Ciência', 'Outros'],
    ['oscars-2026-best-actor-nominations', 'Cinema e entretenimento', 'Outros'],
    ['elon-musk-of-tweets-december-14', 'Redes sociais', 'Outros'],
    ['isr-elections-2026', 'Política e eleições', 'Outros'],
    ['nor-will-it-work', 'Sem identificação', 'Outros'],
    ['what-is-next-for-ethan', 'Sem identificação', 'Outros'],
  ])('uses conservative topic evidence for %s', (slug, category, family) => {
    const pick = fill({ slug, market: 'Yes or no?', category: 'Sem categoria' });
    expect(discipline(pick)).toMatchObject({ category, family });
    expect(discipline({ ...pick, category: 'Tênis' }).category).toBe('Tênis');
  });
  it('keeps classification of frozen lists and applies the expanded rules to new captures', () => {
    const p = fill({
      slug: 'efl-mnc-bra-2026-12-15',
      market: 'Spread: Team A (-1.5)',
      category: 'Outros mercados',
    });
    const lists = [{ category: 'Futebol', wallets: ['alice'] }];
    for (const version of [1, 2]) {
      const b = specialties({}, now, {
        ...group,
        specialistsByDiscipline: lists,
        ...(version === 2 ? { disciplineVersion: 2 as const } : {}),
      });
      b.push(p);
      const c = b.finish().categories[0]!;
      expect(c.category).toBe(version === 2 ? 'Futebol' : 'Sem identificação');
      expect(c.duel?.specialists.entries).toBe(version === 2 ? 1 : undefined);
    }
    expect(
      discipline({ ...p, slug: '', market: 'Will Solana dip to $150 on December 12?' }).category,
    ).toBe('Outras criptos');
    expect(discipline({ ...p, slug: '', market: 'Will Solana be mentioned?' }).category).toBe(
      'Sem identificação',
    );
  });
  it('isolates repeated labels by event, category and verified round', () => {
    const b = specialties({}, now);
    const p = fill({
      slug: 'efl-mnc-bra-2026-12-15',
      market: 'Spread: Home (-1.5)',
      category: 'Outros mercados',
    });
    b.push(p);
    b.push({ ...p, slug: 'bkaba-abc-xyz-2026-12-15' });
    b.push({ ...p, category: 'Tênis' });
    const btc = fill({ category: five, slug: '', market: 'Bitcoin Up or Down' });
    b.push(btc);
    b.push({ ...btc, round: now - 60000 });
    const result = b.finish();
    expect(result.categories.map((c) => c.category).sort()).toEqual(
      ['Basquete', 'Futebol', 'Tênis', five, unclear].sort(),
    );
    expect(result.total).toMatchObject({ open: 5, bitcoin: { known: 1, unknown: 1 } });
  });
  it('reconciles totals, settlement order, missing links, grouping and pending days across categories', () => {
    const s = specialties({}, now);
    s.push({ ...win, slug: win.slug + '-more-markets' });
    s.push(loss);
    s.push(
      fill({ category: 'Dota 2', slug: 'dota-game', token: '789', start: '2026-12-16T15:00:00Z' }),
    );
    s.push(fill({ wallet: 'bob', slug: '', category: 'Sem categoria', market: 'Unknown' }));
    const d = s.finish(),
      a = d.rows[0]!;
    for (const k of ['closed', 'open', 'net', 'cost', 'exposure', 'fees'] as const) {
      expect(d.categories.reduce((sum, c) => sum + c.stats[k], 0)).toBeCloseTo(d.total[k]);
      expect(d.rows.reduce((sum, r) => sum + r.total[k], 0)).toBeCloseTo(d.total[k]);
      expect(a.cells.reduce((sum, c) => sum + c.stats[k], 0)).toBeCloseTo(a.total[k]);
    }
    expect(a.total).toMatchObject({
      closed: 2,
      open: 1,
      days: 2,
      pending: 2,
      profitable: 0,
      events: 2,
    });
    expect(a.total.drawdown).toBeCloseTo(5.1);
    expect(a.total.concentration).toBeCloseTo(2 / 3);
    expect(d.total.concentration).toBeNull();
    expect(d.total.fees).toBeCloseTo(0.5);
    expect(d.total.cost).toBeCloseTo(10.2);
    expect(d.total.net).toBeCloseTo(-0.3);
  });
  it('keeps the captured list even when no specialist qualifies under the new rules', () => {
    const s = specialties({}, now, { ...group, specialistsByDiscipline: [] });
    s.push(win);
    expect(s.finish().categories[0]?.duel).toBeUndefined();
    const old = specialties({}, now, group);
    old.push(win);
    old.push({ ...win, market: 'Will Boston win the 2027 NBA Finals?' });
    const columns = old.finish().categories;
    expect(columns.find((c) => c.category === 'Basquete')?.duel?.specialists.entries).toBe(1);
    expect(columns.find((c) => c.category === 'Mercados futuros')?.duel).toBeUndefined();
    expect(
      discipline(
        fill({ market: 'What is the future of space?', slug: '', category: 'Outros mercados' }),
      ).family,
    ).toBe('Outros');
  });
  it('compares independent banks after capture and rejects unverified copies only in the duel', () => {
    for (const strict of [false, true]) {
      const s = specialties(strict ? { verified: '1' } : {}, now, group);
      s.push({ ...win, signal: now - 30001 });
      s.push({
        ...win,
        lab: { bookAt: win.at - 1, seen: win.at - 2, snapshot: 'x', capacity: 1 } as NonNullable<
          Observation['lab']
        >,
      });
      s.push({ ...loss, wallet: 'bob' });
      const d = s.finish(),
        duel = d.categories[0]!.duel!;
      expect(d.excluded).toBe(1);
      expect(d.total.closed).toBe(2);
      expect(duel.common).toBe(1);
      expect(duel.general.entries).toBe(strict ? 1 : 2);
      expect(duel.specialists).toMatchObject({ entries: 1, net: 4.8, cash: 1004.8 });
      expect(duel.general.cash).toBeCloseTo(strict ? 1004.8 : 999.7);
    }
  });
  it('separates unknown rounds, tracks actual delays and excludes expired contracts at the exact boundary', () => {
    const at = now - 8000,
      round = now - 280000;
    const p = fill({
      category: five,
      slug: 'btc-updown-5m-' + round / 1000,
      round,
      signal: at - 3000,
      at,
      exitQuote: { at, proceeds: 1, price: 0.1 },
    });
    const missing = fill({
      category: 'Bitcoin',
      slug: '',
      market: 'Bitcoin Up or Down - December 12, 11:55PM-12:00AM ET',
    });
    expect(discipline(missing).category).toBe(unclear);
    expect(
      discipline({ ...missing, market: 'Bitcoin Up or Down - December 12, 11:45PM-12:00AM ET' })
        .category,
    ).toBe('Bitcoin');
    const s = specialties({ family: 'Cripto' }, now, {
      ...group,
      specialists: [{ category: five, wallets: ['alice'] }],
    });
    s.push(p);
    s.push({
      ...p,
      token: 'late',
      round: at - 300000,
      slug: 'btc-updown-5m-' + (at - 300000) / 1000,
    });
    s.push(missing);
    const d = s.finish();
    expect(d.total.bitcoin).toMatchObject({
      known: 2,
      unknown: 1,
      nearEnd: 1,
      late: 1,
      delay: 3,
      secondsLeft: 28,
      tradable: 1,
      quoted: 1,
    });
    expect(d.categories.find((c) => c.category === five)?.duel?.general.entries).toBe(1);
  });
});
