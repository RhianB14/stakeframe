import { LoadingStatus } from './components/ui/loading-status.js';
import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.js';
import { initWebTelemetry } from './lib/telemetry.js';
import { loadTelegramSdk } from './product/miniapp-auth.js';
import './style.css';

const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });
const root = document.getElementById('root');
if (!root) throw new Error('Application root missing');
if (
  !window.Telegram?.WebApp &&
  (window.location.pathname === '/miniapp' || window.location.hash.startsWith('#miniapp'))
)
  loadTelegramSdk();
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Suspense fallback={<LoadingStatus>Carregando Stakeframe…</LoadingStatus>}>
        <App />
      </Suspense>
    </QueryClientProvider>
  </StrictMode>,
);
// STK-F1-10: telemetria do cliente — fail-closed (sem config pública ou sem
// opt-in nada é enviado).
void initWebTelemetry();
