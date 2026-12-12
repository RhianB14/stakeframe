import { useState, useEffect, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  accountWebSettingsResponseSchema,
  type BotRuleChange,
  type CentralPreferences,
  type Workspace,
} from '@stakeframe/shared';
import { request } from './api.js';
import { BotUptime } from './app-shell.js';
import { dateOf, pmEntries, tickets, type Entry } from './central-model.js';
import { useCentralData } from './central-data.js';
import { Detail, List, Sheet, Summary, type Context, type Save } from './central-ui.js';
import { updatePolymarketBetAnnotation } from './polymarket-real-summary.js';
import { Internal, Origins, Reports, Risk } from './central-reports.js';
import { Layout, Register } from './central-bets.js';
import { Audit, Watch } from './central-monitor.js';
import { Home } from './central-home.js';
import './central.css';
import { Bank, BotDesk } from './central-operations.js';
export const sections = {
  banca: 'Banca',
  bot: 'Bot Polymarket',
  painel: 'Painel',
  apostas: 'Apostas',
  acompanhar: 'Acompanhar',
  ranking: 'Ranking interno',
  exposicao: 'Exposição',
  origens: 'Origens',
  conciliacao: 'Conciliação',
  relatorio: 'Relatórios',
  avisos: 'Avisos',
  personalizar: 'Personalizar',
};
type Tab = keyof typeof sections;
const nav = [
  ['central/painel', 'Painel'],
  ['central/apostas', 'Apostas'],
  ['central/acompanhar', 'Acompanhar'],
  ['calendar', 'Calendário'],
  ['central/banca', 'Banca'],
  ['central/relatorio', 'Análises'],
  ['pm-recommendations', 'Tipsters'],
  ['central/bot', 'Bot'],
  ['settings', 'Configurações'],
];
const more = [
  ['finance', 'Lançamentos da banca'],
  ['pm-bot-activate', 'Ativação e decisões'],
  ['bets', 'Gestão de bilhetes'],
  ['telegram-bilhetes', 'Telegram · Bilhetes'],
  ['analytics', 'Análises detalhadas'],
  ['pm-global', 'Ranking global'],
  ['pm-favorites', 'Favoritos'],
  ['pm-simulation', 'Simulação'],
  ['pm-bot-results', 'Resultados'],
  ['pm-bot-account', 'Conta Polymarket'],
  ['pm-bot-settings', 'Regras do bot'],
  ['pm-telegram', 'Telegram do bot'],
  ['profile', 'Minha conta'],
  ['overview?classic', 'Visão geral clássica'],
  ['bets/new', 'Nova aposta'],
];
export function useCentralPreferences(owner: string) {
  const client = useQueryClient();
  return useMutation({
    scope: { id: 'central-' + owner },
    mutationFn: async (patch: CentralPreferences) => {
      const result = await request('/api/v1/account/central', accountWebSettingsResponseSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!result.central) throw Error('Preferências indisponíveis');
      return result;
    },
    onSuccess: (result, patch) => {
      client.setQueryData(['product', 'account-web-settings', owner], result);
      if (patch.enabled != null) location.hash = patch.enabled ? 'central/painel' : 'overview';
    },
  });
}
export function CentralNav({
  owner,
  name,
  prefs,
  save,
  logout,
  route,
}: {
  owner: string;
  name: string;
  prefs: CentralPreferences;
  save: Save;
  logout: () => void;
  route: string;
}) {
  const [search, set] = useState(''),
    [menu, show] = useState(false);
  const local = route.split('?')[0]!;
  const group = ['pm-recommendations', 'pm-global', 'pm-simulation', 'pm-favorites'].includes(local)
    ? ['pm-recommendations', 'pm-global', 'pm-favorites', 'pm-simulation', 'central/ranking']
    : ['pm-bot-activate', 'pm-bot-results', 'pm-telegram'].includes(local)
      ? ['central/bot', 'pm-bot-activate', 'pm-bot-results', 'pm-telegram', 'pm-bot-settings']
      : ['settings', 'pm-bot-settings', 'pm-bot-account', 'profile', 'telegram-bilhetes'].includes(
            local,
          )
        ? [
            'settings',
            'pm-bot-account',
            'pm-bot-settings',
            'telegram-bilhetes',
            'pm-telegram',
            'profile',
            'central/personalizar',
          ]
        : [];
  const choices = [
    ...nav,
    ...more,
    ...Object.entries(sections).map(([key, text]) => ['central/' + key, text]),
  ];
  const options = choices.filter(
    (a, i) =>
      a[1]!.toLowerCase().includes(search.toLowerCase()) &&
      choices.findIndex((x) => x[0] === a[0]) === i,
  );
  return (
    <header className="sf-head sf-ui">
      <div>
        <div className="sf-line">
          <a className="sf-brand" href="#central/painel">
            <i>▥</i> StakeFrame
          </a>
          <div className="sf-find">
            <input
              type="search"
              placeholder="Buscar páginas, apostas e tipsters"
              aria-label="Busca global"
              value={search}
              onChange={(e) => set(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') set('');
                if (e.key === 'Enter') {
                  location.hash =
                    options[0]?.[0] ?? 'central/apostas?q=' + encodeURIComponent(search);
                  set('');
                }
              }}
            />
            {search && (
              <div>
                {options.slice(0, 6).map((a) => (
                  <a href={'#' + a[0]} key={a[0]} onClick={() => set('')}>
                    {a[1]}
                  </a>
                ))}
                <a
                  href={'#central/apostas?q=' + encodeURIComponent(search)}
                  onClick={() => set('')}
                >
                  Buscar no histórico →
                </a>
              </div>
            )}
          </div>
          <BotUptime ownerId={owner} />
          <div className="sf-tools">
            <button onClick={() => save({ hidden: !prefs.hidden })}>
              {prefs.hidden ? 'Mostrar valores' : 'Ocultar valores'}
            </button>
            <a href="#central/avisos">Avisos</a>
            <button aria-label="Mais opções" onClick={() => show(true)}>
              ☰
            </button>
          </div>
        </div>
        <div className="sf-links">
          {nav.map((a) => (
            <a key={a[0]} href={'#' + a[0]} aria-current={route === a[0] ? 'page' : undefined}>
              {a[1]}
            </a>
          ))}
        </div>
      </div>
      {group.length > 0 && (
        <div>
          <div className="sf-links">
            {group.map((id) => (
              <a key={id} href={'#' + id} aria-current={local === id ? 'page' : undefined}>
                {id === 'pm-recommendations'
                  ? 'Recomendações'
                  : id === 'settings'
                    ? 'Geral'
                    : choices.find((a) => a[0] === id)?.[1]}
              </a>
            ))}
          </div>
        </div>
      )}
      {menu && (
        <Sheet title={name} close={() => show(false)}>
          <div className="sf-menu">
            {choices
              .filter((a, i) => choices.findIndex((x) => x[0] === a[0]) === i)
              .map(([id, label], i) => (
                <a href={'#' + id} key={i} onClick={() => show(false)}>
                  {label}
                </a>
              ))}
            <button
              onClick={() => {
                show(false);
                save({ enabled: false });
              }}
            >
              Voltar à interface clássica
            </button>
            <button onClick={logout}>Sair da conta</button>
          </div>
        </Sheet>
      )}
    </header>
  );
}
type Props = {
  owner: string;
  workspace: Workspace;
  prefs: CentralPreferences;
  changes: BotRuleChange[];
  save: Save;
  saveArchive: (patch: CentralPreferences) => Promise<unknown>;
  route: string;
};
export function Central({ owner, workspace, prefs, changes, save, saveArchive, route }: Props) {
  const segment = route.split('?')[0]!.split('/')[1] ?? '';
  const tab = (Object.hasOwn(sections, segment) ? segment : 'painel') as Tab;
  const pmOnly = tab === 'bot';
  const data = useCentralData(owner, workspace, tab, pmOnly || prefs.currency !== 'BRL');
  const { state, ledger, scope, portfolio, bets } = data;
  const coin = pmOnly ? 'USD' : (prefs.currency ?? 'USD');
  const client = useQueryClient();
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const [drawer, show] = useState<{
    name: string;
    list: Entry[];
    note?: string | undefined;
  } | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [pending, ask] = useState<Entry | null>(null);
  const archive = useMutation({
    mutationFn: async (row: Entry) => {
      if (row.pm) {
        await updatePolymarketBetAnnotation(row.id, { archived: !row.archived });
        await client.invalidateQueries({ queryKey: ['product', 'polymarket-real-entries'] });
      } else
        await saveArchive({
          trash: row.archived
            ? (prefs.trash ?? []).filter((id) => id !== row.id)
            : [...(prefs.trash ?? []), row.id],
        });
    },
    onSuccess: () => {
      ask(null);
      select(null);
      show(null);
    },
  });
  const rows = useMemo(
    () =>
      (coin === 'USD'
        ? pmEntries(state, portfolio.data?.marks)
        : tickets(bets.data ?? [], workspace, prefs.trash)
      ).sort((a, b) => b.entered - a.entered),
    [coin, state, portfolio.data, bets.data, workspace, prefs.trash],
  );
  const ctx: Context = {
    rows,
    data,
    coin,
    prefs,
    save,
    today: dateOf(now),
    open: (name, list, note) => show({ name, list, note }),
    detail: (r) => select(r.id),
  };
  const row = rows.find((r) => r.id === selected);
  const ready = coin === 'USD' ? ledger : bets;
  const last = state?.real?.balances?.checkedAt;
  const old = coin === 'USD' && !ready.isPending && (!last || now - last > 120000);
  const bad = coin === 'USD' && scope.blocked;
  useEffect(() => {
    show(null);
    select(null);
    ask(null);
  }, [scope.wallet, scope.from, scope.blocked]);
  const panels = {
    banca: <Bank ctx={ctx} workspace={workspace} />,
    bot: <BotDesk ctx={ctx} owner={owner} />,
    painel: <Home ctx={ctx} workspace={workspace} />,
    apostas: <Register ctx={ctx} archive={ask} />,
    acompanhar: <Watch {...ctx} />,
    ranking: <Internal {...ctx} />,
    exposicao: <Risk {...ctx} />,
    origens: <Origins {...ctx} />,
    relatorio: <Reports {...ctx} />,
    conciliacao: <Audit ctx={ctx} changes={changes} alerts={false} />,
    avisos: <Audit ctx={ctx} changes={changes} alerts />,
    personalizar: <Layout prefs={prefs} save={save} />,
  };
  return (
    <div className="sf-ui sf-central">
      <div className="sf-line">
        <div>
          <h1>{sections[tab] ?? 'Painel'}</h1>
          <small>{coin === 'USD' ? 'Polymarket · USD' : 'Outras casas · BRL'} · Brasília</small>
        </div>
        <div className="sf-tools">
          {!pmOnly && (
            <div className="sf-tabs">
              <button aria-pressed={coin === 'USD'} onClick={() => save({ currency: 'USD' })}>
                Polymarket
              </button>
              <button aria-pressed={coin === 'BRL'} onClick={() => save({ currency: 'BRL' })}>
                Outras casas
              </button>
            </div>
          )}
          <a href="#central/personalizar">Personalizar</a>
          <a href="#central/conciliacao">Conferir</a>
        </div>
      </div>
      <div className="sf-links">
        {(['relatorio', 'ranking', 'exposicao', 'origens', 'conciliacao'] as const).map((k) => (
          <a key={k} href={'#central/' + k} aria-current={tab === k ? 'page' : undefined}>
            {sections[k]}
          </a>
        ))}
      </div>
      {ready.isError ||
      old ||
      (coin === 'USD' && portfolio.isError) ||
      (coin === 'USD' && state?.bankroll?.sync?.issue) ? (
        <div role="status" className="sf-alert">
          {bad
            ? 'Carteira alterada. A consulta está bloqueada até confirmar a nova sincronização.'
            : ready.isError
              ? 'Falha ao atualizar. Os últimos dados podem estar desatualizados.'
              : portfolio.isError
                ? 'Não foi possível atualizar os preços individuais.'
                : 'Saldo indisponível ou leitura atrasada. Confira a conexão.'}{' '}
          <button
            onClick={() => {
              void ready.refetch();
              if (portfolio.isError) void portfolio.refetch();
            }}
          >
            Atualizar
          </button>
        </div>
      ) : null}
      {prefs.hidden ? null : ready.isPending ? (
        <div role="status" className="sf-loading">
          Carregando a central…
        </div>
      ) : bad || (ready.isError && !ready.data) ? null : (
        (panels[tab] ?? panels.painel)
      )}
      {prefs.hidden ? null : !bad && pending ? (
        <Sheet
          title={pending.archived ? 'Restaurar aposta' : 'Mover para a lixeira'}
          close={() => ask(null)}
        >
          <h3>{pending.event}</h3>
          <p>
            Altera a visibilidade da aposta na lista e preserva os dados financeiros. Nenhuma
            posição será vendida.
          </p>
          {archive.isError && <p role="alert">Falha ao salvar. Confira a sincronização.</p>}
          <button disabled={archive.isPending} onClick={() => archive.mutate(pending)}>
            Confirmar
          </button>
        </Sheet>
      ) : !bad && row ? (
        <Sheet title="Detalhes da aposta" close={() => select(null)}>
          <Detail row={row} data={data} archive={ask} />
        </Sheet>
      ) : !bad && drawer ? (
        <Sheet title={drawer.name} close={() => show(null)}>
          <p>{drawer.note}</p>
          <Summary rows={drawer.list} coin={coin} open={ctx.open} />
          <List rows={drawer.list} detail={ctx.detail} />
        </Sheet>
      ) : null}
    </div>
  );
}
