import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  dotAccessCreatedSchema,
  dotAccessSavedSchema,
  dotAccessStatusSchema,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { request } from './api.js';

const path = '/api/v1/account/dot-bet-access';
const when = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function DotBetAccess() {
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useQuery({
    queryKey: ['product', 'dot-bet-access'],
    queryFn: () => request(path, dotAccessStatusSchema, {}, { decorative: true }),
  });

  async function change(method: 'POST' | 'DELETE') {
    setBusy(true);
    setCode('');
    setNotice('');
    try {
      if (method === 'POST') {
        const receipt = await request(path, dotAccessCreatedSchema, { method });
        setCode(receipt.code);
      } else {
        await request(path, dotAccessSavedSchema, { method });
        setNotice('Acesso revogado.');
      }
      await status.refetch();
    } catch {
      setNotice('Não foi possível atualizar o acesso do Dot.');
    } finally {
      setBusy(false);
    }
  }

  const hasAccess = Boolean(status.data?.activated || status.data?.expiresAt);
  return (
    <section className="panel" aria-labelledby="dot-access-heading">
      <h2 id="dot-access-heading">Acesso do Dot</h2>
      <p>
        Use o código em até sete dias para ativar a sessão. Depois disso, o acesso dura até você
        revogar ou substituir a sessão.
      </p>
      <p>
        <a href="/dot-bets">Abrir editor do Dot</a>
      </p>
      {status.data?.activated && <p>Acesso ativo até revogação.</p>}
      {status.data?.expiresAt && (
        <p>Código disponível até {when.format(new Date(status.data.expiresAt))} (Brasília).</p>
      )}
      <div>
        <Button disabled={busy || !status.isSuccess} onClick={() => void change('POST')}>
          {hasAccess ? 'Substituir acesso' : 'Gerar código de acesso'}
        </Button>{' '}
        {hasAccess && (
          <Button variant="secondary" disabled={busy} onClick={() => void change('DELETE')}>
            Revogar acesso
          </Button>
        )}
      </div>
      {code && (
        <div>
          <p>Use o código uma vez no navegador do Dot. Ele fica visível apenas nesta tela agora.</p>
          <input aria-label="Código de acesso do Dot" type="password" readOnly value={code} />
          <Button
            variant="secondary"
            onClick={() => {
              void navigator.clipboard.writeText(code).then(
                () => setNotice('Código copiado.'),
                () => setNotice('Use o campo para copiar o código.'),
              );
            }}
          >
            Copiar código
          </Button>
        </div>
      )}
      <p role="status">{notice || (status.isError ? 'Status do acesso indisponível.' : '')}</p>
    </section>
  );
}
