import { trialReportSchema, type TrialReport, type TrialQuery } from '@stakeframe/shared';
import type { QueryClient } from '@tanstack/react-query';
import { fetchRanking } from './trial-transfer.js';
import { request } from './api.js';
import { currency, odds } from './polymarket-paper-engine.js';

export type Trader = TrialReport['results'][number];
export type Entry = TrialReport['latest'][number];
export type Member = NonNullable<TrialReport['members']>[number];
export type Segment = NonNullable<TrialReport['categories']>[number];
export type Row = Trader & { groups: string[] };
export type Stat = Omit<Trader, 'wallet' | 'name' | 'cash'>;
export const numberBR = (n: number) => n.toLocaleString('pt-BR');
export const cash = (n: number) => currency.format(Math.abs(n) < 0.000001 ? 0 : n);
export const signed = (n: number) => (n >= 0.005 ? '+' : '') + cash(n);
export const tone = (n: number) => (n >= 0.005 ? 'up' : n <= -0.005 ? 'down' : '');
export const ratio = (v: number, d: number) => (d ? (v / d) * 100 : null);
export const percent = (v: number, d: number) => (d ? odds.format((100 * v) / d) + '%' : '—');
export const count = (r: Pick<Stat, 'open' | 'closed'>) => r.open + r.closed;
export const groups: Record<string, string> = {
  favoritos: 'Favoritos',
  recomendacoes: 'Recomendados',
  global: 'Top 100 global',
  bitcoin: 'Bitcoin',
  btc5m: 'Bitcoin 5 min',
};
export const stamp = (t: number, seconds = false) =>
  new Date(t).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  });
export function retryText(retry: NonNullable<Entry['dataRetry']>) {
  const count = retry.retries === 1 ? '1 reconsulta' : retry.retries + ' reconsultas';
  const next = retry.nextAt ? ' · Próxima a partir de ' + stamp(retry.nextAt, true) : '';
  return count + ' · ' + retry.reason + ' às ' + stamp(retry.firstAt, true).slice(-8) + next;
}

export const emptyStat = (): Stat => ({
  open: 0,
  closed: 0,
  net: 0,
  cost: 0,
  fees: 0,
  wins: 0,
  losses: 0,
  btc: 0,
  exposure: 0,
  invested: 0,
  oddsSum: 0,
});
export function summarize(rows: Stat[]) {
  const sum = emptyStat();
  for (const row of rows) {
    for (const k of [
      'open',
      'closed',
      'net',
      'cost',
      'fees',
      'wins',
      'losses',
      'btc',
      'exposure',
      'invested',
      'oddsSum',
    ] as const)
      sum[k] = (sum[k] ?? 0) + (row[k] ?? 0);
  }
  return sum;
}
export function curveOf(points: NonNullable<TrialReport['curve']>) {
  let value = 0,
    peak = 0,
    drawdown = 0;
  const curve = points.map((p) => {
    value += p.net;
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, peak - value);
    return { ...p, value };
  });
  return { curve, drawdown };
}
export function trialRead(
  owner: string,
  query: TrialQuery = {},
  active = true,
  preview?: (report: TrialReport) => () => void,
) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v != null && v !== '') qs.set(k, String(v));
  const queryKey = ['polymarket', 'paper-trial', owner, qs.toString()];
  return {
    queryKey,
    queryFn: ({ signal, client }: { signal: AbortSignal; client: QueryClient }) =>
      query.ranking && preview
        ? fetchRanking(qs, signal, client.getQueryData<TrialReport>(queryKey), preview)
        : request(
            '/api/v1/polymarket/paper-trial' + (qs.size ? '?' + qs.toString() : ''),
            trialReportSchema,
            query.pairing
              ? {
                  cache: 'no-store',
                  signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
                }
              : { signal },
          ),
    refetchInterval: active ? 30000 : (false as const),
    staleTime: 15000,
    gcTime: 90000,
  };
}
export function linkTo(wallet: string, category: string) {
  const q = new URLSearchParams();
  if (wallet) q.set('tipster', wallet);
  if (category) q.set('categoria', category);
  return '#pm-bot-results' + (q.size ? '?' + q.toString() : '');
}
export const sortOptions = {
  net: 'Resultado líquido',
  drag: 'Custo extra por cota',
  delay: 'Atraso médio',
  roi: 'ROI',
  count: 'Entradas',
  open: 'Abertas',
  exposure: 'Custo inicial das abertas',
  closed: 'Encerradas',
  wins: 'Acerto',
  fees: 'Taxas',
  cash: 'Saldo livre',
  last: 'Última entrada',
};
export type Sort = keyof typeof sortOptions;
export function ranked(rows: Row[], sort: Sort, asc: boolean) {
  function metric(r: Row) {
    switch (sort) {
      case 'count':
        return count(r);
      case 'drag':
        return r.copyCount ? (r.copyCost ?? 0) / r.copyCount : null;
      case 'delay':
        return r.copyCount ? (r.delaySum ?? 0) / r.copyCount : null;
      case 'net':
        return r.closed ? r.net : null;
      case 'roi':
        return ratio(r.net, r.cost);
      case 'wins':
        return ratio(r.wins, r.closed);
      default:
        return r[sort] ?? null;
    }
  }
  return [...rows].sort((a, b) => {
    const x = metric(a),
      y = metric(b);
    if ((x == null) !== (y == null)) return x == null ? 1 : -1;
    return (
      ((x ?? 0) - (y ?? 0)) * (asc ? 1 : -1) ||
      b.closed - a.closed ||
      count(b) - count(a) ||
      a.wallet.localeCompare(b.wallet)
    );
  });
}

export function downloadTable(filename: string, rows: (string | number | null | undefined)[][]) {
  const text = rows
    .map((r) =>
      r
        .map((cell) => {
          const value =
            typeof cell === 'number'
              ? String(Number(cell.toFixed(8))).replace('.', ',')
              : String(cell ?? '').replace(/^[\s\p{Cc}]*[=@+-]/u, "'$&");
          return '"' + value.replaceAll('"', '""') + '"';
        })
        .join(';'),
    )
    .join('\r\n');
  const a = document.createElement('a');
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
  a.href = url;
  a.download = filename + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
