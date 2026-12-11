import { useQuery } from '@tanstack/react-query';
import {
  polymarketProfitPeriodSchema,
  polymarketProfitSchema,
  type PolymarketProfitPeriod,
  type RealBankroll,
} from '@stakeframe/shared';
import { request } from './api.js';
import { useSavedFilter } from './saved-filter.js';
import './polymarket-profit.css';

const dollars = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'USD',
  signDisplay: 'exceptZero',
});
const observed = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
});
const windows = [
  ['1d', '1D', 'Últimas 24 horas'],
  ['1w', '1W', 'Últimos 7 dias'],
  ['1m', '1M', 'Últimos 30 dias'],
  ['max', 'Tudo', 'Todo o histórico'],
] as const;

export function PolymarketProfit({
  sync,
  hidden = false,
}: {
  sync: RealBankroll['sync'];
  hidden?: boolean;
}) {
  const wallet = sync?.issue === 'wallet-changed' ? undefined : sync?.wallet.toLowerCase();
  return wallet ? <WalletProfit key={wallet} wallet={wallet} hidden={hidden} /> : null;
}

function WalletProfit({ wallet, hidden }: { wallet: string; hidden: boolean }) {
  const [saved, save] = useSavedFilter<PolymarketProfitPeriod>('pm-profit.' + wallet, '1m');
  const period = polymarketProfitPeriodSchema.safeParse(saved).data ?? '1m';
  const query = useQuery({
    queryKey: ['product', 'polymarket-profit', wallet, period],
    queryFn: async ({ signal }) => {
      const data = await request(
        '/api/v1/polymarket/portfolio-pnl?period=' + period,
        polymarketProfitSchema,
        { signal },
      );
      if (data.wallet !== wallet || data.period !== period) throw new Error('Consulta divergente');
      return data;
    },
    refetchInterval: 30_000,
    refetchOnWindowFocus: 'always',
    retry: 1,
  });
  const data = query.data;
  const status = data
    ? (query.isError ? 'Falha ao atualizar · ' : '') +
      'Dados de ' +
      observed.format(data.asOf) +
      ' (Brasília)'
    : query.isPending
      ? 'Consultando a Polymarket…'
      : 'Dados indisponíveis';
  function value(amount: number | null | undefined, tone = true) {
    const direction =
      hidden || !tone || amount == null || Math.abs(amount) < 0.005
        ? undefined
        : amount > 0
          ? 'gain'
          : 'loss';
    return (
      <strong data-direction={direction}>
        {hidden ? '••••' : amount == null ? '—' : dollars.format(amount)}
      </strong>
    );
  }

  return (
    <section className="pm-profit" aria-label="Profit/Loss da carteira Polymarket">
      <div className="pm-profit-source">
        <div className="pm-profit-period" role="group" aria-label="Período do Profit/Loss">
          {windows.map(([id, label, title]) => (
            <button
              key={id}
              type="button"
              title={title}
              aria-pressed={period === id}
              onClick={() => save(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <small>{status}</small>
        {query.isError && (
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        )}
      </div>
      <div>
        <span>Profit/Loss · Polymarket</span>
        {value(data?.tradePnl)}
        <small>Carteira completa, antes das taxas</small>
      </div>
      <div>
        <span>Taxas da carteira</span>
        {value(data?.feesPaid, false)}
        <small>Cobranças e estornos</small>
      </div>
      <div>
        <span>Resultado líquido</span>
        {value(data?.economicPnl)}
        <small>Inclui taxas e outros créditos</small>
      </div>
    </section>
  );
}
