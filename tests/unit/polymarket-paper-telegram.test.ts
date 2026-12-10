import { expect, it } from 'vitest';
import type { RealPosition } from '../../packages/shared/src/polymarket-trades.js';
import { paperTelegramMessages } from '../../apps/worker/src/polymarket-paper-telegram.js';

it('reports the preceding São Paulo day at midnight and groups settled P&L by wallet', () => {
  const midnight = Date.parse('2026-12-07T03:00:00Z');
  const entry = {
    id: 'one',
    token: '123',
    wallet: '0x' + '1'.repeat(40),
    market: 'Aurora × Central',
    side: 'Aurora',
    trader: 'alpha_odds',
    at: midnight - 60000,
    odd: 2,
    stake: 5,
    pnl: 5,
    settledAt: midnight - 30000,
  };
  const messages = paperTelegramMessages(
    { settings: {}, startedAt: 1, entries: [entry] },
    midnight,
  );
  expect(messages).toEqual([]);
  const real = paperTelegramMessages(
    {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: 1, entries: [{ ...entry, shares: 10, orderId: 'order-one' }] },
    },
    midnight,
  );
  expect(real.map(({ key }) => key)).toEqual([
    'real:entry:one',
    'real:close:one',
    'real:report:' + midnight + ':0',
  ]);
  expect(real[1]?.text).toContain('Cashout confirmado · Dinheiro real');
  expect(real[2]?.text).toMatch(/Resumo do dia.*Dinheiro real/);
  expect(real[2]?.text).toContain('Resumo do dia · 2026-12-06');
  expect(real[2]?.text).toMatch(/alpha_odds · 1 encerradas · .*5,00/);
  expect(
    paperTelegramMessages({ settings: {}, startedAt: 1, entries: [entry] }, midnight + 300000),
  ).toEqual([]);
});

it('keeps Brasília game time separate from entry, sale and settlement times across midnight UTC', () => {
  const now = Date.parse('2026-12-09T04:30:00Z');
  const row = {
    id: 'game',
    token: '42',
    wallet: '0x' + '1'.repeat(40),
    market: 'A × B',
    side: 'A',
    trader: 'Tipster',
    at: now - 3600000,
    executedAt: now - 3600000,
    odd: 2,
    stake: 5,
    shares: 10,
    orderId: 'o1',
    timing: { startsAt: '2026-12-09T01:30:00Z', phase: 'live' as const },
    targetSale: { at: now - 60000, received: 1.998, shares: 2, orderId: 'partial' },
  };
  const messages = (entry: RealPosition) =>
    paperTelegramMessages(
      {
        settings: {},
        startedAt: null,
        entries: [],
        real: { requestedAt: 1, entries: [entry] },
      },
      now,
    );
  const openingAndSale = messages(row);
  expect(openingAndSale.map((message) => message.kind)).toEqual(['entry', 'sale']);
  for (const message of [...openingAndSale, ...messages({ ...row, pnl: 2, settledAt: now })])
    expect(message.text).toContain('Data e hora do evento · 08/12/2026, 22:30 (Brasília)');
  const legacy = { ...row, timing: undefined };
  const adjusted = paperTelegramMessages(
    {
      settings: {},
      startedAt: null,
      entries: [],
      real: {
        requestedAt: 1,
        entries: [legacy],
        annotations: {
          o1: { label: '', note: '', sport: '', startsAt: '2026-12-09T00:45:00Z' },
        },
      },
    },
    now,
  );
  expect(adjusted[0]?.text).toContain('08/12/2026, 21:45 (Brasília)');
  expect(messages({ ...legacy, eventDate: '2026-12-09' })[0]?.text).toContain(
    '09/12/2026 · Hora a definir',
  );
  expect(
    messages({ ...legacy, pnl: 2, settledAt: now }).find((message) => message.kind === 'close')
      ?.text,
  ).toContain('Data e hora do evento · Horário do jogo indisponível');
});

it('queues a real opening recovered well after the signal and uses execution time in the message', () => {
  const now = Date.parse('2026-12-07T18:30:00Z');
  const messages = paperTelegramMessages(
    {
      settings: {},
      startedAt: null,
      entries: [],
      real: {
        requestedAt: 1,
        entries: [
          {
            id: 'recovered',
            token: '123',
            wallet: '0x' + '1'.repeat(40),
            market: 'Aurora × Central',
            side: 'Aurora',
            trader: 'alpha_odds',
            at: now - 48 * 3600000,
            executedAt: now - 20 * 60000,
            confirmedAt: now,
            odd: 2,
            stake: 5,
            shares: 10,
            orderId: 'order-recovered',
          },
        ],
      },
    },
    now,
  );
  expect(messages.map(({ key }) => key)).toEqual(['real:entry:recovered']);
  expect(messages[0]?.text).toContain('15:10');
});
