export type PaperFee = { rate: number; exponent: number };
function executionFee(fee: PaperFee | undefined, shares: number, price: number) {
  if (!fee?.rate) return 0;
  return (
    Math.round(shares * fee.rate * Math.pow(price * (1 - price), fee.exponent) * 100000) / 100000
  );
}

type Level = { price: string; size: string };

export function paperBookFill(
  asks: readonly Level[],
  stake: number,
  minShares: number,
  minOdd: number,
  maxOdd: number,
  minAfterDrop: number,
  fee?: PaperFee,
  onDepth?: (lowestOdd: number) => void,
) {
  const levels = asks
    .map(({ price, size }) => ({ price: Number(price), size: Number(size) }))
    .filter(({ price, size }) => price > 0 && price <= 1 && size > 0)
    .sort((a, b) => a.price - b.price);
  let remaining = stake;
  let shares = 0;
  let fees = 0;
  for (const { price, size } of levels) {
    if (1 / price + 1e-9 < Math.max(minOdd, minAfterDrop)) break;
    const spend = Math.min(remaining, price * size);
    shares += spend / price;
    fees += executionFee(fee, spend / price, price);
    remaining -= spend;
    if (remaining <= 1e-9) {
      onDepth?.(1 / price);
      break;
    }
  }
  if (remaining > 1e-9) return { reason: 'Liquidez insuficiente dentro da odd permitida.' };
  if (shares < minShares) return { reason: 'Quantidade abaixo do mínimo do mercado.' };
  const odd = shares / stake;
  if (odd > maxOdd + 1e-9) return { reason: 'Odd acima do máximo configurado.' };
  return fee ? { odd, fees } : { odd };
}

export function paperBookExit(
  bids: readonly Level[],
  shares: number,
  minShares: number,
  minPrice: number,
  fee?: PaperFee,
) {
  const levels = bids
    .map(({ price, size }) => ({ price: Number(price), size: Number(size) }))
    .filter(({ price, size }) => price > 0 && price <= 1 && price >= minPrice && size > 0)
    .sort((a, b) => b.price - a.price || b.size - a.size);
  const fingerprint = JSON.stringify(levels);
  let remaining = shares;
  let proceeds = 0;
  for (const level of levels) {
    const filled = Math.min(remaining, level.size);
    proceeds += filled * level.price - executionFee(fee, filled, level.price);
    remaining -= filled;
    if (remaining <= 1e-9) break;
  }
  const filled = shares - remaining;
  if (filled <= 1e-9 || filled + 1e-9 < minShares) return null;
  return { filled, proceeds, fingerprint };
}
