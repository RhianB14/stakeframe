import { useQuery } from '@tanstack/react-query';
import { polymarketBotUptimeSchema } from '@stakeframe/shared';
import { request } from './api.js';

export function BotUptime({ ownerId }: { ownerId: string }) {
  const query = useQuery({
    queryKey: ['product', 'bot-uptime', ownerId],
    queryFn: ({ signal }) =>
      request(
        '/api/v1/polymarket/bot-uptime',
        polymarketBotUptimeSchema,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
        { decorative: true },
      ),
    refetchInterval: 15_000,
    networkMode: 'always',
    retry: false,
  });
  const status = query.isError ? undefined : query.data?.status;
  if (status === 'unconfigured') return null;
  const labels = {
    online: 'Bot online',
    offline: 'Bot offline',
    paused: 'Bot pausado',
    waiting: 'Aguardando VPS',
  };
  const minutes = status === 'online' ? query.data?.minutes : null;
  return (
    <span className="bot-uptime" data-online={status === 'online'}>
      <span className="bot-uptime-label">
        <i aria-hidden="true" />
        {status ? labels[status] : query.isPending ? 'Consultando bot…' : 'Status indisponível'}
      </span>
      {minutes != null && (
        <span
          className="bot-uptime-duration"
          aria-label={`${Math.floor(minutes / 1440)} dias, ${Math.floor(minutes / 60) % 24} horas e ${minutes % 60} minutos`}
        >
          {Math.floor(minutes / 1440)}d {Math.floor(minutes / 60) % 24}h {minutes % 60}min
        </span>
      )}
    </span>
  );
}
