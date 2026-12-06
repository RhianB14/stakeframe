import { recommendationSportOf } from './polymarket-sports.js';
import { useSavedFilter } from './saved-filter.js';
import { useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  polymarketFavoritesResponseSchema,
  polymarketProfileSchema,
  polymarketTradeFeedSchema,
  polymarketRegionCheckSchema,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { request } from './api.js';
import './polymarket-bot.css';

export type BotPage = 'pm-bot-account' | 'pm-bot-settings' | 'pm-bot-activate' | 'pm-bot-results';

const defaults = { stake: 5, minOdd: 1.15, maxOdd: 3, maxOpen: 0, maxExposure: 0, maxOddDrop: 0 };
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' });
const odds = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const time = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
});
const logTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const logIcons: Readonly<Record<string, string>> = {
  'Entrada simulada': '🎯',
  'Entrada descartada': '⏭️',
  'Posição encerrada': '✅',
  Monitoramento: '♻️',
  'Modo teste iniciado': '🧪',
  'Simulação pausada': '⏸️',
  'Feed indisponível': '⚠️',
};
type LogEvent = { at: number; title: string; detail?: string; lines?: string[] };
type Entry = {
  id: string;
  token: string;
  wallet: string;
  market: string;
  sport?: string | undefined;
  side: string;
  trader: string;
  at: number;
  odd: number;
  stake: number;
  reason?: string;
  pnl?: number;
  settledAt?: number;
};
type State = {
  settings: typeof defaults;
  startedAt: number | null;
  entries: Entry[];
  log?: LogEvent[];
};

function readState(key: string): State {
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      const state = JSON.parse(saved) as State;
      return { ...state, settings: { ...defaults, ...state.settings } };
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return { settings: defaults, startedAt: null, entries: [] };
}

type BrowserWallet = {
  request(args: { method: 'eth_accounts' | 'eth_requestAccounts' }): Promise<unknown>;
  on?(event: 'accountsChanged', callback: (accounts: unknown) => void): void;
  removeListener?(event: 'accountsChanged', callback: (accounts: unknown) => void): void;
};

function walletAddress(accounts: unknown) {
  const address: unknown = Array.isArray(accounts) ? accounts[0] : null;
  return typeof address === 'string' && /^0x[a-f0-9]{40}$/i.test(address) ? address : null;
}

function BotWallet() {
  const provider = (window as Window & { ethereum?: BrowserWallet }).ethereum;
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!provider) return;
    let current = true;
    const updateAddress = (accounts: unknown) => {
      if (current) setAddress(walletAddress(accounts));
    };
    provider.on?.('accountsChanged', updateAddress);
    void provider.request({ method: 'eth_accounts' }).then(updateAddress, () => {});
    return () => {
      current = false;
      provider.removeListener?.('accountsChanged', updateAddress);
    };
  }, [provider]);

  return (
    <section className="paper-wallet-settings">
      <div>
        <h3>Carteira do navegador</h3>
        <p>
          A extensão mostra a conta selecionada nela. O endereço da conta Polymarket é cadastrado
          acima.
        </p>
        <p>
          {address ??
            (provider
              ? 'Carteira desconectada.'
              : 'Abra esta página em um navegador com carteira Ethereum.')}
        </p>
        {message && <p role="status">{message}</p>}
      </div>
      <Button
        type="button"
        variant="secondary"
        disabled={!provider || busy || !!address}
        onClick={async () => {
          if (!provider) return;
          setBusy(true);
          setMessage('');
          try {
            const account = walletAddress(
              await provider.request({ method: 'eth_requestAccounts' }),
            );
            setAddress(account);
            if (!account) setMessage('Nenhuma conta foi autorizada na carteira.');
          } catch {
            setMessage('A conexão com a carteira não foi concluída.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {address ? 'Carteira conectada' : busy ? 'Conectando…' : 'Conectar carteira'}
      </Button>
    </section>
  );
}

function BotAccount({ owner }: { owner: string }) {
  const key = 'stakeframe.paper-bot.account.' + owner;
  const [account, setAccount] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') as {
        address: string;
        type: string;
        signer?: string;
      } | null;
    } catch {
      return null;
    }
  });
  const region = useQuery({
    queryKey: ['polymarket', 'execution-region', owner],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/execution-region', polymarketRegionCheckSchema, { signal }),
    enabled: false,
    retry: false,
  });
  const regionStatus = region.isFetching
    ? 'Consultando a Polymarket…'
    : region.isError || region.data?.status === 'unavailable'
      ? 'Não foi possível verificar a região do servidor.'
      : region.data?.status === 'blocked'
        ? 'Polymarket internacional bloqueada para ordens nesta origem (' +
          region.data.country +
          ').'
        : region.data?.status === 'allowed'
          ? 'Região do servidor aceita pela Polymarket (' +
            region.data.country +
            '). Falta validar a conta.'
          : 'Região do servidor ainda não verificada.';
  const [walletType, setWalletType] = useState(account?.type ?? 'unknown');
  const [message, setMessage] = useState('');
  return (
    <section className="panel paper-panel paper-account">
      <h2>Carteira da conta</h2>
      <p>O modo teste funciona sem carteira.</p>
      <div className="paper-account-steps">
        <section aria-labelledby="paper-account-identify">
          <h3 id="paper-account-identify">1. Identificar a conta</h3>
          <ol className="paper-account-guide">
            <li>Abra o menu do perfil na Polymarket.</li>
            <li>Copie o endereço da carteira da conta, que começa com 0x.</li>
            <li>Cole o endereço abaixo e informe o tipo de carteira, se souber.</li>
          </ol>
          <form
            className="paper-config paper-account-form"
            onChange={() => setMessage('')}
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const address = String(form.get('wallet')).trim();
              const input = event.currentTarget.elements.namedItem('wallet') as HTMLInputElement;
              if (!walletAddress([address])) {
                input.setCustomValidity('Informe um endereço público válido no formato 0x.');
                input.reportValidity();
                return;
              }
              const signer =
                walletType === 'deposit' ? String(form.get('signer') ?? '').trim() : '';
              if (
                signer &&
                (!walletAddress([signer]) || signer.toLowerCase() === address.toLowerCase())
              ) {
                const signerInput = event.currentTarget.elements.namedItem(
                  'signer',
                ) as HTMLInputElement;
                signerInput.setCustomValidity(
                  'Informe o endereço público de um assinante separado da carteira.',
                );
                signerInput.reportValidity();
                return;
              }
              const details = { address, type: walletType, signer };
              try {
                const remember = form.has('remember');
                if (remember) localStorage.setItem(key, JSON.stringify(details));
                else localStorage.removeItem(key);
                setAccount(details);
                setMessage(
                  remember
                    ? 'Dados públicos salvos neste navegador.'
                    : 'Dados mantidos apenas enquanto esta tela estiver aberta.',
                );
              } catch {
                setMessage('O navegador não permitiu salvar os dados.');
              }
            }}
          >
            <label>
              <span>Endereço público da conta</span>
              <input
                name="wallet"
                placeholder="0x…"
                defaultValue={account?.address}
                required
                autoComplete="off"
                spellCheck={false}
                onInput={(event) => event.currentTarget.setCustomValidity('')}
              />
            </label>
            <label>
              <span>Tipo de carteira</span>
              <select
                name="type"
                value={walletType}
                onChange={(event) => setWalletType(event.target.value)}
              >
                <option value="unknown">A confirmar</option>
                <option value="deposit">Deposit Wallet</option>
                <option value="proxy">Proxy Wallet</option>
                <option value="safe">Safe Wallet</option>
                <option value="eoa">Carteira externa (EOA)</option>
              </select>
            </label>
            {walletType === 'deposit' && (
              <label>
                <span>Endereço público do assinante da sessão</span>
                <input
                  name="signer"
                  placeholder="0x…"
                  defaultValue={account?.signer}
                  autoComplete="off"
                  spellCheck={false}
                  onInput={(event) => event.currentTarget.setCustomValidity('')}
                />
                <small>
                  Use o endereço do assinante separado que será autorizado na Polymarket.
                </small>
              </label>
            )}
            <label className="paper-account-remember">
              <input type="checkbox" name="remember" defaultChecked />
              Lembrar os dados públicos neste navegador
            </label>
            <div className="paper-config-actions">
              <Button type="submit">Salvar dados</Button>
              {message && <span role="status">{message}</span>}
            </div>
          </form>
          <p>
            <strong>
              {account ? 'Conta identificada pelo endereço informado' : 'Endereço pendente'}
            </strong>
          </p>
        </section>
        <section aria-labelledby="paper-account-authorize">
          <h3 id="paper-account-authorize">2. Autorizar operações</h3>
          <p>
            <strong>Execução automática indisponível</strong>
          </p>
          <p role="status">{regionStatus}</p>
          <Button
            type="button"
            variant="secondary"
            disabled={region.isFetching}
            onClick={() => void region.refetch()}
          >
            Verificar região do servidor
          </Button>
          {walletType === 'deposit' ? (
            <ol className="paper-account-guide">
              <li>Autorize um assinante separado com escopo CLOB na Deposit Wallet.</li>
              <li>A chave da sessão deve ficar no armazenamento de segredos da VPS.</li>
              <li>
                O servidor precisa validar a autorização, o saldo e as permissões antes de enviar
                ordens.
              </li>
            </ol>
          ) : (
            <p>
              Confirme o tipo de carteira. A autorização por chave de sessão é específica da Deposit
              Wallet.
            </p>
          )}
          <a
            href="https://docs.polymarket.com/trading/session-keys"
            target="_blank"
            rel="noreferrer"
          >
            Guia oficial de autorização por sessão
          </a>
          <div>
            <a
              href="https://docs.polymarket.com/trading/wallets-auth"
              target="_blank"
              rel="noreferrer"
            >
              Como identificar o tipo de carteira
            </a>
          </div>
          <BotWallet />
        </section>
      </div>
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="paper-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function summarize(rows: Entry[]) {
  let pnl = 0,
    peak = 0,
    drawdown = 0,
    won = 0,
    staked = 0,
    oddSum = 0;
  for (const row of [...rows].sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0))) {
    const result = row.pnl ?? 0;
    pnl += result;
    peak = Math.max(peak, pnl);
    drawdown = Math.max(drawdown, peak - pnl);
    if (result > 0) won += 1;
    staked += row.stake;
    oddSum += row.odd;
  }
  const pct = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%';
  return {
    pnl,
    staked,
    won,
    roi: staked ? pct((pnl / staked) * 100) : '—',
    hit: rows.length ? pct((won / rows.length) * 100) : '—',
    mean: rows.length ? odds.format(oddSum / rows.length) : '—',
    drawdown,
  };
}

export function PolymarketBot({ page, owner }: { page: BotPage; owner: string }) {
  const key = 'stakeframe.paper-bot.v1.' + owner;
  const [state, setState] = useState(() => readState(key));
  const [activityFilter, setActivityFilter] = useSavedFilter<
    'all' | 'entries' | 'open' | 'rejected'
  >('pm-bot.activity.' + owner, 'all');
  const [activitySearch, setActivitySearch] = useSavedFilter('pm-bot.search.' + owner, '');
  const [rulesSaved, setRulesSaved] = useState(false);
  const [resultPeriod, setResultPeriod] = useSavedFilter<'day' | 'month' | 'all'>(
    'pm-bot.results.' + owner,
    'all',
  );
  const [mode, setMode] = useState<'test' | 'real'>('test');
  const [showLog, setShowLog] = useState(false);
  const active = state.startedAt !== null;
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* in-memory session */
    }
  }, [key, state]);
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const followed = favorites.data?.favorites.filter((item) => !item.tipsPaused) ?? [];
  const feed = useQuery({
    queryKey: ['polymarket', 'favorites', 'paper-feed'],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/favorites/feed', polymarketTradeFeedSchema, { signal }),
    enabled: active,
    refetchInterval: 8000,
  });
  useEffect(() => {
    if (!feed.data || !favorites.data) return;
    const traders = new Map(
      favorites.data.favorites
        .filter((item) => !item.tipsPaused)
        .map((item) => [item.proxyWallet, item]),
    );
    const trades = [...feed.data.trades].sort((a, b) => a.timestamp - b.timestamp);
    const latestByToken = new Map<string, (typeof trades)[number]>();
    for (const trade of trades) {
      if (trade.price > 0 && trade.price <= 1) latestByToken.set(trade.tokenId, trade);
    }
    setState((current) => {
      if (current.startedAt === null) return current;
      const entries = [...current.entries];
      const seen = new Set(entries.map((entry) => entry.id));
      const copied = new Set(
        entries.filter((entry) => !entry.reason).map((entry) => entry.wallet + ':' + entry.token),
      );
      let open = entries.filter((entry) => !entry.reason && entry.pnl === undefined).length;
      let exposure = entries.reduce(
        (total, entry) =>
          !entry.reason && entry.pnl === undefined ? total + Math.round(entry.stake * 100) : total,
        0,
      );
      for (const trade of trades) {
        const trader = traders.get(trade.wallet);
        if (
          !trader ||
          trade.side !== 'BUY' ||
          trade.price <= 0 ||
          trade.timestamp * 1000 < current.startedAt ||
          seen.has(trade.id)
        )
          continue;
        const selection = trade.wallet + ':' + trade.tokenId;
        if (copied.has(selection)) continue;
        const odd = 1 / trade.price;
        const { stake, minOdd, maxOdd, maxOpen, maxExposure, maxOddDrop } = current.settings;
        const latest = latestByToken.get(trade.tokenId);
        const observedOdd = latest && latest.timestamp > trade.timestamp ? 1 / latest.price : odd;
        const appliedOdd = maxOddDrop > 0 ? observedOdd : odd;
        const stakeCents = Math.round(stake * 100);
        let reason: string | undefined;
        if (appliedOdd < minOdd || appliedOdd > maxOdd) reason = 'Odd fora da faixa configurada.';
        else if (maxOddDrop > 0 && odd - observedOdd > maxOddDrop + 1e-9) {
          reason =
            'Queda de odd acima da tolerância: ' +
            odds.format(odd) +
            ' → ' +
            odds.format(observedOdd) +
            '.';
        } else if (maxOpen > 0 && open >= maxOpen) reason = 'Limite de posições abertas atingido.';
        else if (maxExposure > 0 && exposure + stakeCents > Math.round(maxExposure * 100)) {
          reason = 'Limite de exposição simultânea atingido.';
        }
        entries.push({
          id: trade.id,
          token: trade.tokenId,
          wallet: trade.wallet,
          market: trade.market,
          sport: recommendationSportOf({ eventSlug: trade.eventSlug, title: trade.market })?.label,
          side: trade.outcome,
          trader: trader.userName || trade.wallet,
          at: trade.timestamp * 1000,
          odd: appliedOdd,
          stake,
          ...(reason ? { reason } : {}),
        });
        seen.add(trade.id);
        if (!reason) {
          copied.add(selection);
          open += 1;
          exposure += stakeCents;
        }
      }
      return entries.length === current.entries.length ? current : { ...current, entries };
    });
  }, [feed.data, favorites.data]);

  useEffect(() => {
    const at = feed.isError ? feed.errorUpdatedAt : feed.dataUpdatedAt;
    if (!active || !at) return;
    setState((current) => {
      if (current.startedAt === null || at < current.startedAt) return current;
      const log = current.log ?? [];
      const lastCheck = [...log]
        .reverse()
        .find((event) => event.title === 'Monitoramento' || event.title === 'Feed indisponível');
      const title = feed.isError ? 'Feed indisponível' : 'Monitoramento';
      if (
        lastCheck &&
        (at <= lastCheck.at || (lastCheck.title === title && at - lastCheck.at < 300_000))
      )
        return current;
      const open = current.entries.filter((entry) => !entry.reason && entry.pnl === undefined);
      const detail = feed.isError
        ? 'A consulta falhou. O simulador tentará novamente.'
        : followed.length +
          ' tipsters ativos · ' +
          open.length +
          ' posições abertas · ' +
          (feed.data?.trades.length ?? 0) +
          ' operações na resposta do feed.';
      return { ...current, log: [...log, { at, title, detail }].slice(-500) };
    });
  }, [active, feed.data, feed.dataUpdatedAt, feed.errorUpdatedAt, feed.isError, followed.length]);

  const wallets = [
    ...new Set(
      state.entries
        .filter((entry) => !entry.reason && entry.pnl === undefined)
        .map((entry) => entry.wallet),
    ),
  ];
  const profiles = useQueries({
    queries: wallets.map((wallet) => ({
      queryKey: ['polymarket', 'paper-settlement', wallet],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request(
          `/api/v1/polymarket/traders/${wallet}/positions?status=CLOSED`,
          polymarketProfileSchema,
          { signal },
        ),
      refetchInterval: 60_000,
    })),
  });
  useEffect(() => {
    const closed = new Map(
      profiles.flatMap((profile, index) =>
        (profile.data?.positions ?? []).map(
          (row) => [wallets[index] + ':' + row.tokenId, row] as const,
        ),
      ),
    );
    if (
      !state.entries.some(
        (entry) =>
          !entry.reason && entry.pnl === undefined && closed.has(entry.wallet + ':' + entry.token),
      )
    )
      return;
    setState((current) => {
      let changed = false;
      const entries = current.entries.map((entry) => {
        if (entry.reason || entry.pnl !== undefined) return entry;
        const row = closed.get(entry.wallet + ':' + entry.token);
        if (
          !row ||
          row.activityAt === null ||
          row.activityAt * 1000 < entry.at ||
          row.entryCost === null ||
          row.entryCost <= 0 ||
          row.pnl === null ||
          row.entryPrice === null
        )
          return entry;
        const exitPerShare = (1 + row.pnl / row.entryCost) * row.entryPrice;
        if (!Number.isFinite(exitPerShare)) return entry;
        changed = true;
        return {
          ...entry,
          pnl: (Math.max(0, exitPerShare) * entry.odd - 1) * entry.stake,
          settledAt: row.activityAt * 1000,
        };
      });
      return changed ? { ...current, entries } : current;
    });
  });

  const history = [...state.entries].reverse();
  const entries = history.filter((row) => !row.reason);
  const rejected = history.filter((row) => row.reason);
  const openEntries = entries.filter((row) => row.pnl === undefined);
  const activityOptions = [
    { key: 'all', label: 'Todas', rows: history },
    { key: 'entries', label: 'Entradas', rows: entries },
    { key: 'open', label: 'Em aberto', rows: openEntries },
    { key: 'rejected', label: 'Descartadas', rows: rejected },
  ] as const;
  const selectedActivity =
    activityOptions.find((option) => option.key === activityFilter) ?? activityOptions[0];
  const searchTerm = activitySearch.trim().toLocaleLowerCase('pt-BR');
  const visibleActivity = selectedActivity.rows.filter((row) =>
    [row.market, row.sport, row.side, row.trader, row.wallet, row.reason].some((value) =>
      value?.toLocaleLowerCase('pt-BR').includes(searchTerm),
    ),
  );
  const settled = entries.filter((row) => row.pnl !== undefined && row.settledAt !== undefined);
  const today = day.format(new Date());
  const daily = settled.filter((row) => day.format(row.settledAt) === today);
  const monthly = settled.filter(
    (row) => day.format(row.settledAt).slice(0, 7) === today.slice(0, 7),
  );
  const todayEntries = entries.filter((row) => day.format(row.at) === today);
  const resultOptions = [
    { id: 'day', label: 'Hoje', rows: daily },
    { id: 'month', label: 'Este mês', rows: monthly },
    { id: 'all', label: 'Todo o período', rows: settled },
  ] as const;
  const resultRows = [
    ...(resultOptions.find(({ id }) => id === resultPeriod)?.rows ?? settled),
  ].sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0));
  const result = summarize(resultRows);
  let balance = 0;
  const curve = [
    { label: 'Início', balance },
    ...resultRows.map((row) => ({
      label: logTime.format(row.settledAt) + ' · ' + day.format(row.settledAt),
      balance: (balance += row.pnl ?? 0),
    })),
  ];

  const logEvents = showLog
    ? [
        ...(state.log ?? []),
        ...history.flatMap((row): LogEvent[] => {
          const selection = row.side + ' · Odd ' + odds.format(row.odd);
          const events: LogEvent[] = [
            row.reason
              ? {
                  at: row.at,
                  title: 'Entrada descartada',
                  detail: [row.trader, row.market, selection, row.reason].join(' · '),
                }
              : {
                  at: row.at,
                  title: 'Entrada simulada',
                  detail: row.trader,
                  lines: [row.market, selection + ' · Stake ' + currency.format(row.stake)],
                },
          ];
          if (row.settledAt !== undefined && row.pnl !== undefined) {
            events.push({
              at: row.settledAt,
              title: 'Posição encerrada',
              detail: row.trader,
              lines: [
                row.market + ' · ' + row.side,
                'Resultado estimado ' + currency.format(row.pnl),
              ],
            });
          }
          return events;
        }),
      ].sort((a, b) => a.at - b.at)
    : [];

  function showPositions(rows: Entry[], empty: string, activity = false) {
    if (!rows.length) return <p className="paper-empty">{empty}</p>;
    return (
      <div className="table-scroll">
        <table
          className="product-table paper-position-history"
          aria-labelledby={activity ? 'paper-activity-title' : 'paper-closed-positions'}
        >
          <thead>
            <tr>
              <th scope="col">Horário</th>
              <th scope="col">Esporte</th>
              <th scope="col">Jogo</th>
              <th scope="col">Seleção</th>
              <th scope="col">Tipster</th>
              <th scope="col">Odd</th>
              <th scope="col">Valor apostado</th>
              <th scope="col">{activity ? 'Situação' : 'Valor recebido'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <time dateTime={new Date(row.at).toISOString()}>
                    {day.format(row.at).split('-').reverse().join('/')} {time.format(row.at)}
                  </time>
                </td>
                <td>
                  {row.sport ??
                    recommendationSportOf({ eventSlug: '', title: row.market })?.label ??
                    '—'}
                </td>
                <td>{row.market}</td>
                <td>{row.side}</td>
                <td>{row.trader}</td>
                <td>{odds.format(row.odd)}</td>
                <td>{row.reason ? '—' : currency.format(row.stake)}</td>
                {activity ? (
                  <td>{row.reason ?? (row.pnl === undefined ? 'Em aberto' : 'Encerrada')}</td>
                ) : (
                  <td>
                    <span
                      className={
                        row.pnl === undefined || row.pnl === 0
                          ? undefined
                          : row.pnl > 0
                            ? 'paper-profit'
                            : 'paper-loss'
                      }
                    >
                      {currency.format(row.stake + (row.pnl ?? 0))}
                      <small>
                        {row.pnl === undefined
                          ? ''
                          : row.pnl > 0
                            ? 'Lucro'
                            : row.pnl < 0
                              ? 'Prejuízo'
                              : 'Sem lucro ou prejuízo'}
                      </small>
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="paper-bot">
      <span className="paper-status">
        {page === 'pm-bot-activate' && mode === 'real'
          ? 'Dinheiro real indisponível'
          : active
            ? 'Modo teste ativo'
            : 'Modo teste pausado'}
      </span>
      {page === 'pm-bot-account' ? (
        <BotAccount owner={owner} />
      ) : page === 'pm-bot-settings' ? (
        <section className="panel paper-panel">
          <h2>Regras de entrada</h2>
          <p>Defina o valor de cada entrada simulada e quais odds podem ser copiadas.</p>
          <form
            className="paper-config"
            key={JSON.stringify(state.settings)}
            onChange={(event) => {
              setRulesSaved(false);
              const maxOdd = event.currentTarget.elements.namedItem('maxOdd') as HTMLInputElement;
              maxOdd.setCustomValidity('');
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              const settings = {
                stake: Number(values.get('stake')),
                minOdd: Number(values.get('minOdd')),
                maxOdd: Number(values.get('maxOdd')),
                maxOpen: Number(values.get('maxOpen')),
                maxExposure: Number(values.get('maxExposure')),
                maxOddDrop: Number(values.get('maxOddDrop')),
              };
              if (settings.minOdd > settings.maxOdd) {
                const input = event.currentTarget.elements.namedItem('maxOdd') as HTMLInputElement;
                input.setCustomValidity('A odd máxima deve ser maior ou igual à mínima.');
                input.reportValidity();
                return;
              }
              setState((old) => ({ ...old, settings }));
              setRulesSaved(true);
            }}
          >
            <label>
              <span>Stake de teste (US$)</span>
              <input
                name="stake"
                type="number"
                min="0.01"
                step="0.01"
                required
                defaultValue={state.settings.stake}
              />
            </label>
            <label>
              <span>Odd mínima</span>
              <input
                name="minOdd"
                type="number"
                min="1"
                step="0.01"
                required
                defaultValue={state.settings.minOdd}
              />
            </label>
            <label>
              <span>Odd máxima</span>
              <input
                name="maxOdd"
                type="number"
                min="1"
                step="0.01"
                required
                defaultValue={state.settings.maxOdd}
                onInput={(event) => event.currentTarget.setCustomValidity('')}
              />
            </label>
            <label>
              <span>Posições simultâneas</span>
              <input
                name="maxOpen"
                type="number"
                min="0"
                step="1"
                required
                defaultValue={state.settings.maxOpen}
              />
              <small>Máximo de entradas em aberto. 0 = sem limite.</small>
            </label>
            <label>
              <span>Exposição máxima (US$)</span>
              <input
                name="maxExposure"
                type="number"
                min="0"
                step="0.01"
                required
                defaultValue={state.settings.maxExposure}
              />
              <small>Soma das stakes em aberto. 0 = sem limite.</small>
            </label>
            <label>
              <span>Queda máxima de odd</span>
              <select name="maxOddDrop" defaultValue={state.settings.maxOddDrop}>
                <option value={0}>Desativada</option>
                {[0.05, 0.1, 0.15, 0.2, 0.3, 0.5].map((drop) => (
                  <option key={drop} value={drop}>
                    {odds.format(drop)}
                  </option>
                ))}
              </select>
              <small>
                Compara a odd do tipster com a operação mais recente do mesmo mercado e lado no
                feed.
              </small>
            </label>
            <div className="paper-config-actions">
              <Button type="submit">Salvar regras</Button>
              {rulesSaved && <span role="status">Regras salvas.</span>}
            </div>
          </form>
          <h3>Tipsters monitorados ({followed.length})</h3>
          <ul className="paper-wallets">
            {followed.map((item) => (
              <li key={item.id}>{item.userName || item.proxyWallet}</li>
            ))}
          </ul>
          <a href="#pm-favorites">Gerenciar favoritos</a>
        </section>
      ) : page === 'pm-bot-activate' ? (
        <>
          <div className="paper-heading">
            <div className="paper-toggle" role="group" aria-label="Visualização do bot">
              <button
                type="button"
                className="global-chip"
                aria-pressed={!showLog}
                onClick={() => setShowLog(false)}
              >
                Painel
              </button>
              <button
                type="button"
                className="global-chip"
                aria-pressed={showLog}
                onClick={() => setShowLog(true)}
              >
                Log de decisões
              </button>
            </div>
            <div className="paper-toggle">
              <label className="paper-select">
                Modo
                <select
                  value={mode}
                  disabled={active}
                  onChange={(event) => setMode(event.target.value === 'real' ? 'real' : 'test')}
                >
                  <option value="test">Teste</option>
                  <option value="real">Dinheiro real</option>
                </select>
              </label>
              <Button
                disabled={!active && mode === 'real'}
                variant={active ? 'secondary' : 'default'}
                onClick={() =>
                  setState((old) => {
                    const at = Date.now();
                    const stopping = old.startedAt !== null;
                    const event = {
                      at,
                      title: stopping ? 'Simulação pausada' : 'Modo teste iniciado',
                      detail: stopping
                        ? 'Histórico e posições salvos neste navegador.'
                        : 'Somente novas compras desde a ativação. Odds de ' +
                          odds.format(old.settings.minOdd) +
                          ' a ' +
                          odds.format(old.settings.maxOdd) +
                          ' · stake ' +
                          currency.format(old.settings.stake) +
                          '.',
                    };
                    return {
                      ...old,
                      startedAt: stopping ? null : at,
                      log: [...(old.log ?? []), event].slice(-500),
                    };
                  })
                }
              >
                {active ? 'Desativar bot' : 'Ativar bot'}
              </Button>
            </div>
          </div>
          {!showLog &&
            (mode === 'real' ? (
              <section className="panel paper-panel">
                <h2>Modo dinheiro real</h2>
                <p>
                  A ativação depende da autenticação da conta e da integração de ordens da
                  Polymarket.
                </p>
              </section>
            ) : (
              <section className="panel paper-panel">
                <div className="paper-heading">
                  <div>
                    <h2>{active ? 'Modo teste · Em execução' : 'Modo teste · Pausado'}</h2>
                    <p>
                      {active
                        ? 'Simulação com as cotações observadas no feed.'
                        : 'Ative o bot para simular novas entradas.'}
                    </p>
                  </div>
                </div>
                {feed.isError && (
                  <p role="alert">Feed indisponível. A próxima atualização tentará novamente.</p>
                )}
                <div className="paper-metrics">
                  <Metric label="Tipsters ativos" value={String(followed.length)} />
                  <Metric label="Stake por entrada" value={currency.format(state.settings.stake)} />
                  <Metric label="Entradas hoje" value={String(todayEntries.length)} />
                  <Metric
                    label="Posições abertas"
                    value={String(entries.length - settled.length)}
                  />
                  <Metric label="Resultado de hoje" value={currency.format(summarize(daily).pnl)} />
                </div>
              </section>
            ))}
          {showLog ? (
            <section aria-labelledby="paper-log-title">
              <h2 id="paper-log-title">Log de decisões · Modo teste</h2>
              {logEvents.length ? (
                <ol className="paper-log">
                  {logEvents.map((event, index) => (
                    <li key={event.at + ':' + index}>
                      <time
                        dateTime={new Date(event.at).toISOString()}
                        title={day.format(event.at)}
                      >
                        {logTime.format(event.at)}
                      </time>
                      <div>
                        <strong>
                          {logIcons[event.title] && (
                            <span aria-hidden="true">{logIcons[event.title]} </span>
                          )}
                          {event.title}
                        </strong>
                        {event.detail && <> · {event.detail}</>}
                        {event.lines && (
                          <div className="paper-log-detail">{event.lines.join('\n')}</div>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="paper-empty">Nenhum evento registrado.</p>
              )}
            </section>
          ) : (
            mode === 'test' && (
              <section
                className="panel paper-panel paper-activity"
                aria-labelledby="paper-activity-title"
              >
                <div className="paper-heading">
                  <h2 id="paper-activity-title">Atividade do bot</h2>
                  <label className="paper-search">
                    Buscar atividade
                    <input
                      type="search"
                      placeholder="Mercado, seleção ou tipster"
                      value={activitySearch}
                      onChange={(event) => setActivitySearch(event.target.value)}
                    />
                  </label>
                </div>
                <label className="paper-select">
                  Situação
                  <select
                    value={selectedActivity.key}
                    onChange={(event) =>
                      setActivityFilter(event.target.value as typeof activityFilter)
                    }
                  >
                    {activityOptions.map(({ key, label, rows }) => (
                      <option key={key} value={key}>
                        {label} ({rows.length})
                      </option>
                    ))}
                  </select>
                </label>
                {showPositions(
                  visibleActivity,
                  searchTerm
                    ? 'Nenhuma atividade encontrada para a busca.'
                    : 'Nenhuma atividade nessa situação.',
                  true,
                )}
              </section>
            )
          )}
        </>
      ) : (
        <section className="panel paper-panel">
          <div className="paper-heading paper-results-heading">
            <div>
              <h2>Desempenho simulado</h2>
              <p>Posições encerradas · Valores estimados antes de taxas</p>
            </div>
            <label className="paper-select">
              Período
              <select
                value={resultPeriod}
                onChange={(event) => setResultPeriod(event.target.value as typeof resultPeriod)}
              >
                {resultOptions.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="paper-metrics paper-results">
            <Metric label="Resultado líquido" value={currency.format(result.pnl)} />
            <Metric label="Total apostado" value={currency.format(result.staked)} />
            <Metric
              label="Retorno total"
              value={currency.format(result.staked + result.pnl)}
              detail="Inclui o valor recuperado das stakes."
            />
            <Metric label="ROI" value={result.roi} />
            <Metric
              label="Acerto"
              value={result.hit}
              detail={result.won + ' de ' + resultRows.length + ' posições com lucro'}
            />
            <Metric label="Odd média" value={result.mean} />
            <Metric label="Maior queda acumulada" value={currency.format(result.drawdown)} />
          </div>
          <h3>Saldo acumulado</h3>
          {resultRows.length > 0 && (
            <div
              className="paper-chart"
              role="group"
              aria-label="Gráfico do resultado acumulado em dólares"
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ right: 18, top: 10 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="label" tick={false} />
                  <YAxis width={76} tickFormatter={(value: number) => currency.format(value)} />
                  <ReferenceLine y={0} stroke="var(--text-secondary)" strokeDasharray="4 4" />
                  <Tooltip formatter={(value) => currency.format(Number(value))} />
                  <Line
                    type="linear"
                    dataKey="balance"
                    name="Saldo acumulado"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    dot={resultRows.length <= 20}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          <h3 id="paper-closed-positions">Posições encerradas ({resultRows.length})</h3>
          {showPositions(
            [...resultRows].reverse(),
            'Nenhuma posição simulada encerrada neste período.',
          )}
        </section>
      )}
    </div>
  );
}
