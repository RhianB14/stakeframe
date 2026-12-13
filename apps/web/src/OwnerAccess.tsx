import { useState } from 'react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiErrorSchema, ownerSessionSchema } from '@stakeframe/shared';

export async function loadOwner() {
  const response = await fetch('/api/v1/me', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 401) return null;
  if (response.status === 403) {
    const body: unknown = await response.json().catch(() => null);
    const parsed = apiErrorSchema.safeParse(body);
    if (parsed.success && parsed.data.error.code === 'CONSENT_REQUIRED')
      return 'consent-required' as const;
    throw new Error('SESSION_UNAVAILABLE');
  }
  if (!response.ok) throw new Error('SESSION_UNAVAILABLE');
  return ownerSessionSchema.parse(await response.json());
}
export type OwnerLoad = Awaited<ReturnType<typeof loadOwner>>;
export async function authAction(path: string) {
  const response = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('AUTH_ACTION_FAILED');
  return response;
}
export function finishLogout(client: QueryClient) {
  // Removing a live session query alone leaves its last value in mounted observers.
  void client.cancelQueries({ queryKey: ['owner-session'] });
  client.setQueryData(['owner-session'], null);
  client.removeQueries({
    predicate: ({ queryKey }) => queryKey[0] !== 'system-status' && queryKey[0] !== 'owner-session',
  });
  client.getMutationCache().clear();
  window.history.replaceState(null, '', '/');
}
export async function openGoogle() {
  const response = await authAction('sign-in/google');
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('url' in data) || typeof data.url !== 'string')
    throw new Error('INVALID_AUTH_RESPONSE');
  const target = new URL(data.url);
  if (target.origin !== 'https://accounts.google.com' || target.username || target.password)
    throw new Error('INVALID_AUTH_REDIRECT');
  window.location.assign(target.href);
}

export function GoogleMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      strokeWidth="4.3"
    >
      <path d="M4 8a9 9 0 0 1 14.4-2.3" stroke="var(--google-red)" />
      <path d="M4 16a9 9 0 0 1 0-8" stroke="var(--google-yellow)" />
      <path d="M4 16a9 9 0 0 0 14.2 2.6" stroke="var(--google-green)" />
      <path d="M18 18.8c2-1.7 2.9-4 2.9-6.5H12" stroke="var(--google-blue)" />
    </svg>
  );
}

export function OwnerAccess({
  session,
  failed,
}: {
  session: Exclude<OwnerLoad, 'consent-required'>;
  failed: boolean;
}) {
  const client = useQueryClient();
  const [callbackFailed, setCallbackFailed] = useState(failed);
  const login = useMutation({ mutationFn: openGoogle, networkMode: 'always' });
  const logout = useMutation({
    mutationFn: async () => {
      await authAction('sign-out');
    },
    onSuccess: () => {
      sessionStorage.removeItem('stakeframe.pending-command');
      finishLogout(client);
    },
  });
  if (session)
    return (
      <div className="owner-access">
        <p className="owner-greeting">Olá, {session.user.name}.</p>
        <p>Sua conta está conectada. O painel ainda não está disponível neste ambiente.</p>
        {logout.isError ? <p role="alert">Não foi possível sair. Tente novamente.</p> : null}
        <button
          className="retry-button"
          disabled={logout.isPending}
          onClick={() => logout.mutate()}
        >
          {logout.isPending ? 'Saindo…' : 'Sair da conta'}
        </button>
      </div>
    );
  return (
    <div className="owner-access">
      {callbackFailed || login.isError ? (
        <p role="alert">
          Não foi possível entrar. Use a conta Google autorizada e tente novamente.
        </p>
      ) : null}
      <button
        className="google-button"
        disabled={login.isPending}
        onClick={() => {
          setCallbackFailed(false);
          login.mutate();
        }}
      >
        <GoogleMark />
        {login.isPending ? 'Abrindo Google…' : 'Entrar com Google'}
      </button>
      <details className="login-help">
        <summary>Precisa de ajuda para entrar?</summary>
        <p>
          Escolha a conta Google autorizada. Se recebeu um convite, abra o link neste mesmo
          navegador. Se o acesso falhar, confira se os cookies do site estão permitidos.
        </p>
      </details>
    </div>
  );
}
