import { lazy, useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { systemStatusSchema } from '@stakeframe/shared';
import { OwnerAccess, loadOwner } from './OwnerAccess.js';
import { InviteAccess } from './InviteAccess.js';
import { PasswordResetGate } from './PasswordReset.js';
import { ConsentScreen } from './ConsentScreen.js';
import './product/tokens.css';
import { AccessFrame, BootScreen } from './AccessFrame.js';

const ProductApp = lazy(() =>
  import('./product/ProductApp.js').then(({ ProductApp }) => ({ default: ProductApp })),
);
const MiniAppPage = lazy(() =>
  import('./product/MiniApp.js').then(({ MiniAppPage }) => ({ default: MiniAppPage })),
);
const MiniApp = lazy(() =>
  import('./product/MiniAppEntry.js').then(({ MiniApp }) => ({ default: MiniApp })),
);
const AdminPanel = lazy(() =>
  import('./admin/AdminPanel.js').then(({ AdminPanel }) => ({ default: AdminPanel })),
);
const DotBetEditor = lazy(() =>
  import('./product/dot-bet-editor.js').then(({ DotBetEditor }) => ({ default: DotBetEditor })),
);

async function loadStatus() {
  const response = await fetch('/api/v1/system/status', {
    signal: AbortSignal.timeout(5_000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Status unavailable');
  const state = systemStatusSchema.parse(await response.json());
  if (state.database !== 'available') throw new Error('DATABASE_UNAVAILABLE');
  return state;
}

export function App() {
  useEffect(() => {
    const fonts = document.getElementById('product-fonts');
    if (fonts instanceof HTMLLinkElement) fonts.media = 'all';
  }, []);
  return window.location.pathname === '/dot-bets' ? <DotBetEditor /> : <PrimaryApp />;
}

function clearPrivateData(client: ReturnType<typeof useQueryClient>) {
  for (const key of ['product', 'polymarket', 'admin']) client.removeQueries({ queryKey: [key] });
}

function watchConnection(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

function PrimaryApp() {
  const client = useQueryClient();
  const connected = useSyncExternalStore(watchConnection, () => navigator.onLine);
  const miniApp =
    window.location.pathname === '/miniapp' || window.location.hash.startsWith('#miniapp');
  // Capture once. Background status checks must not make a cleaned invitation disappear.
  const [entry] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      invite: params.get('invite'),
      reset: params.get('reset'),
      failed: params.get('auth') === 'failed',
    };
  });
  useEffect(() => {
    if (!miniApp && (entry.reset || entry.invite || entry.failed))
      window.history.replaceState(null, '', window.location.pathname);
  }, [entry, miniApp]);
  const status = useQuery({
    queryKey: ['system-status'],
    queryFn: loadStatus,
    refetchInterval: 15_000,
    refetchOnReconnect: 'always',
    retry: false,
    enabled: !miniApp,
  });
  const ready = status.data?.database === 'available' && !status.isError;
  // STK-F2-12 — o Mini App é autenticado pelo initData, não por cookie: a
  // consulta de sessão do navegador não tem o que resolver ali e só geraria
  // um 401 a cada 30 s. Fica desligada nessa superfície.
  const owner = useQuery({
    queryKey: ['owner-session'],
    queryFn: loadOwner,
    enabled: !miniApp && ready && status.data?.authentication === 'google',
    refetchOnReconnect: 'always',
    retry: false,
    refetchInterval: 30_000,
  });
  useEffect(() => {
    const expired = () => {
      void client.cancelQueries({ queryKey: ['owner-session'] });
      client.setQueryData(['owner-session'], null);
      clearPrivateData(client);
    };
    window.addEventListener('stakeframe:session-expired', expired);
    return () => window.removeEventListener('stakeframe:session-expired', expired);
  }, [client]);
  /* STK-F3-04 — um 401 de rota de recurso é SUSPEITA, não prova: a rota pode
     estar bloqueada por produto. A confirmação é o `/me`, que é a fonte de
     identidade — e é o mesmo caminho que já trata a sessão perdida: um 401
     aqui devolve `null` de `loadOwner`, e o efeito logo abaixo já limpa o
     produto nesse caso.

     Por que refetch e não esperar o intervalo: o `refetchInterval` do dono é de
     30 s, e uma sessão que cai no meio da leitura só sairia da tela 30 s depois
     — ou nunca, se a tela já não estiver mais pedindo. Confirmar na hora custa
     UM request por suspeita, não um por segundo: o `/me` só é reconsultado
     quando alguma rota já respondeu 401. */
  useEffect(() => {
    if (miniApp) return;
    const suspected = () => {
      void owner.refetch({ cancelRefetch: false });
    };
    window.addEventListener('stakeframe:session-suspected', suspected);
    return () => window.removeEventListener('stakeframe:session-suspected', suspected);
  }, [miniApp, owner]);
  const session =
    status.data?.authentication === 'google' &&
    !owner.isError &&
    owner.data &&
    owner.data !== 'consent-required'
      ? owner.data
      : null;
  // Outra aba pode ter trocado a conta enquanto esta estava offline. Algumas
  // consultas do produto usam chaves compartilhadas. Desmonte a tela anterior
  // antes de limpar seus dados e só então abra o novo espaço.
  const scope = session
    ? JSON.stringify([session.user.id, session.organization.id, session.organization.role])
    : null;
  const [cacheScope, setCacheScope] = useState<string | null>(null);
  useEffect(() => {
    // O Mini App tem identidade própria, independente do cookie do navegador.
    if (miniApp || scope === cacheScope) return;
    if (cacheScope !== null) {
      clearPrivateData(client);
      client.getMutationCache().clear();
    }
    setCacheScope(scope);
  }, [cacheScope, client, miniApp, scope]);
  // STK-G0-19-R5 — o editor de importação continua no seu endereço: o botão da
  // mensagem do Telegram abre `#miniapp?import=<uuid>`, e essa tela é a de UMA
  // importação específica.
  // STK-F2-12 — o Mini App em si (painel, apostas, pendentes e ajustes) é a web
  // responsiva dentro do Telegram, em `/miniapp`. Os dois cohabitam: o deep link
  // da mensagem continua abrindo o editor pontual, e o menu do bot abre o
  // produto completo.
  //
  // A distinção é feita pelo PARÂMETRO `import`, não pelo prefixo do hash: a
  // rota `/miniapp` sem hash é o produto de bolso, e `#miniapp` sem `import`
  // também — só o deep link da mensagem (que sempre traz `import`) é o editor.
  const deepLink = window.location.hash;
  if (window.location.pathname === '/miniapp' || deepLink.startsWith('#miniapp')) {
    if (deepLink.includes('import=')) return <MiniAppPage />;
    return <MiniApp />;
  }
  if (session && scope !== cacheScope) return <BootScreen label="Verificando acesso privado…" />;
  // STK-F2-11 — o painel interno é uma superfície separada e só é montada para
  // uma sessão `superadmin`. Qualquer outro papel segue o fluxo normal: sem tela
  // de acesso negado, sem URLs adivinháveis que confirmem a existência do painel.
  if (
    session &&
    (status.data?.productEnabled ||
      (window.location.pathname === '/admin' && session.organization.role === 'superadmin'))
  ) {
    return (
      <>
        {(!connected || !ready) && (
          <div role="status" className="sf-reconnect">
            {connected ? 'Serviço indisponível.' : 'Sem conexão.'} Os dados exibidos podem estar
            desatualizados.
            {connected && (
              <button disabled={status.isFetching} onClick={() => void status.refetch()}>
                Tentar novamente
              </button>
            )}
          </div>
        )}
        {window.location.pathname === '/admin' && session.organization.role === 'superadmin' ? (
          <AdminPanel />
        ) : (
          <ProductApp key={session.user.id} owner={session.user} release={status.data?.release} />
        )}
      </>
    );
  }
  const auth = status.data?.authentication === 'google';
  const verifying = auth && owner.isPending && !entry.invite && !entry.reset;
  if (connected && (status.isPending || (ready && verifying))) {
    return (
      <BootScreen
        label={status.isPending ? 'Verificando conexão…' : 'Verificando acesso privado…'}
      />
    );
  }
  const intent = entry.reset
    ? 'reset'
    : entry.invite
      ? 'invite'
      : owner.data === 'consent-required'
        ? 'consent'
        : null;
  const connection = !connected
    ? 'Sem conexão'
    : status.isError
      ? status.error.message === 'DATABASE_UNAVAILABLE'
        ? 'Banco indisponível'
        : 'Serviço indisponível'
      : 'Conexão estabelecida';
  const blocked = !ready || !connected;
  // Preserve in-progress forms during transient transport failures.
  const keepForm = auth && !!intent && status.data?.database === 'available';
  const unavailable = blocked && !keepForm;
  const title = unavailable
    ? connected
      ? 'Conexão interrompida'
      : 'Você está offline'
    : !auth
      ? 'Acesso em preparação'
      : intent === 'reset'
        ? 'Recuperar acesso'
        : intent === 'invite'
          ? 'Acesso por convite'
          : intent === 'consent'
            ? 'Antes de continuar'
            : owner.isError
              ? 'Verificar acesso'
              : session
                ? 'Conta conectada'
                : 'Entrar no StakeFrame';
  return (
    <AccessFrame
      title={title}
      connection={connection}
      ready={!blocked}
      release={status.data?.release.version}
    >
      {unavailable ? (
        <>
          <p>
            {connected
              ? 'O serviço não respondeu como esperado. Tente novamente em alguns instantes.'
              : 'Confira sua rede. Vamos tentar reconectar assim que a internet voltar.'}
          </p>
          {connected && (
            <button
              className="retry-button"
              disabled={status.isFetching}
              onClick={() => void status.refetch()}
            >
              Tentar novamente
            </button>
          )}
        </>
      ) : !auth ? (
        <p>Acesso com Google em preparação</p>
      ) : intent && auth ? (
        <>
          {blocked && (
            <div role="alert">
              <p>Aguarde a reconexão para continuar. Seus dados estão preservados nesta tela.</p>
              {connected && (
                <button
                  className="retry-button"
                  disabled={status.isFetching}
                  onClick={() => void status.refetch()}
                >
                  Tentar novamente
                </button>
              )}
            </div>
          )}
          <fieldset className="access-flow" disabled={blocked}>
            {entry.reset ? (
              <PasswordResetGate token={entry.reset} />
            ) : entry.invite ? (
              <InviteAccess token={entry.invite} />
            ) : (
              <ConsentScreen />
            )}
          </fieldset>
        </>
      ) : owner.isError ? (
        <>
          <p role="alert">Não foi possível verificar sua sessão.</p>
          <button
            className="retry-button"
            disabled={owner.isFetching}
            onClick={() => void owner.refetch()}
          >
            Verificar acesso novamente
          </button>
        </>
      ) : (
        <>
          {!session && <p>Use a conta Google autorizada para acessar seu painel.</p>}
          <OwnerAccess session={session} failed={entry.failed} />
        </>
      )}
    </AccessFrame>
  );
}
