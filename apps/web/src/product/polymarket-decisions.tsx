import { useState } from 'react';
import type { Entry, State } from './polymarket-paper-engine.js';
const date = new Intl.DateTimeFormat('pt-BR', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'America/Sao_Paulo',
});
const time = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'America/Sao_Paulo',
});
export function declineCategory(reason: string) {
  if (/saldo|balance|allowance|autorização/i.test(reason)) return 'Saldo e autorização';
  if (/liquidez|livro|liquidity/i.test(reason)) return 'Liquidez';
  if (/odd|preço|price|slippage/i.test(reason)) return 'Preço';
  if (/limite|exposição|mínimo|minimum/i.test(reason)) return 'Limites da regra ou do mercado';
  if (/resolvid|encerr|suspens|closed|inactive|market/i.test(reason))
    return 'Estado do mercado ou da conta';
  return 'Outros motivos';
}
export function uniqueDeclines(real: State['real']) {
  const filled = new Set(real?.entries.map((row) => row.id));
  const rows = new Map<string, { row: Entry; blocked: boolean }>();
  for (const row of real?.blockedSignals ?? [])
    if (!filled.has(row.id)) rows.set(row.id, { row, blocked: true });
  for (const row of real?.rejected ?? [])
    if (!filled.has(row.id)) rows.set(row.id, { row, blocked: false });
  return [...rows.values()].sort(
    (a, b) => (b.row.decisionAt ?? b.row.at) - (a.row.decisionAt ?? a.row.at),
  );
}
export function DeclinedSignals({
  real,
  syncStatus,
}: {
  real: State['real'];
  syncStatus: 'loading' | 'ready' | 'offline';
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="bot-inspection" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <strong>Análise de entradas recusadas e bloqueadas</strong>
      </summary>
      {open && (
        <>
          {syncStatus === 'offline' && (
            <p>Sincronização indisponível. Os dados exibidos são da última leitura.</p>
          )}
          {real ? (
            <DeclineBreakdown real={real} />
          ) : (
            <p>
              {syncStatus === 'loading'
                ? 'Carregando decisões…'
                : 'Nenhum registro de execução real disponível.'}
            </p>
          )}
        </>
      )}
    </details>
  );
}
function DeclineBreakdown({ real }: { real: NonNullable<State['real']> }) {
  const [hours, setHours] = useState(24),
    [wallet, setWallet] = useState(''),
    [group, setGroup] = useState('reason');
  const all = uniqueDeclines(real);
  const names = new Map(all.map(({ row }) => [row.wallet.toLowerCase(), row.trader]));
  const rows = all.filter(
    ({ row }) =>
      (!wallet || row.wallet.toLowerCase() === wallet) &&
      (!hours || (row.decisionAt ?? row.at) >= Date.now() - hours * 3600000),
  );
  const groups = new Map<string, typeof rows>();
  for (const item of rows) {
    const row = item.row,
      at = row.decisionAt ?? row.at;
    const key =
      group === 'hour'
        ? date.format(at) + ' · ' + time.format(at).slice(0, 2) + 'h'
        : group === 'trader'
          ? row.wallet.toLowerCase()
          : declineCategory(row.reason ?? '');
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const attempts = rows.reduce((sum, { row }) => sum + (row.executionAttempts ?? 0), 0);
  const missing = rows.filter(({ row }) => row.executionAttempts === undefined).length;
  return (
    <>
      <div className="paper-log-controls">
        <label>
          Período{' '}
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            <option value={8}>8 horas</option>
            <option value={24}>24 horas</option>
            <option value={168}>7 dias</option>
            <option value={0}>Todo o histórico disponível</option>
          </select>
        </label>
        <label>
          Tipster{' '}
          <select value={wallet} onChange={(e) => setWallet(e.target.value)}>
            <option value="">Todos</option>
            {[...names].map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agrupar por{' '}
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="reason">Motivo</option>
            <option value="hour">Hora de São Paulo</option>
            <option value="trader">Tipster</option>
          </select>
        </label>
      </div>
      <p>
        Sinais únicos {rows.length} · Recusados {rows.filter((i) => !i.blocked).length} · Bloqueados
        antes da execução {rows.filter((i) => i.blocked).length} · Tentativas registradas {attempts}
        {missing > 0 && ' · ' + missing + ' sem contagem histórica de tentativas'}
      </p>
      {!rows.length && <p>Nenhum sinal descartado ou bloqueado neste recorte.</p>}
      {[...groups].map(([key, list]) => (
        <details key={key}>
          <summary>
            {group === 'trader' ? names.get(key) : key} · {list.length}
          </summary>
          <ul className="bot-event-list">
            {list.map(({ row, blocked }) => (
              <li key={row.id}>
                <strong>
                  {row.market} · {row.side}
                </strong>
                <small>
                  {date.format(row.decisionAt ?? row.at)} {time.format(row.decisionAt ?? row.at)} ·{' '}
                  {row.trader} · {blocked ? 'Bloqueio observado' : 'Decisão de recusa'}
                </small>
                <span>{row.reason ?? 'Motivo indisponível'}</span>
                {row.ruleAtDecision && (
                  <small>
                    Stake {row.ruleAtDecision.stake} US$ · Faixa de odds {row.ruleAtDecision.minOdd}{' '}
                    a {row.ruleAtDecision.maxOdd} · Queda máxima {row.ruleAtDecision.maxOddDrop} ·
                    Máximo de posições {row.ruleAtDecision.maxOpen || 'sem limite'} · Exposição
                    máxima {row.ruleAtDecision.maxExposure || 'sem limite'}
                  </small>
                )}
              </li>
            ))}
          </ul>
        </details>
      ))}
      <small>
        Até 500 recusas e 500 bloqueios recentes. Cada sinal aparece uma vez. Sinais posteriormente
        confirmados saem deste relatório.
      </small>
    </>
  );
}
