import type { RealPosition } from '@stakeframe/shared';
import { uniquePositions, walletWindow, type Snapshot, type Entry } from './central-model.js';

const hourInBrazil = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  hourCycle: 'h23',
});
export const hours = ['00–04h', '04–08h', '08–12h', '12–16h', '16–20h', '20–24h'];
export const bands = ['< 1,50', '1,50 a <2', '2 a <3', '≥ 3,00'];
export function hourlyGrid(rows: Entry[]) {
  const cells = hours.map(() => bands.map(() => [] as Entry[]));
  let included = 0;
  for (const r of rows) {
    if (
      r.open ||
      r.residual ||
      r.net == null ||
      r.odd == null ||
      r.time == null ||
      !Number.isFinite(r.time)
    )
      continue;
    const hour = Number(hourInBrazil.format(r.time));
    const band = r.odd < 1.5 ? 0 : r.odd < 2 ? 1 : r.odd < 3 ? 2 : 3;
    cells[Math.floor(hour / 4)]![band]!.push(r);
    included++;
  }
  return { cells, included };
}

export function equitySeries(state?: Snapshot | null) {
  const { wallet, from } = walletWindow(state);
  const history = state?.real?.dailyEquity;
  if (!wallet || !history || history.wallet.toLowerCase() !== wallet) return [];
  return history.samples.filter((sample) => sample.checkedAt >= from);
}

const day = 86_400_000;
function timeBetween(start?: number, end?: number) {
  return start != null && end != null && end >= start ? [end - start] : [];
}
function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  const n = values.length;
  const mid = Math.floor(n / 2);
  return {
    count: n,
    median: !n ? null : (values[mid]! + values[Math.floor((n - 1) / 2)]!) / 2,
    p90: values[Math.ceil(n * 0.9) - 1] ?? null,
  };
}

function stages() {
  return [
    ['Sinal até coleta', (r: RealPosition) => timeBetween(r.signalAt, r.observedAt)],
    ['Coleta até decisão', (r: RealPosition) => timeBetween(r.observedAt, r.decisionAt)],
    ['Decisão até confirmação', (r: RealPosition) => timeBetween(r.decisionAt, r.confirmedAt)],
    ['Sinal até confirmação', (r: RealPosition) => timeBetween(r.signalAt, r.confirmedAt)],
  ] as const;
}
export function diagnostics(state: Snapshot | null | undefined, now: number) {
  const { from, blocked } = walletWindow(state);
  const start = now - day;
  const rows = uniquePositions(state).filter(
    (r) =>
      r.confirmedAt != null && r.confirmedAt >= Math.max(from, start - day) && r.confirmedAt <= now,
  );
  const recent = rows.filter((r) => r.confirmedAt! >= start);
  const prior = rows.filter((r) => r.confirmedAt! < start);
  const latency = stages().map(([label, measure]) => ({
    label,
    current: distribution(recent.flatMap(measure)),
    previous: distribution(prior.flatMap(measure)),
  }));
  const reasons = new Map<string, number>();
  let count = 0;
  if (!blocked)
    for (const entry of state?.real?.rejected ?? []) {
      const when = entry.decisionAt;
      if (when == null || when < Math.max(start, from) || when > now) continue;
      const reason = entry.reason || 'Sem motivo registrado';
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      count++;
    }
  return { latency, count, reasons: [...reasons].sort((a, b) => b[1] - a[1]) };
}
