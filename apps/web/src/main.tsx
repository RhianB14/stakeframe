import { AccessFrame, BootScreen } from './AccessFrame.js';
import { Component, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.js';
import { initWebTelemetry } from './lib/telemetry.js';
import { loadTelegramSdk } from './product/miniapp-auth.js';
import './style.css';

// A suspended route can fail after a new deploy retires its old JS chunk.
// Require a deliberate reload so a pending command is never replayed here.
class ShellBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <AccessFrame
        title="Não foi possível abrir a tela"
        connection="Carregamento interrompido"
        ready={false}
        release={undefined}
      >
        <p role="alert">
          Confira a conexão e recarregue a página. Se você estava salvando algo, consulte o
          histórico antes de tentar de novo.
        </p>
        <button className="retry-button" onClick={() => window.location.reload()}>
          Recarregar página
        </button>
      </AccessFrame>
    );
  }
}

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
      <ShellBoundary>
        <Suspense fallback={<BootScreen label="Abrindo seu espaço…" />}>
          <App />
        </Suspense>
      </ShellBoundary>
    </QueryClientProvider>
  </StrictMode>,
);
// STK-F1-10: telemetria do cliente — fail-closed (sem config pública ou sem
// opt-in nada é enviado).
void initWebTelemetry();
