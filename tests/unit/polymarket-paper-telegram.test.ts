import { expect, it } from 'vitest';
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
  expect(messages.map(({ key }) => key)).toEqual([
    'entry:one',
    'close:one',
    'report:' + midnight + ':0',
  ]);
  expect(messages[2]?.text).toContain('Resumo do dia · 2026-12-06');
  expect(messages[2]?.text).toMatch(/alpha_odds · 1 encerradas · .*5,00/);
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
  expect(
    paperTelegramMessages({ settings: {}, startedAt: 1, entries: [entry] }, midnight + 300000),
  ).toEqual([]);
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
