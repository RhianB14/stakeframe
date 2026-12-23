import { ResponsiveTable } from './responsive-table.js';
import { DeclinedSignals, uniqueDeclines } from './polymarket-decisions.js';
import { PolymarketProfit } from './polymarket-profit.js';
import { DeliveryReceipts, useBotHash } from './polymarket-delivery.js';
import { PolymarketTelegramPage } from './polymarket-favorites.js';
import {
  botPositionHref,
  displayedGameTime,
  formatPolymarketEventTime,
  positionBalance,
  positionCost,
  positionEntryTime,
  positionEventDate,
  positionRealizations,
  positionRealized,
  portfolioResult,
  tradingFees,
} from '@stakeframe/shared';
import { executionDelay, formatExecutionDelay } from './polymarket-real-summary.js';
import {
  applyPaperEntries,
  applyPaperSettlements,
  eligiblePaperTrades,
  currency,
  defaults,
  odds,
  shortTipster,
  type Entry,
  type State,
  type LogEvent,
} from './polymarket-paper-engine.js';
import { recommendationSportOf } from './polymarket-sports.js';
import { useSavedFilter } from './saved-filter.js';
import { useEffect, useRef, useState } from 'react';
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
  polymarketPaperBooksSchema,
  polymarketPaperResolutionsSchema,
  polymarketPaperStateSchema,
  polymarketPaperTokenPattern,
  polymarketRegionCheckSchema,
  polymarketWalletVerificationSchema,
  polymarketWalletBalanceSchema,
} from '@stakeframe/shared';
import { Button } from '../components/ui/button.js';
import { request } from './api.js';
import './polymarket-bot.css';
import './bot-review.css';
import { TrialBoard } from './trial-board.js';

export type BotPage =
  'pm-bot-account' | 'pm-bot-settings' | 'pm-bot-activate' | 'pm-bot-results' | 'pm-telegram';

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
const balanceTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'medium',
});
const logIcons: Readonly<Record<string, string>> = {
  'Entrada simulada': '🎯',
  'Entrada confirmada': '🎯',
  'Reforço simulado': '➕',
  'Entrada descartada': '⏭️',
  'Posição encerrada': '✅',
  'Saída parcial simulada': '↘️',
  Monitoramento: '♻️',
  'Monitoramento real': '♻️',
  'Feed real indisponível': '⚠️',
  'Modo teste iniciado': '🧪',
  'Simulação pausada': '⏸️',
  'Feed indisponível': '⚠️',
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

type BotAccountDetails = { address: string; type: string; signer?: string; verified?: boolean };

function accountStorageKey(owner: string) {
  return 'stakeframe.paper-bot.account.' + owner;
}

function readBotAccount(owner: string): BotAccountDetails | null {
  try {
    return JSON.parse(
      localStorage.getItem(accountStorageKey(owner)) ?? 'null',
    ) as BotAccountDetails | null;
  } catch {
    return null;
  }
}

function BotAccount({
  owner,
  account,
  setAccount,
  executor,
}: {
  owner: string;
  account: BotAccountDetails | null;
  setAccount: (account: BotAccountDetails) => void;
  executor: { lastSeenAt: string | null } | null;
}) {
  const key = accountStorageKey(owner);
  const region = useQuery({
    queryKey: ['polymarket', 'execution-region', owner],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/execution-region', polymarketRegionCheckSchema, { signal }),
    enabled: Boolean(account?.address),
    staleTime: 60_000,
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
  const [verifying, setVerifying] = useState(false);
  return (
    <section className="panel paper-panel paper-account">
      <h2>Carteira da conta</h2>
      <p>O modo teste funciona sem carteira.</p>
      <div className="paper-account-connect">
        <section aria-labelledby="paper-account-identify">
          <h3 id="paper-account-identify">Conexão da conta</h3>
          <form
            className="paper-config paper-account-form"
            onChange={() => setMessage('')}
            onSubmit={async (event) => {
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
              const keyField = event.currentTarget.elements.namedItem(
                'privateKey',
              ) as HTMLInputElement;
              const secret = keyField.value.trim();
              let details: BotAccountDetails = {
                address,
                type: walletType,
                signer,
                verified:
                  account?.verified === true &&
                  account.address.toLowerCase() === address.toLowerCase(),
              };
              if (secret) {
                const normalized = secret.startsWith('0x') ? secret : '0x' + secret;
                if (!/^0x[0-9a-f]{64}$/i.test(normalized)) {
                  setMessage('Informe uma chave privada hexadecimal válida.');
                  return;
                }
                keyField.value = '';
                setVerifying(true);
                try {
                  const result = await request(
                    '/api/v1/polymarket/verify-wallet',
                    polymarketWalletVerificationSchema,
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ wallet: address, key: normalized }),
                    },
                  );
                  if (result.status !== 'verified') {
                    setMessage('A Polymarket não confirmou a conexão com essa chave e endereço.');
                    return;
                  }
                  const type = ['eoa', 'proxy', 'safe', 'deposit'][result.walletType] ?? 'unknown';
                  details = { address: result.wallet, type, signer: result.signer, verified: true };
                  setWalletType(type);
                } catch {
                  setMessage('Não foi possível verificar a carteira no servidor.');
                  return;
                } finally {
                  setVerifying(false);
                }
              }
              try {
                const remember = form.has('remember');
                if (remember) localStorage.setItem(key, JSON.stringify(details));
                else localStorage.removeItem(key);
                setAccount(details);
                if (account?.address) void region.refetch();
                setMessage(
                  secret
                    ? 'Carteira autenticada para leitura. Chave privada descartada após a verificação.'
                    : remember
                      ? 'Dados públicos salvos neste navegador.'
                      : 'Dados mantidos apenas enquanto esta tela estiver aberta.',
                );
              } catch {
                setMessage('O navegador não permitiu salvar os dados.');
              }
            }}
          >
            <label>
              <span>Chave privada</span>
              <input
                name="privateKey"
                type="password"
                placeholder="0x…"
                autoComplete="off"
                spellCheck={false}
                disabled={verifying}
              />
              <small>
                Opcional para salvar o endereço. Ao verificar, a chave é usada uma vez pelo servidor
                e não é armazenada.
              </small>
            </label>
            <label>
              <span>Endereço do perfil Polymarket</span>
              <small>Na Polymarket, abra Settings → Profile → Address e copie o endereço 0x.</small>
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
            <details className="paper-account-advanced">
              <summary>Configuração avançada</summary>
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
            </details>
            <label className="paper-account-remember">
              <input type="checkbox" name="remember" defaultChecked />
              Lembrar os dados públicos neste navegador
            </label>
            <div className="paper-config-actions">
              <Button type="submit" disabled={verifying}>
                {verifying ? 'Verificando…' : 'Salvar e verificar'}
              </Button>
              {message && <span role="status">{message}</span>}
            </div>
          </form>
          <div className="paper-account-status">
            <strong className={account?.verified ? 'paper-profit' : undefined}>
              {account?.verified
                ? 'Carteira verificada'
                : account
                  ? 'Endereço salvo · verificação pendente'
                  : 'Carteira desconectada'}
            </strong>
            <p role="status">Servidor do site · {regionStatus}</p>
            <p>
              Executor de simulação na VPS ·{' '}
              {executor?.lastSeenAt && Date.now() - Date.parse(executor.lastSeenAt) < 30000
                ? 'online'
                : executor
                  ? 'sem comunicação'
                  : 'ainda não conectado'}
            </p>
            <details>
              <summary>Por que o dinheiro real está indisponível?</summary>
              <p>
                A verificação confirma a carteira. O executor na VPS opera em modo teste. Ordens
                reais dependem da integração de assinatura e envio e da confirmação de elegibilidade
                da conta.
              </p>
            </details>
          </div>
          <details className="paper-account-advanced">
            <summary>Carteira do navegador e ajuda</summary>
            <BotWallet />
            <a
              href="https://docs.polymarket.com/trading/wallets-auth"
              target="_blank"
              rel="noreferrer"
            >
              Guia oficial de carteiras e autenticação
            </a>
          </details>
        </section>
      </div>
    </section>
  );
}

export function PolymarketBankroll({ owner }: { owner: string }) {
  const account = readBotAccount(owner);
  return (
    <section className="bankroll-reference-card">
      <h2>Banca Polymarket</h2>
      {account?.verified && walletAddress([account.address]) ? (
        <WalletBalance address={account.address} owner={owner} />
      ) : (
        <a href="#pm-bot-account">Conectar conta Polymarket</a>
      )}
    </section>
  );
}

function WalletBalance({
  address,
  owner,
  asset = 'pUSD',
}: {
  address: string;
  owner: string;
  asset?: 'pUSD' | 'USDC';
}) {
  const balance = useQuery({
    queryKey: ['polymarket', 'wallet-balance', owner, address.toLowerCase(), asset],
    queryFn: async ({ signal }) => {
      const result = await request(
        '/api/v1/polymarket/wallets/' + encodeURIComponent(address) + '/balance?asset=' + asset,
        polymarketWalletBalanceSchema,
        { signal },
      );
      if (result.balance === null || (result.asset ?? 'pUSD') !== asset)
        throw new Error('Balance unavailable');
      return result.balance;
    },
    refetchInterval: 8000,
    retry: false,
  });
  const amount = balance.data === undefined ? '—' : odds.format(Number(balance.data)) + ' ' + asset;
  const detail = balance.isError
    ? balance.data === undefined
      ? 'Saldo indisponível. Tentando novamente.'
      : 'Último saldo confirmado · atualização indisponível'
    : balance.dataUpdatedAt
      ? 'Polygon · atualizado às ' + logTime.format(balance.dataUpdatedAt)
      : 'Consultando saldo na Polygon…';
  return <Metric label="Saldo da carteira" value={amount} detail={detail} />;
}

function Metric({
  label,
  value,
  detail,
  tone,
  primary,
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: string | undefined;
  primary?: boolean;
}) {
  return (
    <div className={primary ? 'paper-metric paper-metric-primary' : 'paper-metric'}>
      <span>{label}</span>
      <strong className={tone}>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function TradingBalances({
  real,
  ready,
  offline,
}: {
  real: State['real'];
  ready: boolean;
  offline: boolean;
}) {
  const balances = real?.balances;
  const available = balances ? balances.available : ready ? (real?.buyingPower ?? null) : null;
  const at = balances?.checkedAt ?? real?.checkedAt ?? 0;
  const stale = offline || Date.now() - at > 60_000;
  const detail = (amount: number | null) => {
    if (amount === null) return balances ? 'Consulta indisponível' : 'Aguardando leitura da VPS';
    const time = balanceTime.format(at);
    return stale ? `Atualização atrasada · Última leitura em ${time}` : `Atualizado em ${time}`;
  };
  const portfolio = balances?.portfolio ?? null;
  return (
    <>
      <Metric
        label="Disponível para negociar"
        value={available === null ? '—' : currency.format(available)}
        detail={detail(available)}
      />
      <Metric
        label="Valor do portfólio"
        value={portfolio === null ? '—' : currency.format(portfolio)}
        detail={`Caixa + valor das posições · ${detail(portfolio)}`}
      />
    </>
  );
}

function summarize(rows: Entry[], movements: { pnl: number; cost: number }[]) {
  let pnl = 0,
    peak = 0,
    drawdown = 0,
    won = 0,
    staked = 0,
    oddSum = 0;
  for (const { pnl: result, cost } of movements) {
    pnl += result;
    peak = Math.max(peak, pnl);
    drawdown = Math.max(drawdown, peak - pnl);
    staked += cost;
  }
  for (const row of rows) {
    if ((row.pnl ?? 0) > 0) won += 1;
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

type ActivityLog = LogEvent & { wallet?: string; orderId?: string };

export function PolymarketBot({
  page,
  owner,
  view,
  changeView,
}: {
  page: BotPage;
  owner: string;
  view?: 'real' | 'test' | undefined;
  changeView?: (test: boolean) => void;
}) {
  const key = 'stakeframe.paper-bot.v1.' + owner;
  const [state, setState] = useState(() => readState(key));
  const [activityFilter, setActivityFilter] = useSavedFilter<
    'all' | 'entries' | 'open' | 'active' | 'residual' | 'closed' | 'rejected'
  >('pm-bot.activity.' + owner, 'entries');
  const [activityTipster, setActivityTipster] = useSavedFilter(
    'pm-bot.activity-tipster.' + owner,
    '',
  );
  const [resultsTipster, setResultsTipster] = useSavedFilter('pm-bot.results-tipster.' + owner, '');
  const [activitySearch, setActivitySearch] = useSavedFilter('pm-bot.search.' + owner, '');
  const [pageSize, setPageSize] = useSavedFilter<30 | 50 | 100>('pm-bot.page-size.' + owner, 30);
  const [activityPage, setActivityPage] = useState(0);
  const logRef = useRef<HTMLOListElement>(null);
  const [rulesSaved, setRulesSaved] = useState(false);
  const [botAccount, setBotAccount] = useState(() => readBotAccount(owner));
  const [resultPeriod, setResultPeriod] = useSavedFilter<'day' | 'month' | 'all'>(
    'pm-bot.results.' + owner,
    'all',
  );
  const [localMode, setMode] = useState<'test' | 'real'>('test');
  const mode = view ?? localMode;
  const [showLog, setShowLog] = useState(false);
  const [logFilter, setLogFilter] = useState('all');
  const [logSearch, setLogSearch] = useState('');
  const [logDate, setLogDate] = useState('');
  const hash = useBotHash();
  const focusedReceipt = new URLSearchParams(hash.split('?')[1]).has('receipt');
  const realLogLink =
    page === 'pm-bot-activate' && new URLSearchParams(hash.split('?')[1]).get('section') === 'log';
  useEffect(() => {
    if (page !== 'pm-bot-activate') return;
    const params = new URLSearchParams(hash.split('?')[1]);
    const kind = params.get('kind') ?? 'all';
    setShowLog(params.get('section') === 'log');
    setLogFilter(
      ['entry', 'exit', 'discard', 'queue', 'blocked', 'system'].includes(kind) ? kind : 'all',
    );
    setLogSearch('');
    setLogDate('');
  }, [hash, page]);
  const active = state.startedAt !== null;
  const massTest = mode === 'test' && state.settings.paperUniverse > 0;
  const [remoteExecutor, setRemoteExecutor] = useState<{ lastSeenAt: string | null } | null>(null);
  const realActive = state.real?.requestedAt != null;
  const hasRealHistory = !!state.real;
  const realReady =
    Date.now() - Date.parse(remoteExecutor?.lastSeenAt ?? '') < 120_000 &&
    Date.now() - (state.real?.checkedAt ?? 0) < 120_000;
  const realCanBuy =
    realReady && !state.real?.closedOnly && (state.real?.buyingPower ?? 0) >= state.settings.stake;

  const localActive = active && !remoteExecutor && !state.settings.paperUniverse;
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* in-memory session */
    }
  }, [key, state]);
  const [syncStatus, setSyncStatus] = useState<'loading' | 'ready' | 'offline'>('loading');
  useEffect(() => {
    if (syncStatus === 'ready' && realActive) setMode('real');
    else if (page === 'pm-bot-activate' && active) setMode('test');
    else if (!view && realLogLink && syncStatus === 'ready' && hasRealHistory) setMode('real');
  }, [realActive, syncStatus, page, active, realLogLink, view, hasRealHistory]);
  const syncState = useRef(state);
  syncState.current = state;
  useEffect(() => {
    const url = '/api/v1/polymarket/paper-state';
    const abort = new AbortController();
    let revision: number | undefined;
    let synced: State | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      const local = syncState.current;
      try {
        const hasChanges =
          local.startedAt !== null ||
          local.real?.requestedAt != null ||
          local.entries.length > 0 ||
          Boolean(local.log?.length) ||
          JSON.stringify(local.settings) !== JSON.stringify(defaults);
        const upload = revision !== undefined && local !== synced && (revision > 0 || hasChanges);
        const snapshot = await request(url, polymarketPaperStateSchema, {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]),
          ...(upload
            ? {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ revision, state: local }),
              }
            : {}),
        });
        if (abort.signal.aborted) return;
        if (snapshot.state && (upload || snapshot.revision !== revision)) {
          const remote = snapshot.state as State;
          const hydrated = { ...remote, settings: { ...defaults, ...remote.settings } };
          if (upload && snapshot.saved) {
            synced = local;
          } else {
            if (upload || (revision === undefined && local.entries.length > 0)) {
              try {
                localStorage.setItem(key + '.before-sync', JSON.stringify(syncState.current));
              } catch {
                /* browser storage unavailable */
              }
            }
            synced = hydrated;
            setState(hydrated);
          }
        }
        if (!upload) setRemoteExecutor(snapshot.executor ?? null);
        revision = snapshot.revision;
        setSyncStatus('ready');
      } catch {
        if (!abort.signal.aborted) setSyncStatus('offline');
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(sync, 4000);
      }
    }
    void sync();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [owner, key]);
  const favorites = useQuery({
    queryKey: ['polymarket', 'favorites'],
    queryFn: () => request('/api/v1/polymarket/favorites', polymarketFavoritesResponseSchema),
  });
  const followed = favorites.data?.favorites.filter((item) => !item.tipsPaused) ?? [];
  const feed = useQuery({
    queryKey: ['polymarket', 'favorites', 'paper-feed'],
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/favorites/feed', polymarketTradeFeedSchema, { signal }),
    enabled: localActive && syncStatus !== 'loading',
    refetchInterval: 8000,
  });
  const currentBot = useRef(state);
  const [bookError, setBookError] = useState(false);
  useEffect(() => {
    currentBot.current = state;
  }, [state]);
  useEffect(() => {
    if (!localActive || !feed.data || !favorites.data) return;
    const snapshot = currentBot.current;
    const traders = new Map(
      favorites.data.favorites
        .filter((item) => !item.tipsPaused)
        .map((item) => [item.proxyWallet.toLowerCase(), item]),
    );
    const startedAt = snapshot.startedAt;
    const trades = eligiblePaperTrades(snapshot, feed.data.trades, traders);
    if (!trades.length) return;
    const tokens = [
      ...new Set(
        trades
          .map((trade) => trade.tokenId)
          .filter((token) => polymarketPaperTokenPattern.test(token)),
      ),
    ];
    const controller = new AbortController();
    async function processTrades() {
      try {
        const books = new Map(
          (tokens.length
            ? await request('/api/v1/polymarket/paper-books', polymarketPaperBooksSchema, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tokens }),
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
              })
            : []
          ).map((book) => [book.asset_id, book]),
        );
        if (controller.signal.aborted) return;
        setBookError(false);
        setState((current) => {
          if (current.startedAt !== startedAt || current.settings !== snapshot.settings)
            return current;
          return applyPaperEntries(current, trades, traders, books);
        });
      } catch {
        if (!controller.signal.aborted) setBookError(true);
      }
    }
    void processTrades();
    return () => controller.abort();
  }, [localActive, feed.data, feed.dataUpdatedAt, favorites.data]);

  useEffect(() => {
    const at = feed.isError ? feed.errorUpdatedAt : feed.dataUpdatedAt;
    if (!localActive || !at) return;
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
  }, [
    localActive,
    feed.data,
    feed.dataUpdatedAt,
    feed.errorUpdatedAt,
    feed.isError,
    followed.length,
  ]);

  const openTokens = [
    ...new Set(
      state.entries
        .filter(
          (entry) =>
            !entry.reason &&
            entry.pnl === undefined &&
            polymarketPaperTokenPattern.test(entry.token),
        )
        .map((entry) => entry.token),
    ),
  ].sort();
  const marketResults = useQuery({
    queryKey: ['polymarket', 'paper-resolutions', openTokens],
    enabled: !remoteExecutor && syncStatus !== 'loading' && openTokens.length > 0,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const batches = Array.from({ length: Math.ceil(openTokens.length / 250) }, (_, i) =>
        openTokens.slice(i * 250, (i + 1) * 250),
      );
      const results = await Promise.allSettled(
        batches.map((tokens) =>
          request('/api/v1/polymarket/paper-resolutions', polymarketPaperResolutionsSchema, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tokens }),
            signal,
          }),
        ),
      );
      return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    },
  });
  const officialPayouts = new Map(marketResults.data?.map((row) => [row.token, row]));
  const wallets = [
    ...new Set(
      state.entries
        .filter((entry) => !entry.reason && entry.pnl === undefined)
        .map((entry) => entry.wallet.toLowerCase()),
    ),
  ];
  const profiles = useQueries({
    queries: wallets.map((wallet) => {
      const sell =
        feed.data?.trades.reduce(
          (timestamp, trade) =>
            trade.wallet.toLowerCase() === wallet && trade.side === 'SELL'
              ? Math.max(timestamp, trade.timestamp)
              : timestamp,
          0,
        ) ?? 0;
      return {
        queryKey: ['polymarket', 'paper-exit-positions', wallet, sell],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const positions = (status: 'OPEN' | 'CLOSED', cursor?: string) =>
            request(
              `/api/v1/polymarket/traders/${wallet}/positions?` +
                new URLSearchParams({ status, ...(cursor ? { cursor } : {}) }),
              polymarketProfileSchema,
              { signal },
            );
          const [first, closed] = await Promise.all([positions('OPEN'), positions('CLOSED')]);
          const open = [...first.positions];
          const resolved = [...(first.resolvedPositions ?? [])];
          let cursor = first.nextCursor;
          for (let page = 1; cursor && page < 10; page += 1) {
            const next = await positions('OPEN', cursor);
            open.push(...next.positions);
            resolved.push(...(next.resolvedPositions ?? []));
            cursor = next.nextCursor;
          }
          return { open, resolved, closed: closed.positions, complete: !cursor };
        },
        enabled: localActive && syncStatus !== 'loading',
        refetchInterval: 60_000,
      };
    }),
  });
  const exits = new Set<string>();
  const resolutions = new Map<string, { payout: number; at?: number }>();
  for (const entry of state.entries) {
    if (entry.reason || entry.pnl !== undefined) continue;
    const official = officialPayouts.get(entry.token);
    if (official) {
      const resolvedAt = Date.parse(official.resolvedAt ?? '');
      resolutions.set(entry.id, {
        payout: official.payout,
        ...(Number.isFinite(resolvedAt) && resolvedAt >= entry.at ? { at: resolvedAt } : {}),
      });
      continue;
    }
    const profile = profiles[wallets.indexOf(entry.wallet.toLowerCase())]?.data;
    const closed = profile?.closed.find(
      (row) =>
        row.tokenId === entry.token &&
        row.activityAt !== null &&
        row.activityAt * 1000 >= (entry.lastEntryAt ?? entry.at),
    );
    if (profile?.open.some((row) => row.tokenId === entry.token)) continue;
    const resolved = profile?.resolved.find((row) => row.tokenId === entry.token);
    if (resolved) {
      if (
        resolved.entryCost !== null &&
        resolved.entryCost > 0 &&
        resolved.entryPrice !== null &&
        resolved.pnl !== null
      ) {
        const payout = Math.max(
          0,
          Math.min(1, (1 + resolved.pnl / resolved.entryCost) * resolved.entryPrice),
        );
        if (Number.isFinite(payout)) resolutions.set(entry.id, { payout });
      }
    } else if (entry.exitPending || (profile?.complete && closed)) {
      exits.add(entry.id);
    }
  }
  const exitTokens = [
    ...new Set(
      state.entries
        .filter((entry) => exits.has(entry.id) && polymarketPaperTokenPattern.test(entry.token))
        .map((entry) => entry.token),
    ),
  ].sort();
  const exitBooks = useQuery({
    queryKey: ['polymarket', 'paper-exit-books', exitTokens],
    enabled: localActive && exitTokens.length > 0,
    refetchInterval: 8000,
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/paper-books', polymarketPaperBooksSchema, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokens: exitTokens }),
        signal,
      }),
  });
  useEffect(() => {
    if (remoteExecutor || (!resolutions.size && (!localActive || !exits.size))) return;
    const books = new Map(exitBooks.data?.map((book) => [book.asset_id, book]) ?? []);
    setState((current) =>
      applyPaperSettlements(
        current,
        Date.now(),
        resolutions,
        exits,
        exitBooks.isError ? new Map() : books,
      ),
    );
  });

  const timingByTrade = new Map(feed.data?.trades.map((trade) => [trade.id, trade.timing]));
  const realComparison = new Map(state.real?.entries.map((row) => [row.id, row]));
  const realEntries = (state.real?.entries ?? []).map((entry) => {
    const annotation = state.real?.annotations?.[entry.orderId];
    return annotation
      ? {
          ...entry,
          market: annotation.label || entry.market,
          sport: annotation.sport || entry.sport,
          timing: displayedGameTime(entry.timing, annotation.startsAt),
        }
      : entry;
  });
  const history = (
    mode === 'real'
      ? [...realEntries, ...(state.real?.rejected ?? [])].sort(
          (a, b) => positionEntryTime(a) - positionEntryTime(b),
        )
      : state.entries
  )
    .map((row) => {
      const timing = timingByTrade.get(row.id);
      return row.timing || !timing ? row : { ...row, timing };
    })
    .reverse();
  const tipsters = [
    ...new Map(history.map((row) => [row.wallet.toLowerCase(), row.trader])).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  const knownTipsters = new Set(tipsters.map(([id]) => id));
  function tipsterMatches(row: Entry, wallet: string) {
    return !knownTipsters.has(wallet) || row.wallet.toLowerCase() === wallet;
  }
  function tipsterFilter(value: string, change: (wallet: string) => void) {
    return (
      <label className="paper-select">
        Tipster
        <select
          value={knownTipsters.has(value) ? value : ''}
          onChange={(event) => change(event.target.value)}
        >
          <option value="">Todos os tipsters</option>
          {tipsters.map(([id, name]) => (
            <option value={id} key={id}>
              {shortTipster(name)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const entries = history.filter((row) => !row.reason);
  const rejected = history.filter((row) => row.reason);
  const openEntries = entries.filter((row) => row.pnl === undefined);
  const residual = openEntries.filter((row) => positionBalance(row).residual);
  const activeEntries = openEntries.filter((row) => !positionBalance(row).residual);
  const activityOptions = [
    { key: 'all', label: 'Atividade com descartes', rows: history },
    { key: 'entries', label: 'Entradas', rows: entries },
    { key: 'open', label: 'Em aberto', rows: activeEntries },
    { key: 'residual', label: 'Saldo residual', rows: residual },
    { key: 'closed', label: 'Encerradas', rows: entries.filter((row) => row.pnl !== undefined) },
    { key: 'rejected', label: 'Descartadas', rows: rejected },
  ] as const;
  const selectedActivity =
    activityOptions.find(
      (option) => option.key === (activityFilter === 'active' ? 'open' : activityFilter),
    ) ?? activityOptions[0];
  const searchTerm = activitySearch.trim().toLocaleLowerCase('pt-BR');
  const matchingActivity = new Set(
    history.filter(
      (row) =>
        tipsterMatches(row, activityTipster) &&
        [row.market, row.sport, row.side, row.trader, row.wallet, row.reason].some((value) =>
          value?.toLocaleLowerCase('pt-BR').includes(searchTerm),
        ),
    ),
  );
  const visibleActivity = selectedActivity.rows.filter((row) => matchingActivity.has(row));
  const pageCount = Math.max(1, Math.ceil(visibleActivity.length / pageSize));
  const currentPage = Math.min(activityPage, pageCount - 1);
  const activityRows = visibleActivity.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const quoteTokens = [
    ...new Set(
      activityRows
        .filter((row) => !row.reason && row.pnl === undefined)
        .map((row) => row.token)
        .filter((token) => polymarketPaperTokenPattern.test(token)),
    ),
  ].sort();
  const liveQuotes = useQuery({
    queryKey: ['polymarket', 'paper-activity-quotes', quoteTokens],
    enabled: page === 'pm-bot-activate' && !showLog && quoteTokens.length > 0,
    refetchInterval: 8000,
    retry: false,
    queryFn: ({ signal }) =>
      request('/api/v1/polymarket/paper-books', polymarketPaperBooksSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tokens: quoteTokens }),
        signal,
      }),
  });
  const currentOdds = new Map(
    liveQuotes.isError
      ? []
      : liveQuotes.data?.flatMap((book) => {
          const price = book.asks.reduce((min, level) => {
            const price = Number(level.price);
            return price > 0 && price <= 1 && Number(level.size) > 0 ? Math.min(price, min) : min;
          }, Infinity);
          return Number.isFinite(price) ? [[book.asset_id, 1 / price] as const] : [];
        }),
  );
  const today = day.format(new Date());
  const todayEntries = entries.filter((row) => day.format(positionEntryTime(row)) === today);
  const resultOptions = [
    { id: 'day', label: 'Hoje' },
    { id: 'month', label: 'Este mês' },
    { id: 'all', label: 'Todo o período' },
  ] as const;
  const inPeriod = (date: string | null) =>
    resultPeriod === 'all' ||
    (date !== null &&
      (resultPeriod === 'day' ? date === today : date.startsWith(today.slice(0, 7))));
  const matchesResult = (row: Entry) =>
    !row.reason && tipsterMatches(row, resultsTipster) && inPeriod(positionEventDate(row));
  const realRows = mode === 'real' ? realEntries.filter(matchesResult) : [];
  const currentPositions = openEntries.filter(matchesResult);
  const openStake = currentPositions.reduce((total, row) => total + positionBalance(row).cost, 0);
  const residualCount = currentPositions.filter((row) => positionBalance(row).residual).length;
  const resultRows = (mode === 'real' ? realRows : entries.filter(matchesResult))
    .filter((row) => row.pnl !== undefined)
    .sort(
      (a, b) =>
        (positionEventDate(a) ?? '').localeCompare(positionEventDate(b) ?? '') ||
        (a.settledAt ?? 0) - (b.settledAt ?? 0),
    );
  const fees = tradingFees(realRows);
  const allFees = tradingFees(state.real?.entries ?? []);
  const portfolio = state.real?.balances?.portfolio;
  const net = portfolioResult(state.bankroll, portfolio);
  // Available cash may exclude reservations and funds above the trading allowance.
  const openValue = state.real?.balances?.positionsValue;
  const openReturn =
    openValue == null || mode !== 'real'
      ? null
      : openValue - openEntries.reduce((total, row) => total + positionBalance(row).cost, 0);
  const beforeFees =
    net == null || allFees.pending || allFees.total == null ? null : net + allFees.total;
  const realizedToday =
    mode === 'real'
      ? realEntries
          .filter((row) => positionEventDate(row) === today)
          .reduce((sum, row) => sum + (positionRealized(row) ?? 0), 0)
      : entries
          .filter((row) => positionEventDate(row) === today)
          .reduce((sum, row) => sum + (row.pnl ?? 0), 0);
  const movements =
    mode === 'real'
      ? realRows.flatMap((row) => {
          const date = positionEventDate(row) ?? '';
          return positionRealizations(row).map(({ pnl, cost }) => ({ date, pnl, cost }));
        })
      : resultRows.map((row) => ({
          date: positionEventDate(row) ?? '',
          pnl: row.pnl ?? 0,
          cost: positionCost(row),
        }));
  const resultByDate = new Map<string, { pnl: number; cost: number }>();
  for (const { date, pnl, cost } of movements) {
    const daily = resultByDate.get(date) ?? { pnl: 0, cost: 0 };
    daily.pnl += pnl;
    daily.cost += cost;
    resultByDate.set(date, daily);
  }
  const points = [...resultByDate.entries()].sort(([a], [b]) =>
    (a || '9999').localeCompare(b || '9999'),
  );
  const result = summarize(
    resultRows,
    points.map(([, totals]) => totals),
  );
  let balance = 0;
  const curve = [
    { label: 'Início', balance },
    ...points.map(([date, { pnl }]) => ({
      label: date ? date.split('-').reverse().join('/') : 'Data do jogo indisponível',
      balance: (balance += pnl),
    })),
  ];

  const waitingLiquidity =
    mode === 'real' && realActive
      ? (state.real?.liquidityQueue ?? []).filter(({ expiresAt }) => expiresAt > Date.now())
      : [];
  const waitingIds = new Set(waitingLiquidity.map(({ trade }) => trade.id));
  const logEvents: ActivityLog[] =
    showLog && page === 'pm-bot-activate' && !massTest
      ? [
          ...(state.log ?? []).filter((event) => {
            const realMonitor =
              event.title === 'Monitoramento real' || event.title === 'Feed real indisponível';
            return mode === 'real' ? realMonitor : !realMonitor;
          }),
          ...(mode === 'real'
            ? uniqueDeclines(state.real)
                .filter(({ row }) => !waitingIds.has(row.id))
                .map(({ row, blocked }): ActivityLog => ({
                  at: row.decisionAt ?? row.at,
                  title: blocked ? 'Sinal bloqueado' : 'Entrada descartada',
                  detail: row.trader,
                  wallet: row.wallet,
                  lines: [
                    row.market + ' · ' + row.side + ' · Odd ' + odds.format(row.odd),
                    row.reason || 'Motivo não informado.',
                  ],
                }))
            : []),
          ...waitingLiquidity.map(({ trade, queuedAt, expiresAt }): ActivityLog => ({
            at: queuedAt,
            wallet: trade.wallet,
            title: 'Entrada aguardando liquidez',
            detail:
              followed.find(
                (tipster) => tipster.proxyWallet.toLowerCase() === trade.wallet.toLowerCase(),
              )?.userName || shortTipster(trade.wallet),
            lines: [
              trade.market + ' · ' + trade.outcome,
              'Prazo até ' + logTime.format(expiresAt) + ' (Brasília)',
            ],
          })),
          ...history.flatMap((row): ActivityLog[] => {
            if (mode === 'real' && row.reason) return [];
            const selection = row.side + ' · Odd ' + odds.format(row.odd);
            const events: LogEvent[] = [
              row.reason
                ? {
                    at: row.decisionAt ?? row.at,
                    title: 'Entrada descartada',
                    detail: row.trader,
                    lines: [row.market + ' · ' + selection, row.reason],
                  }
                : {
                    at: positionEntryTime(row),
                    title: mode === 'real' ? 'Entrada confirmada' : 'Entrada simulada',
                    detail: row.trader,
                    lines: [
                      row.market,
                      selection + ' · Custo ' + currency.format(positionCost(row)),
                    ],
                  },
            ];
            const targetSale = mode === 'real' ? realComparison.get(row.id)?.targetSale : undefined;
            if (targetSale && row.pnl === undefined) {
              events.push({
                at: targetSale.at,
                title: 'Saída automática a 99,9¢',
                detail: row.trader,
                lines: [
                  row.market + ' · ' + row.side,
                  'Valor recebido ' +
                    currency.format(targetSale.received) +
                    ' · Restante ' +
                    (realComparison.get(row.id)!.shares - (row.exit?.filled ?? 0)).toLocaleString(
                      'pt-BR',
                      { maximumFractionDigits: 6 },
                    ) +
                    ' cotas',
                ],
              });
            }
            if (row.settledAt !== undefined && row.pnl !== undefined) {
              events.push({
                at: row.settledAt,
                title:
                  mode === 'real' &&
                  realComparison.get(row.id)?.closeReason === 'auto-sell-999' &&
                  !realComparison.get(row.id)?.redemptionTx &&
                  !realComparison.get(row.id)?.resolvedLoss
                    ? 'Saída automática a 99,9¢'
                    : 'Posição encerrada',
                detail: row.trader,
                lines: [
                  row.market + ' · ' + row.side,
                  (mode === 'real' ? 'Resultado ' : 'Resultado estimado ') +
                    currency.format(row.pnl),
                ],
              });
            }
            const orderId =
              mode === 'real' && 'orderId' in row && typeof row.orderId === 'string'
                ? row.orderId
                : null;
            return events.map((event) => ({
              ...event,
              wallet: row.wallet,
              ...(orderId ? { orderId } : {}),
            }));
          }),
        ].sort((a, b) => a.at - b.at)
      : [];

  const logCategory = (event: LogEvent) => {
    if (event.title === 'Entrada aguardando liquidez') return 'queue';
    if (event.title === 'Sinal bloqueado') return 'blocked';
    if (event.title === 'Entrada descartada') return 'discard';
    if (event.title.startsWith('Entrada') || event.title.startsWith('Reforço')) return 'entry';
    if (event.title.startsWith('Posição') || event.title.startsWith('Saída')) return 'exit';
    return 'system';
  };
  const logTerm = logSearch.trim().toLocaleLowerCase('pt-BR');
  const visibleLogs = logEvents.filter(
    (event) =>
      (logFilter === 'all' || logCategory(event) === logFilter) &&
      (!logDate || day.format(event.at) === logDate) &&
      (!logTerm ||
        [event.title, event.detail, event.wallet, event.orderId, ...(event.lines ?? [])]
          .join(' ')
          .toLocaleLowerCase('pt-BR')
          .includes(logTerm)),
  );
  const newestLogAt = visibleLogs.at(-1)?.at;
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [showLog, logFilter, logTerm, logDate, visibleLogs.length, newestLogAt]);

  function showPositions(rows: Entry[], empty: string, activity = false) {
    if (!rows.length) return <p className="paper-empty">{empty}</p>;
    return (
      <div className="table-scroll">
        <ResponsiveTable
          className="product-table paper-position-history"
          aria-labelledby={activity ? 'paper-activity-title' : 'paper-closed-positions'}
        >
          <thead>
            <tr>
              <th scope="col">Entrada</th>
              <th scope="col" title="Horário de Brasília">
                Data e hora do evento
              </th>
              <th scope="col">Esporte</th>
              <th scope="col">Jogo</th>
              <th scope="col">Tipster</th>
              <th scope="col">{mode === 'real' ? 'Odd executada' : 'Odd de entrada'}</th>
              {mode === 'real' && <th scope="col">Odd do tipster</th>}
              {mode === 'real' && <th scope="col">Tempo até execução</th>}
              {activity && (
                <th scope="col" title="Melhor oferta de compra disponível">
                  <span title="Cotações extremas são exibidas em probabilidade implícita.">
                    Odd atual
                  </span>
                </th>
              )}
              <th scope="col">Valor apostado</th>
              <th scope="col">{activity ? 'Situação' : 'Valor recebido'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <time dateTime={new Date(positionEntryTime(row)).toISOString()}>
                    {day.format(positionEntryTime(row)).split('-').reverse().join('/')}{' '}
                    {time.format(positionEntryTime(row))}
                  </time>
                </td>
                <td>
                  {row.timing ? (
                    <>
                      <time dateTime={row.timing.startsAt}>
                        {formatPolymarketEventTime(row.timing.startsAt)}
                      </time>
                      {activity && (
                        <small className="paper-game-time">
                          {row.timing.phase === 'live'
                            ? 'Entrada ao vivo'
                            : row.timing.phase === 'pregame'
                              ? 'Entrada pré-jogo'
                              : 'Momento não confirmado'}
                        </small>
                      )}
                    </>
                  ) : (
                    formatPolymarketEventTime(undefined, row.eventDate)
                  )}
                </td>
                <td>
                  {row.sport ??
                    recommendationSportOf({ eventSlug: '', title: row.market })?.label ??
                    'Não identificado'}
                </td>
                <td>
                  {mode === 'real' && 'orderId' in row && typeof row.orderId === 'string' ? (
                    <a href={botPositionHref(row.orderId)}>{row.market}</a>
                  ) : (
                    row.market
                  )}
                  <span className="paper-selection"> · {row.side}</span>
                </td>
                <td>
                  <a href={`#/polymarket/tipster/${row.wallet}`} title={row.trader}>
                    {shortTipster(row.trader)}
                  </a>
                </td>
                <td>{odds.format(row.odd)}</td>
                {mode === 'real' && (
                  <>
                    <td>
                      {realComparison.get(row.id)?.signalOdd === undefined
                        ? '—'
                        : odds.format(realComparison.get(row.id)!.signalOdd!)}
                    </td>
                    <td>
                      {formatExecutionDelay(executionDelay(realComparison.get(row.id) ?? {}))}
                    </td>
                  </>
                )}
                {activity && (
                  <td>
                    {!row.reason && row.pnl === undefined && currentOdds.has(row.token) ? (
                      currentOdds.get(row.token)! >= 100 ? (
                        <span title={odds.format(currentOdds.get(row.token)!) + ' em odd decimal'}>
                          {(100 / currentOdds.get(row.token)!).toLocaleString('pt-BR', {
                            maximumFractionDigits: 3,
                          })}
                          %
                        </span>
                      ) : (
                        odds.format(currentOdds.get(row.token)!)
                      )
                    ) : (
                      '—'
                    )}
                  </td>
                )}
                <td
                  title={
                    row.reason
                      ? undefined
                      : row.entryFees === undefined
                        ? 'Taxa não informada para esta entrada'
                        : 'Taxa de entrada: ' + currency.format(row.entryFees)
                  }
                >
                  {row.reason ? '—' : currency.format(positionCost(row))}
                </td>
                {activity ? (
                  <td>
                    {row.reason ??
                      (row.pnl !== undefined
                        ? realComparison.get(row.id)?.resolvedLoss && mode === 'real'
                          ? 'Perdida'
                          : 'Encerrada'
                        : row.exit
                          ? (positionBalance(row).residual
                              ? 'Saldo residual · '
                              : 'Saída parcial · ') +
                            positionBalance(row).remaining.toLocaleString('pt-BR', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 6,
                            }) +
                            ' cotas em aberto'
                          : row.exitPending
                            ? 'Saída aguardando liquidez'
                            : 'Em aberto')}
                    {mode === 'real' &&
                      row.pnl === undefined &&
                      row.exit &&
                      realComparison.has(row.id) && (
                        <small>
                          Realizado{' '}
                          {currency.format(positionRealized(realComparison.get(row.id)!) ?? 0)}
                        </small>
                      )}
                    {row.pnl !== undefined && (
                      <small
                        className={
                          row.pnl > 0 ? 'paper-profit' : row.pnl < 0 ? 'paper-loss' : undefined
                        }
                      >
                        {row.pnl > 0 ? '+' : ''}
                        {currency.format(row.pnl)}
                      </small>
                    )}
                  </td>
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
                      {currency.format(row.stake + (row.entryFees ?? 0) + (row.pnl ?? 0))}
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
        </ResponsiveTable>
      </div>
    );
  }

  if (syncStatus === 'loading' && (page === 'pm-bot-activate' || page === 'pm-bot-results'))
    return (
      <div role="status" className="paper-bot">
        Sincronizando o estado do bot com a VPS…
      </div>
    );
  const status = (
    <span className="paper-status">
      {remoteExecutor &&
        (remoteExecutor.lastSeenAt && Date.now() - Date.parse(remoteExecutor.lastSeenAt) < 120_000
          ? 'Executor na VPS online · '
          : 'Executor na VPS sem conexão · ')}
      {syncStatus === 'offline' && 'Sincronização indisponível · '}
      {syncStatus === 'offline' && (realActive || mode === 'real')
        ? 'Estado real não confirmado · dados locais'
        : realActive
          ? state.real?.issue ||
            (!realReady ? 'Aguardando autenticação da carteira na VPS' : 'Modo real solicitado')
          : (page === 'pm-bot-activate' || page === 'pm-bot-results') && mode === 'real'
            ? 'Modo real pausado'
            : active
              ? 'Modo teste ativo'
              : 'Modo teste pausado'}
    </span>
  );

  return (
    <div className="paper-bot">
      {page !== 'pm-bot-activate' && status}
      {page === 'pm-bot-account' ? (
        <BotAccount
          owner={owner}
          account={botAccount}
          setAccount={setBotAccount}
          executor={remoteExecutor}
        />
      ) : page === 'pm-telegram' && focusedReceipt ? (
        <section className="panel paper-panel">
          <a href="#central/avisos">← Avisos</a>
          <DeliveryReceipts mode={view ?? 'real'} />
        </section>
      ) : page === 'pm-telegram' ? (
        <section className="panel paper-panel paper-telegram">
          <h2>Avisos do bot no Telegram</h2>
          <p>
            Configure os avisos do bot Polymarket. Ele usa um canal separado do Telegram de
            bilhetes.
          </p>
          <form
            className="paper-config"
            key={state.settings.telegramChatId}
            onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem('chatId') as HTMLInputElement;
              const chatId = Number(field.value);
              if (!Number.isSafeInteger(chatId) || chatId === 0) return;
              setState((old) => ({
                ...old,
                settings: { ...old.settings, telegramChatId: chatId, telegramTestAt: 0 },
              }));
            }}
          >
            <label>
              ID da conversa ou grupo
              <input
                name="chatId"
                pattern="-?[1-9][0-9]{0,14}"
                defaultValue={state.settings.telegramChatId || ''}
                required
              />
            </label>
            <Button type="submit">Salvar destino</Button>
          </form>
          <p>
            {state.settings.telegramChatId
              ? syncStatus === 'ready'
                ? 'Destino selecionado. Envie uma mensagem de teste para conferir a entrega.'
                : 'Destino selecionado. Aguardando sincronização.'
              : 'Abra o bot de avisos no Telegram e toque em Iniciar, ou adicione-o ao grupo.'}
          </p>
          {!!state.settings.telegramChatId && (
            <Button
              type="button"
              variant="secondary"
              disabled={syncStatus !== 'ready'}
              onClick={() => {
                setState((old) => ({
                  ...old,
                  settings: { ...old.settings, telegramTestAt: Date.now() },
                }));
              }}
            >
              Enviar mensagem de teste
            </Button>
          )}
          {massTest ? (
            <div className="tr-shared">
              <b>Relatórios do teste</b>
              <p>
                Entradas agrupadas a cada 5 minutos, relatório a cada hora e balanço diário à
                meia-noite de Brasília. Os envios usam a identificação SIMULAÇÃO.
              </p>
              <small>
                Selecione o modo dos recibos para consultar entregas reais ou simuladas.
              </small>
            </div>
          ) : (
            <div className="paper-telegram-options">
              {(
                [
                  ['telegramEntry', 'Apostas abertas'],
                  ['telegramClose', 'Apostas encerradas'],
                  ['telegramHourly', 'Relatório a cada hora'],
                  ['telegramMidnight', 'Resumo diário por tipster à meia-noite de São Paulo'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={state.settings[key] !== 0}
                    onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setState((old) => ({
                        ...old,
                        settings: { ...old.settings, [key]: enabled ? 1 : 0 },
                      }));
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          )}
          <small>O token do bot Polymarket fica no servidor.</small>
          {!massTest && <PolymarketTelegramPage />}
          <DeliveryReceipts mode={view ?? (massTest ? 'test' : 'real')} />
        </section>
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
              const maxPositionStake = event.currentTarget.elements.namedItem(
                'maxPositionStake',
              ) as HTMLInputElement;
              maxPositionStake.setCustomValidity('');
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
                reinforcementMin: Number(values.get('reinforcementMin')),
                maxPositionStake: Number(values.get('maxPositionStake')),
                minExitPrice: Number(values.get('minExitPrice')),
                autoSell999: values.has('autoSell999') ? 1 : 0,
              };
              if (settings.minOdd > settings.maxOdd) {
                const input = event.currentTarget.elements.namedItem('maxOdd') as HTMLInputElement;
                input.setCustomValidity('A odd máxima deve ser maior ou igual à mínima.');
                input.reportValidity();
                return;
              }
              if (settings.reinforcementMin > 0 && settings.maxPositionStake <= settings.stake) {
                const input = event.currentTarget.elements.namedItem(
                  'maxPositionStake',
                ) as HTMLInputElement;
                input.setCustomValidity(
                  'O teto precisa ser maior que a stake inicial para permitir reforços.',
                );
                input.reportValidity();
                return;
              }
              setState((old) => ({ ...old, settings: { ...old.settings, ...settings } }));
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
            <label>
              <span>Aporte adicional para reforço (US$)</span>
              <input
                name="reinforcementMin"
                type="number"
                min="0"
                step="0.01"
                required
                defaultValue={state.settings.reinforcementMin}
              />
              <small>Compras adicionais do mesmo tipster e seleção. 0 = desativado.</small>
            </label>
            <label>
              <span>Stake máxima por posição (US$)</span>
              <input
                name="maxPositionStake"
                type="number"
                min="0.01"
                step="0.01"
                required
                defaultValue={state.settings.maxPositionStake}
              />
              <small>Teto da stake acumulada após reforços.</small>
            </label>
            <label>
              <span>Preço mínimo de venda por cota (pUSD)</span>
              <input
                name="minExitPrice"
                type="number"
                min="0"
                max="1"
                step="0.001"
                required
                defaultValue={state.settings.minExitPrice}
              />
              <small>Usado quando o tipster zera a posição. 0 aceita o preço disponível.</small>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  name="autoSell999"
                  defaultChecked={state.settings.autoSell999 === 1}
                />{' '}
                Vender automaticamente a 99,9¢
              </span>
              <small>
                No modo real, vende as cotas quando há compradores para a posição inteira a US$
                0,999 ou mais por cota, antes das taxas.
              </small>
            </label>
            <div className="paper-config-actions">
              <Button type="submit">Salvar regras</Button>
              {rulesSaved && <span role="status">Regras salvas.</span>}
            </div>
          </form>
          <div className="section-heading">
            <h3>Tipsters monitorados ({followed.length})</h3>
            <a href="#pm-bot-copy">Editar cópia real dos favoritos →</a>
          </div>
          <ul className="paper-wallets">
            {followed.map((item) => (
              <li key={item.id}>
                <a
                  href={`#/polymarket/tipster/${item.proxyWallet}`}
                  title={item.userName || item.proxyWallet}
                >
                  {shortTipster(item.userName || item.proxyWallet)}
                </a>
              </li>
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
                onClick={() => {
                  setShowLog(false);
                  if (new URLSearchParams(hash.split('?')[1]).has('section'))
                    location.hash = 'pm-bot-activate';
                }}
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
            <div className="paper-toggle paper-activation-controls">
              {status}
              <label className="paper-select">
                Modo
                <select
                  value={mode}
                  disabled={active || realActive}
                  onChange={(event) =>
                    view && changeView
                      ? changeView(event.target.value === 'test')
                      : setMode(event.target.value === 'real' ? 'real' : 'test')
                  }
                >
                  <option value="test">Teste</option>
                  <option value="real">Dinheiro real</option>
                </select>
              </label>
              <Button
                disabled={
                  mode === 'real'
                    ? syncStatus !== 'ready' || active || (!realActive && !realCanBuy)
                    : realActive || (state.settings.paperUniverse > 0 && syncStatus !== 'ready')
                }
                variant={active ? 'secondary' : 'default'}
                onClick={() =>
                  setState((old) => {
                    const at = Date.now();
                    if (mode === 'real') {
                      return {
                        ...old,
                        real: { entries: [], ...old.real, requestedAt: realActive ? null : at },
                      };
                    }
                    const stopping = old.startedAt !== null;
                    const event = {
                      at,
                      title: stopping ? 'Simulação pausada' : 'Modo teste iniciado',
                      detail: stopping
                        ? 'Histórico e posições mantidos.'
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
                {(mode === 'real' ? realActive : active) ? 'Desativar bot' : 'Ativar bot'}
              </Button>
            </div>
          </div>
          {!showLog && massTest && (
            <TrialBoard owner={owner} settings={state.settings} active={active} />
          )}
          {!showLog && !massTest && (
            <section className="panel paper-panel">
              <div className="paper-heading">
                <div>
                  <h2>
                    {mode === 'real'
                      ? syncStatus !== 'ready'
                        ? 'Modo dinheiro real · Última leitura'
                        : realActive
                          ? 'Modo dinheiro real · Solicitado'
                          : 'Modo dinheiro real · Pausado'
                      : active
                        ? 'Modo teste · Em execução'
                        : 'Modo teste · Pausado'}
                  </h2>
                  <p>
                    {mode === 'real'
                      ? (syncStatus === 'offline'
                          ? 'Estado real não confirmado.'
                          : realActive && state.real?.issue) ||
                        (realReady
                          ? 'Carteira autenticada na VPS.'
                          : 'Aguardando autenticação da carteira na VPS.')
                      : active
                        ? 'Simulação com as ofertas disponíveis no livro de ordens.'
                        : 'Ative o bot para simular novas entradas.'}
                  </p>
                </div>
              </div>
              {mode === 'test' && feed.isError && (
                <p role="alert">Feed indisponível. A próxima atualização tentará novamente.</p>
              )}
              <div className="paper-metrics">
                {mode === 'real' && (
                  <TradingBalances
                    real={state.real}
                    ready={realReady}
                    offline={syncStatus === 'offline'}
                  />
                )}
                <Metric
                  label="Tipsters ativos"
                  value={String(
                    (mode === 'test' && state.settings.paperUniverse) || followed.length,
                  )}
                />
                <Metric label="Stake por entrada" value={currency.format(state.settings.stake)} />
                <Metric
                  label="Entradas hoje"
                  value={String(todayEntries.length)}
                  detail="Pela data de compra"
                />
                <Metric
                  label="Apostas em aberto"
                  value={String(activeEntries.length)}
                  detail={
                    residual.length
                      ? activeEntries.length +
                        ' ativas · ' +
                        residual.length +
                        ' com saldo residual'
                      : ''
                  }
                />
                {mode === 'real' && (
                  <Metric label="Aguardando liquidez" value={String(waitingLiquidity.length)} />
                )}
                <Metric label="Resultado de hoje" value={currency.format(realizedToday)} />
              </div>
            </section>
          )}
          {bookError && (
            <p role="status">
              Livro de ofertas indisponível. Novas entradas serão reavaliadas na próxima consulta.
            </p>
          )}
          {mode === 'real' && <DeclinedSignals real={state.real} syncStatus={syncStatus} />}
          {showLog && massTest ? (
            <TrialBoard
              key="log"
              owner={owner}
              settings={state.settings}
              active={active}
              section="Decisões"
            />
          ) : showLog ? (
            <section aria-labelledby="paper-log-title">
              <h2 id="paper-log-title">
                Log de decisões · {mode === 'real' ? 'Dinheiro real' : 'Modo teste'}
              </h2>
              <div className="paper-log-controls">
                <label className="paper-select">
                  Tipo de evento
                  <select
                    value={logFilter}
                    onChange={(event) => setLogFilter(event.currentTarget.value)}
                  >
                    <option value="all">Todos</option>
                    <option value="entry">Entradas</option>
                    <option value="discard">Descartes</option>
                    <option value="exit">Saídas</option>
                    {mode === 'real' && (
                      <>
                        <option value="blocked">Bloqueios</option>
                        <option value="queue">Fila de liquidez</option>
                      </>
                    )}
                    <option value="system">Sistema</option>
                  </select>
                </label>
                <label className="paper-search">
                  Buscar no log
                  <input
                    type="search"
                    value={logSearch}
                    onChange={(event) => setLogSearch(event.currentTarget.value)}
                    placeholder="Tipster, jogo, motivo ou ordem"
                  />
                </label>
                <label className="paper-select">
                  Data da decisão · Brasília
                  <input
                    type="date"
                    value={logDate}
                    onChange={(event) => setLogDate(event.currentTarget.value)}
                  />
                </label>
                {(logFilter !== 'all' || logSearch || logDate) && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setLogFilter('all');
                      setLogSearch('');
                      setLogDate('');
                    }}
                  >
                    Limpar filtros
                  </Button>
                )}
                <span>
                  {visibleLogs.length} de {logEvents.length} eventos
                </span>
              </div>
              {mode === 'real' && state.real?.issue && (
                <p role="status" className="paper-log-state">
                  {state.real.issue}
                </p>
              )}
              {visibleLogs.length ? (
                <ol
                  className="paper-log bot-review-log"
                  ref={logRef}
                  aria-label="Linha do tempo de decisões"
                >
                  {visibleLogs.map((event, index) => (
                    <li key={event.at + ':' + index} data-event={logCategory(event)}>
                      <time
                        dateTime={new Date(event.at).toISOString()}
                        title={day.format(event.at)}
                      >
                        <span>{balanceTime.format(event.at).split(',')[0]}</span>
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
                        {event.orderId && (
                          <a href={botPositionHref(event.orderId)}>Ver entrada →</a>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="paper-empty">
                  {logEvents.length
                    ? 'Nenhum evento corresponde ao filtro.'
                    : 'Nenhum evento registrado.'}
                </p>
              )}
            </section>
          ) : massTest ? null : (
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
                    onChange={(event) => {
                      setActivitySearch(event.target.value);
                      setActivityPage(0);
                    }}
                  />
                </label>
              </div>
              <div className="paper-toggle">
                <label className="paper-select">
                  Situação
                  <select
                    value={selectedActivity.key}
                    onChange={(event) => {
                      setActivityFilter(event.target.value as typeof activityFilter);
                      setActivityPage(0);
                    }}
                  >
                    {activityOptions.map(({ key, label, rows }) => (
                      <option key={key} value={key}>
                        {label} ({rows.filter((row) => matchingActivity.has(row)).length})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="paper-select">
                  Por página
                  <select
                    value={pageSize}
                    onChange={(event) => {
                      setPageSize(Number(event.target.value) as typeof pageSize);
                      setActivityPage(0);
                    }}
                  >
                    <option value={30}>30</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
                {tipsterFilter(activityTipster, (wallet) => {
                  setActivityTipster(wallet);
                  setActivityPage(0);
                })}
              </div>
              {showPositions(
                activityRows,
                searchTerm
                  ? 'Nenhuma atividade encontrada para a busca.'
                  : 'Nenhuma atividade nessa situação.',
                true,
              )}
              {pageCount > 1 && (
                <nav className="paper-toggle paper-pagination" aria-label="Paginação da atividade">
                  <button
                    className="global-chip"
                    disabled={currentPage === 0}
                    onClick={() => setActivityPage(currentPage - 1)}
                  >
                    Anterior
                  </button>
                  <span>
                    Página {currentPage + 1} de {pageCount}
                  </span>
                  <button
                    className="global-chip"
                    disabled={currentPage + 1 === pageCount}
                    onClick={() => setActivityPage(currentPage + 1)}
                  >
                    Próxima
                  </button>
                </nav>
              )}
            </section>
          )}
        </>
      ) : massTest ? (
        <>
          <label className="paper-select">
            Modo
            <select
              value={mode}
              onChange={() => (view && changeView ? changeView(false) : setMode('real'))}
            >
              <option value="test">Teste</option>
              <option value="real">Dinheiro real</option>
            </select>
          </label>
          <TrialBoard owner={owner} settings={state.settings} active={active} />
        </>
      ) : (
        <section className="panel paper-panel">
          <div className="paper-heading paper-results-heading">
            <div>
              <h2>{mode === 'real' ? 'Desempenho real' : 'Desempenho simulado'}</h2>
              <p>
                {mode === 'real'
                  ? 'Resultados do bot pela data do jogo. Profit/Loss da carteira integra todas as posições.'
                  : 'Resultados pela data do jogo · Taxas estimadas quando informadas pelo mercado'}
              </p>
            </div>
            <div className="paper-toggle">
              <label className="paper-select">
                Modo
                <select
                  value={mode}
                  onChange={(event) =>
                    view && changeView
                      ? changeView(event.target.value === 'test')
                      : setMode(event.target.value === 'real' ? 'real' : 'test')
                  }
                >
                  <option value="test">Teste</option>
                  <option value="real">Dinheiro real</option>
                </select>
              </label>
              {tipsterFilter(resultsTipster, setResultsTipster)}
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
          </div>
          <h3>Resultados do bot no período</h3>
          <p className="bot-review-scope">
            {tipsters.find(([id]) => id === resultsTipster)?.[1] ?? 'Todos os tipsters'} ·{' '}
            {resultOptions.find(({ id }) => id === resultPeriod)?.label} ·{' '}
            {currentPositions.length + resultRows.length} entradas pela data do jogo
            {resultPeriod !== 'all' && ' · Jogos sem data ficam fora deste período.'}
          </p>
          <div className="paper-metrics paper-results">
            <Metric
              primary
              label={mode === 'real' ? 'Resultado realizado' : 'Resultado líquido'}
              detail={
                mode === 'real' ? 'Inclui vendas parciais e resgates, com taxas conhecidas.' : ''
              }
              value={currency.format(result.pnl)}
              tone={
                result.pnl >= 0.005
                  ? 'paper-profit'
                  : result.pnl <= -0.005
                    ? 'paper-loss'
                    : undefined
              }
            />
            {mode === 'real' && (
              <Metric
                label="Taxas pagas"
                value={fees.total === null ? '—' : currency.format(fees.total)}
                detail={
                  (fees.total === null
                    ? 'Aguardando conciliação'
                    : 'Compras ' +
                      currency.format(fees.buys) +
                      ' · Vendas ' +
                      currency.format(fees.sales)) +
                  (fees.pending ? ' · ' + fees.pending + ' a conferir' : '')
                }
              />
            )}
            <Metric
              label={mode === 'real' ? 'Custo das cotas liquidadas' : 'Total apostado'}
              value={currency.format(result.staked)}
            />
            <Metric
              label="Retorno total"
              value={currency.format(result.staked + result.pnl)}
              detail={
                mode === 'real'
                  ? 'Vendas e resgates das posições com jogo no período.'
                  : 'Inclui o valor recuperado das stakes.'
              }
            />
            <Metric label="ROI" value={result.roi} />
            <Metric
              label="Acerto"
              value={result.hit}
              detail={result.won + ' de ' + resultRows.length + ' encerradas com lucro'}
            />
            <Metric label="Odd média" value={result.mean} />
            <Metric label="Maior queda acumulada" value={currency.format(result.drawdown)} />
            <Metric
              label="Valor apostado em aberto"
              value={currency.format(openStake)}
              detail={
                currentPositions.length -
                residualCount +
                (currentPositions.length - residualCount === 1
                  ? ' aberta agora · '
                  : ' abertas agora · ') +
                residualCount +
                ' com saldo residual. Custo restante com taxas conhecidas.'
              }
            />
          </div>
          <h3>Saldo acumulado</h3>
          {points.length > 0 && (
            <div
              className="paper-chart"
              role="group"
              aria-label="Gráfico do resultado acumulado em dólares"
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ right: 18, top: 10 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="label" tick={false} />
                  <YAxis
                    width={90}
                    tick={{ fill: 'var(--text-secondary)' }}
                    tickFormatter={(value: number) => currency.format(value)}
                  />
                  <ReferenceLine y={0} stroke="var(--text-secondary)" strokeDasharray="4 4" />
                  <Tooltip formatter={(value) => currency.format(Number(value))} />
                  <Line
                    type="linear"
                    dataKey="balance"
                    name="Saldo acumulado"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    dot={points.length <= 20}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          <h3 id="paper-closed-positions">Posições encerradas ({resultRows.length})</h3>
          {showPositions(
            [...resultRows].reverse(),
            mode === 'real'
              ? 'Nenhuma posição real encerrada neste período.'
              : 'Nenhuma posição simulada encerrada neste período.',
          )}
          {mode === 'real' ? (
            <section className="bot-review-wallet" aria-label="Resumo da carteira completa">
              <div className="paper-heading">
                <h3>Carteira completa</h3>
                <a href="#central/banca">Abrir banca →</a>
              </div>
              <p>Todos os tipsters e posições. Os filtros do bot não alteram estes valores.</p>
              {syncStatus !== 'loading' && <PolymarketProfit sync={state.bankroll?.sync} />}
              <div className="paper-metrics paper-results" aria-label="Carteira completa">
                <TradingBalances
                  real={state.real}
                  ready={realReady}
                  offline={syncStatus === 'offline'}
                />
                <Metric
                  label="Resultado patrimonial"
                  value={net === null ? '—' : currency.format(net)}
                  tone={
                    net == null || Math.abs(net) < 0.005
                      ? undefined
                      : net > 0
                        ? 'paper-profit'
                        : 'paper-loss'
                  }
                  detail={
                    net === null
                      ? 'Aguardando saldo e movimentações da banca'
                      : 'Portfólio atual menos aportes líquidos desde o início no StakeFrame.'
                  }
                />
                <Metric
                  label="Antes das taxas do bot"
                  value={beforeFees === null ? '—' : currency.format(beforeFees)}
                  detail={
                    beforeFees === null
                      ? 'Aguardando conciliação da carteira'
                      : 'Resultado patrimonial mais as taxas do bot desde o início.'
                  }
                />
                <Metric
                  label="Variação em aberto"
                  value={openReturn == null ? '—' : currency.format(openReturn)}
                  detail="Valor atual das posições da carteira menos o custo em aberto do bot."
                />
              </div>
            </section>
          ) : botAccount?.verified && walletAddress([botAccount.address]) ? (
            <section className="bot-review-wallet" aria-label="Saldo real de referência">
              <h3>Carteira real · Fora da simulação</h3>
              <WalletBalance address={botAccount.address} owner={owner} asset="USDC" />
            </section>
          ) : null}
        </section>
      )}
    </div>
  );
}
