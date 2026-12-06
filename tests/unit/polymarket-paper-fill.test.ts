import { describe, expect, it } from 'vitest';
import { paperBookExit, paperBookFill } from '../../apps/web/src/product/polymarket-paper-fill.js';

describe('simulated book sales', () => {
  it('takes the highest bids first and calculates proceeds from executable prices', () => {
    const fill = paperBookExit(
      [
        { price: '0.4', size: '100' },
        { price: '0.6', size: '5' },
      ],
      10,
      1,
      0,
    );
    expect(fill?.filled).toBe(10);
    expect(fill?.proceeds).toBe(5);
  });

  it('keeps unmatched shares open when the price floor prevents a complete sale', () => {
    const fill = paperBookExit(
      [
        { price: '0.6', size: '4' },
        { price: '0.3', size: '20' },
      ],
      10,
      1,
      0.5,
    );
    expect(fill?.filled).toBe(4);
    expect(fill?.proceeds).toBeCloseTo(2.4);
  });

  it('waits when there is no liquidity or the market minimum is unavailable', () => {
    expect(paperBookExit([], 10, 1, 0)).toBeNull();
    expect(paperBookExit([{ price: '0.5', size: '0.5' }], 10, 1, 0)).toBeNull();
  });
});

it('includes taker fees at each execution price', () => {
  const levels = [
    { price: '0.5', size: '5' },
    { price: '0.75', size: '10' },
  ];
  const fee = { rate: 0.05, exponent: 1 };
  expect(paperBookFill(levels, 6.25, 1, 1, 3, 0, fee).fees).toBeCloseTo(0.10938);
  expect(paperBookExit(levels, 10, 1, 0, fee)?.proceeds).toBeCloseTo(7.40625);
});
