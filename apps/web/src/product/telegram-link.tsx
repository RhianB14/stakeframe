import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  telegramLinkRequestResultSchema,
  telegramLinkStateResultSchema,
  telegramLinkStatusSchema,
  type TelegramLinkStatus,
  type Workspace,
} from '@stakeframe/shared';
import { request, ApiFailure, dateLabel } from './api.js';
import { Button } from '../components/ui/button.js';
import { ProductErrorIcon } from './product-error-icon.js';
import type { OpenModal } from './ProductApp.js';
import { ImportsPage } from './imports.js';
import './telegram-inbox.css';

/**
 * Vínculo com a conta do Telegram (STK-F2-04).
 *
 * O servidor é a autoridade: o cliente apenas pede um deep link de uso único
 * (cinco minutos), mostra o botão para abrir o Telegram e confirma o token
 * devolvido pelo deep link. A conta nunca é escolhida aqui — quem decide é o
 * Telegram, e a unicidade global é garantida no banco.
 *
 * O pedido gerado fica na sessão da aba para permitir voltar do Telegram.
 * Ele é apagado após a confirmação, erro definitivo ou expiração.
 */
const CONFIRMATION_STORAGE_KEY = 'stakeframe.telegram-link-token';
export const telegramLinkPage = '#telegram-bilhetes';
const queryKey = ['product', 'telegram-link'] as const;

type PendingLink = { token: string; url: string | null; expiresAt: number };

function getPendingLink(): PendingLink | null {
  const url = new URL(location.href);
  const token = url.searchParams.get('telegram');
  if (token) {
    url.searchParams.delete('telegram');
    history.replaceState(history.state, '', url);
    const pending = { token, url: null, expiresAt: Date.now() + 300_000 };
    rememberPendingLink(pending);
    return pending;
  }
  try {
    const raw = sessionStorage.getItem(CONFIRMATION_STORAGE_KEY);
    if (!raw) return null;
    const pending = JSON.parse(raw) as PendingLink;
    if (typeof pending.token === 'string' && pending.expiresAt > Date.now()) return pending;
    rememberPendingLink(null);
  } catch {
    // The panel can still complete a new request in memory.
  }
  return null;
}

function rememberPendingLink(link: PendingLink | null) {
  try {
    if (link) sessionStorage.setItem(CONFIRMATION_STORAGE_KEY, JSON.stringify(link));
    else sessionStorage.removeItem(CONFIRMATION_STORAGE_KEY);
  } catch {
    // Session storage can be unavailable in a private browser context.
  }
}

function useTelegramLinkStatus() {
  return useQuery({
    queryKey,
    queryFn: () =>
      request('/api/v1/telegram/link', telegramLinkStatusSchema, {}, { decorative: true }),
  });
}

export function requiresTelegramLink(error: unknown) {
  return (
    error instanceof ApiFailure &&
    (error.code === 'TELEGRAM_SESSION_NOT_LINKED' || error.code === 'TELEGRAM_SESSION_REVOKED')
  );
}

export function TelegramLinkRequired() {
  return (
    <>
      <p>Conecte sua conta do Telegram no Stakeframe para abrir e editar este bilhete.</p>
      <a
        className="ui-button ui-button-primary"
        href={`/${telegramLinkPage}`}
        target="_blank"
        rel="noreferrer"
      >
        Conectar no Stakeframe
      </a>
    </>
  );
}

function message(error: unknown, fallback: string) {
  return error instanceof ApiFailure ? error.message : fallback;
}

export function TelegramInbox({ workspace, open }: { workspace: Workspace; open: OpenModal }) {
  const status = useTelegramLinkStatus();
  const [previous, setPrevious] = useState(false);
  const linked = Boolean(status.data?.linked);
  // Keep confirmation reachable even if the history cannot be loaded.
  return (
    <div className="telegram-inbox">
      <div className="telegram-inbox-link" data-linked={linked}>
        <TelegramLinkPanel />
      </div>
      {!linked && !status.isPending && (
        <Button variant="secondary" onClick={() => setPrevious(!previous)} aria-expanded={previous}>
          {previous ? 'Ocultar bilhetes anteriores' : 'Ver bilhetes anteriores e envios pela web'}
        </Button>
      )}
      {(linked || previous) && <ImportsPage workspace={workspace} open={open} inbox />}
    </div>
  );
}

export function TelegramLinkPanel() {
  const client = useQueryClient();
  const status = useTelegramLinkStatus();
  const [pending, setPending] = useState(getPendingLink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!pending) return;
    const expiration = window.setTimeout(
      () => {
        setPending(null);
        rememberPendingLink(null);
        setNotice(null);
        setError('O link expirou. Gere um novo para conectar o Telegram.');
      },
      Math.max(0, pending.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(expiration);
  }, [pending]);

  function updatePending(link: PendingLink | null) {
    setPending(link);
    rememberPendingLink(link);
  }

  async function generate() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const issued = await request('/api/v1/telegram/link', telegramLinkRequestResultSchema, {
        method: 'POST',
      });
      const token = new URL(issued.deepLink).searchParams.get('start');
      if (!token) throw new Error('Missing Telegram start token');
      updatePending({ token, url: issued.deepLink, expiresAt: Date.parse(issued.expiresAt) });
      setNotice('Abra o Telegram, toque em Iniciar no bot e volte para confirmar o vínculo.');
    } catch (reason) {
      setError(message(reason, 'Não foi possível gerar o link. Tente novamente.'));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    if (pending.expiresAt <= Date.now()) {
      updatePending(null);
      setNotice(null);
      setError('O link expirou. Gere um novo para conectar o Telegram.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await request('/api/v1/telegram/link/confirm', telegramLinkStateResultSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: pending.token }),
      });
      // Uso único: o token deixa de existir no navegador assim que é consumido.
      updatePending(null);
      setNotice('Telegram conectado. Já pode abrir e editar bilhetes pelo Mini App.');
      await client.invalidateQueries({ queryKey });
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.code === 'TELEGRAM_LINK_NOT_CLAIMED') {
        setError('Toque em Iniciar no bot e depois confirme aqui.');
      } else {
        if (reason instanceof ApiFailure && reason.status >= 400 && reason.status < 500) {
          updatePending(null);
          setNotice(null);
        }
        setError(message(reason, 'Não foi possível confirmar o vínculo. Tente novamente.'));
        await client.invalidateQueries({ queryKey });
      }
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      await request('/api/v1/telegram/link', telegramLinkStateResultSchema, { method: 'DELETE' });
      updatePending(null);
      setNotice('Vínculo revogado. Nenhuma conta do Telegram está conectada.');
      await client.invalidateQueries({ queryKey });
    } catch (reason) {
      setError(message(reason, 'Não foi possível revogar o vínculo. Tente novamente.'));
    } finally {
      setBusy(false);
    }
  }

  if (status.isPending)
    return (
      <div className="panel" aria-busy="true">
        <div className="section-heading">
          <h2>Telegram</h2>
        </div>
        <p className="muted" role="status">
          Carregando sua conta conectada…
        </p>
      </div>
    );

  return (
    <section className="panel" aria-labelledby="telegram-link-title">
      <div className="section-heading">
        <div>
          <h2 id="telegram-link-title">Telegram</h2>
          <p className="muted">
            Envie bilhetes pelo Telegram. Uma conta por pessoa, com confirmação aqui no site.
          </p>
        </div>
      </div>
      <TelegramLinkState status={status.data} />
      {status.isError ? (
        <div className="notice warning product-error-alert" role="alert">
          <ProductErrorIcon />
          <div>
            <p>Não foi possível consultar sua conta do Telegram.</p>
            <Button variant="secondary" onClick={() => void status.refetch()}>
              Tentar novamente
            </Button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className="notice" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {pending?.url ? (
        <div className="button-row">
          <a
            className="ui-button ui-button-primary"
            href={pending.url}
            target="_blank"
            rel="noreferrer"
          >
            Abrir no Telegram
          </a>
          <Button variant="secondary" onClick={() => void generate()} disabled={busy}>
            Gerar outro link
          </Button>
        </div>
      ) : null}
      <div className="form-actions">
        {pending ? (
          <>
            <Button onClick={() => void confirm()} disabled={busy}>
              {busy ? 'Confirmando…' : 'Confirmar vínculo'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                updatePending(null);
                setError(null);
                setNotice(null);
              }}
              disabled={busy}
            >
              Cancelar
            </Button>
          </>
        ) : status.data?.linked ? (
          <>
            <Button variant="secondary" onClick={() => void generate()} disabled={busy}>
              {busy ? 'Processando…' : 'Trocar de conta'}
            </Button>
            <Button variant="ghost" onClick={() => void revoke()} disabled={busy}>
              Revogar vínculo
            </Button>
          </>
        ) : (
          <Button onClick={() => void generate()} disabled={busy}>
            {busy ? 'Gerando…' : 'Conectar Telegram'}
          </Button>
        )}
      </div>
    </section>
  );
}

function TelegramLinkState({ status }: { status: TelegramLinkStatus | undefined }) {
  if (!status) return null;
  if (status.linked)
    return (
      <p className="notice" role="status">
        Conta do Telegram conectada
        {status.linkedAt ? ` em ${dateLabel(status.linkedAt)}` : ''}.
      </p>
    );
  return (
    <p className="muted" role="status">
      Nenhuma conta do Telegram conectada. O link vale por cinco minutos e só pode ser usado uma
      vez.
    </p>
  );
}
