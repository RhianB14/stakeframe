import './central-navigation.css';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  accountWebSettingsResponseSchema,
  type BotRuleChange,
  type CentralPreferences,
  type Workspace,
} from '@stakeframe/shared';
import { request } from './api.js';
import { BotUptime } from './app-shell.js';
import { NavGlyph } from './nav-icons.js';
import { account, format, dateOf, pmEntries, tickets, type Entry } from './central-model.js';
import { useCentralData, useCentralLedger, useSearchBets } from './central-data.js';
import {
  Detail,
  List,
  Sheet,
  Summary,
  type Context,
  type RowSelection,
  type SheetNote,
  type Save,
} from './central-ui.js';
import { updatePolymarketBetAnnotation } from './polymarket-real-summary.js';
import { Internal, Origins, Reports, Risk } from './central-reports.js';
import { Layout, Register } from './central-bets.js';
import { Audit, Watch } from './central-monitor.js';
import { Home } from './central-home.js';
import { lazy, Suspense } from 'react';
import { LoadingStatus } from '../components/ui/loading-status.js';
const MyTipsters = lazy(() =>
  import('./central-tipsters.js').then((m) => ({ default: m.MyTipsters })),
);
import './central.css';
import { MoreMenu, searchKey } from './central-more.js';

import { Bank, BotDesk } from './central-operations.js';
export const sections = {
  banca: 'Banca',
  bot: 'Bot Polymarket',
  painel: 'Painel',
  apostas: 'Apostas',
  acompanhar: 'Acompanhar',
  tipsters: 'Minha carteira',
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
  ['central/tipsters', 'Tipsters'],
  ['central/banca', 'Banca'],
  ['central/bot', 'Bot'],
] as const;
const more = [
  ['calendar', 'Calendário'],
  ['central/relatorio', 'Análises'],
  ['pm-recommendations', 'Recomendações'],
  ['settings', 'Configurações'],
  ['settings?tab=casas', 'Casas e unidades'],
  ['settings?tab=integracoes', 'Integrações'],
  ['settings?tab=dados', 'Exportar dados'],
  ['finance', 'Lançamentos da banca'],
  ['pm-bot-activate', 'Ativação e decisões'],
  ['pm-bot-copy', 'Cópia real'],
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
  ['overview?mensal', 'Resumo mensal'],
  ['bets/new', 'Nova aposta'],
] as const;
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
    onSuccess: async (result) => {
      await client.cancelQueries({
        queryKey: ['product', 'account-web-settings', owner],
        exact: true,
      });
      client.setQueryData(['product', 'account-web-settings', owner], result);
    },
  });
}
const groups = [
  [
    'central/painel',
    'central/relatorio',
    'central/exposicao',
    'central/origens',
    'analytics',
    'overview?mensal',
  ],
  ['central/apostas', 'central/acompanhar', 'calendar', 'telegram-bilhetes', 'bets'],
  [
    'central/tipsters',
    'pm-bot-copy',
    'central/ranking',
    'pm-recommendations',
    'pm-global',
    'pm-simulation',
  ],
  ['central/banca', 'finance', 'central/conciliacao', 'pm-bot-account'],
  [
    'central/bot',
    'pm-bot-activate',
    'pm-bot-results',
    'pm-bot-settings',
    'central/avisos',
    'pm-telegram',
  ],
  [
    'settings',
    'settings?tab=casas',
    'settings?tab=integracoes',
    'profile',
    'central/personalizar',
    'settings?tab=dados',
  ],
] as const;
const choices = [
  ...nav,
  ...more,
  ...Object.entries(sections).map(([key, text]) => ['central/' + key, text] as const),
] as const;
const localLabels: Record<string, string> = {
  'pm-recommendations': 'Recomendações',
  'central/painel': 'Visão geral',
  'central/tipsters': 'Minha carteira',
  'central/relatorio': 'Análises',
  'central/acompanhar': 'Acompanhar',
  'telegram-bilhetes': 'Bilhetes',
  'central/conciliacao': 'Conciliação',
  'central/avisos': 'Avisos',
  'central/personalizar': 'Personalização',
  'settings?tab=casas': 'Casas e unidades',
  'settings?tab=integracoes': 'Integrações',
  'settings?tab=dados': 'Dados',
  'pm-bot-account': 'Carteira',
  'pm-bot-settings': 'Regras',
  'pm-bot-copy': 'Cópia real',
  'pm-global': 'Ranking global',
  'pm-simulation': 'Simulação',
  analytics: 'Detalhes',
  bets: 'Gestão de bilhetes',
  'central/bot': 'Atividade',
  'central/banca': 'Resumo',
  'central/apostas': 'Histórico',
  settings: 'Geral',
  profile: 'Perfil e acessos',
  'pm-bot-activate': 'Ativação e decisões',
  'pm-telegram': 'Telegram',
  'overview?mensal': 'Resumo mensal',
};
function pageKey(route: string) {
  if (
    route.startsWith('pm-bot-results?') &&
    new URLSearchParams(route.split('?')[1]).get('lab') === 'specialties'
  )
    return 'pm-recommendations';
  if (route === 'overview?mensal' || groups[5].some((path) => path === route)) return route;
  if (route.split('?')[0] === 'pm-favorites') return 'central/tipsters';
  const key = route.split('?')[0]!;
  if (key.startsWith('/polymarket/tipster/') || key === 'ranking') return 'pm-global';
  if (!key || key === 'overview') return 'central/painel';
  if (key.startsWith('bets/')) return 'bets';
  return key;
}
export function SectionNav({ route, trialAvailable }: { route: string; trialAvailable?: boolean }) {
  const specialties =
    route.startsWith('pm-bot-results?') &&
    new URLSearchParams(route.split('?')[1]).get('lab') === 'specialties';
  const local = pageKey(route);
  const group = specialties
    ? groups[2]
    : groups.find((items) => items.some((item) => item === local));
  if (!group) return null;
  return (
    <nav className="sf-ui sf-links sf-section-nav" data-group={group[0]} aria-label="Nesta seção">
      {group.map((id) => (
        <a
          key={id}
          href={'#' + id}
          aria-current={!specialties && local === id ? 'page' : undefined}
        >
          {group[0] === 'settings' &&
            (id === 'settings' ? (
              <MarkIcon icon="gear" />
            ) : id === 'pm-bot-settings' ? (
              <MarkIcon icon="sliders" />
            ) : (
              <NavGlyph
                icon={id === 'pm-bot-account' ? 'wallet' : id === 'profile' ? 'actions' : 'panel'}
                size={16}
              />
            ))}
          {localLabels[id] ?? choices.find((x) => x[0] === id)?.[1]}
        </a>
      ))}
      {trialAvailable && group[0] === 'central/tipsters' && (
        <a href="#pm-bot-results?lab=specialties" aria-current={specialties ? 'page' : undefined}>
          Especialidades · Teste
        </a>
      )}
    </nav>
  );
}

const paths = {
  logo: 'M8 3H3v18h5M16 3h5v18h-5M8 16v-3m4 3V8m4 8V5',
  gear: 'M10 2h4l.7 2.6 2 .9L19 4.2 21.8 7l-1.3 2.3.9 2 2.1.7v3l-2.5.8-.9 1.9 1.1 2-2.6 2.2-2.1-1.3-2 .8L14 23h-4l-.7-2.3-2-.9-2.2 1.1L2.5 18l1.2-2.2-.7-2L1 13v-3l2.3-.8.9-2-1-2L6 3.1l2 1.3 1.5-.5ZM15.6 12a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 0 1 7.2 0Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  moon: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
  bell: 'M4 17h16l-2-3V9a6 6 0 1 0-12 0v5l-2 3Zm6 3a2.2 2.2 0 0 0 4 0',
  eye: 'M2 12Q12-2 22 12 12 26 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  hidden: 'M3 3l18 18M3 9l-1 3q6 9 14 5M8 6q8-2 14 6l-2 3',
  search: 'M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  down: 'm6 9 6 6 6-6',
  sliders:
    'M3 6h3m5 0h10M3 18h10m5 0h3M11 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM18 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
};
function MarkIcon({ icon }: { icon: keyof typeof paths }) {
  return (
    <svg
      width={icon === 'logo' ? 22 : 16}
      height={icon === 'logo' ? 22 : 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[icon]} />
    </svg>
  );
}
export function CentralNav({
  owner,
  name,
  prefs,
  save,
  logout,
  route,
  workspace,
  light,
  toggleTheme,
  signingOut,
  settingsReady,
  canCreate,
  trial,
  changeView,
}: {
  trial?: boolean;
  changeView?: ((test: boolean) => void) | undefined;
  owner: string;
  name: string;
  prefs: CentralPreferences;
  save: Save;
  logout: () => void;
  route: string;
  workspace: Workspace;
  light: boolean;
  toggleTheme: () => void;
  signingOut: boolean;
  settingsReady: boolean;
  canCreate: boolean;
}) {
  const [search, set] = useState(''),
    [menu, show] = useState<false | 'account' | 'more'>(false);
  const input = useRef<HTMLInputElement>(null);
  const local = pageKey(route);
  const active = groups.find((items) => items.some((item) => item === local))?.[0] ?? local;
  const ledger = useCentralLedger();
  const currency = prefs.currency ?? 'USD';
  const state = ledger.data?.state;
  const { value, cash, seen } = account(state, workspace, currency, []);
  const stale = currency === 'USD' && (ledger.isError || !seen || Date.now() - seen > 120000);
  const amount = (n: number | null) =>
    !settingsReady || prefs.hidden ? '••••' : format(n, currency);
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join('')
    .toUpperCase();
  const pages = choices.filter(
    (a, i) => choices.findIndex((x) => x[0] === a[0]) === i && (canCreate || a[0] !== 'bets/new'),
  );
  const term = search.trim();
  const key = searchKey(term);
  const options = key
    ? pages
        .filter(
          ([id, label]) =>
            searchKey(label).includes(key) || searchKey(localLabels[id] ?? '').includes(key),
        )
        .slice(0, 6)
    : [];
  const historyRoute = 'central/apostas?' + new URLSearchParams({ q: term }).toString();
  const includeRecords = term.length >= 2 && !trial && !prefs.hidden && settingsReady;
  const { data: manual } = useSearchBets(owner, includeRecords && currency === 'BRL');
  const searchable = useMemo(
    () =>
      !includeRecords
        ? []
        : currency === 'USD'
          ? pmEntries(state)
          : tickets(manual ?? [], workspace, prefs.trash),
    [includeRecords, currency, state, manual, workspace, prefs.trash],
  );
  const matches = useMemo(() => {
    const result = new Map<string, string>();
    for (const row of searchable) {
      if (row.archived) continue;
      const tipster = row.pm?.wallet ?? row.bet?.tipsterId;
      if (tipster && searchKey(row.name + ' ' + (row.pm?.wallet ?? '')).includes(key))
        result.set(
          'central/tipsters?' + (row.pm ? 'wallet=' : 'id=') + encodeURIComponent(tipster),
          'Tipster · ' + row.name,
        );
      if (searchKey(row.event + ' ' + row.choice).includes(key))
        result.set(
          'central/apostas?' + new URLSearchParams({ q: row.event }).toString(),
          'Evento · ' + row.event,
        );
      if (result.size >= 5) break;
    }
    return Array.from(result).slice(0, 5);
  }, [key, searchable]);
  useEffect(() => {
    set('');
    show(false);
    const activeLinks = document.querySelectorAll<HTMLElement>(
      '.sf-primary-nav [aria-current="page"],.sf-section-nav [aria-current="page"]',
    );
    for (const selected of activeLinks) {
      if (
        selected &&
        selected.parentElement &&
        selected.parentElement.scrollWidth > selected.parentElement.clientWidth
      )
        selected.parentElement.scrollLeft = Math.max(
          0,
          selected.offsetLeft - (selected.parentElement.clientWidth - selected.offsetWidth) / 2,
        );
    }
  }, [route]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.key !== '/' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        menu ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable]'))
      )
        return;
      event.preventDefault();
      input.current?.focus();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [menu]);
  return (
    <>
      <header className="sf-head sf-ui">
        <div>
          <div className="sf-line sf-toolbar">
            <a className="sf-brand" aria-label="StakeFrame, visão geral" href="#central/painel">
              <MarkIcon icon="logo" />
              StakeFrame
            </a>
            <BotUptime ownerId={owner} />
            <div
              className="sf-find"
              onKeyDown={(e) => {
                if (!term || e.nativeEvent.isComposing) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  input.current?.focus();
                  set('');
                  return;
                }
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                const links = Array.from(e.currentTarget.querySelectorAll('a'));
                const index = links.findIndex((link) => link === e.target);
                e.preventDefault();
                if (e.key === 'ArrowDown') links[index + 1]?.focus();
                else if (index === 0) input.current?.focus();
                else links.at(index < 0 ? -1 : index - 1)?.focus();
              }}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) set('');
              }}
            >
              <MarkIcon icon="search" />
              <input
                ref={input}
                type="search"
                aria-label="Busca global"
                aria-keyshortcuts="/"
                aria-controls={term ? 'sf-search-results' : undefined}
                placeholder="Buscar mercados, tipsters e páginas"
                autoComplete="off"
                value={search}
                onChange={(e) => set(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && term && !e.nativeEvent.isComposing) {
                    location.hash = options[0]?.[0] ?? matches[0]?.[0] ?? historyRoute;
                    set('');
                  }
                }}
              />
              <button
                type="button"
                aria-label="Buscar páginas"
                title="Buscar páginas"
                tabIndex={term ? -1 : 0}
                className="sf-browse"
                onClick={() => {
                  set('');
                  show('more');
                }}
              >
                <NavGlyph icon="panel" size={16} />
              </button>
              {term && (
                <div id="sf-search-results" role="group" aria-label="Sugestões de busca">
                  {options.map(([id, label]) => (
                    <a href={'#' + id} key={id} onClick={() => set('')}>
                      {label}
                      {localLabels[id] &&
                        !searchKey(label).includes(key) &&
                        ' · ' + localLabels[id]}
                    </a>
                  ))}
                  {matches.map(([id, label]) => (
                    <a key={id} href={'#' + id} onClick={() => set('')}>
                      {label}
                    </a>
                  ))}
                  <a href={'#' + historyRoute} onClick={() => set('')}>
                    Buscar no histórico →
                  </a>
                </div>
              )}
            </div>
            <div className="sf-tools sf-user-actions">
              {changeView && (
                <div
                  className="tr-switch"
                  role="group"
                  aria-label="Dados exibidos"
                  title="Muda a visualização sem alterar a execução do bot"
                >
                  <button type="button" aria-pressed={!trial} onClick={() => changeView(false)}>
                    Real
                  </button>
                  <button type="button" aria-pressed={!!trial} onClick={() => changeView(true)}>
                    Teste
                  </button>
                </div>
              )}
              {trial ? (
                <a className="sf-balance" href="#central/banca">
                  Por tipster
                  <b>
                    {prefs.hidden ? '••••' : format(state?.settings.paperCapital ?? null, 'USD')}
                  </b>
                </a>
              ) : (
                <>
                  <select
                    aria-label="Banca exibida"
                    value={currency}
                    disabled={!settingsReady}
                    onChange={(e) => save({ currency: e.target.value === 'BRL' ? 'BRL' : 'USD' })}
                  >
                    <option value="USD">Polymarket</option>
                    <option value="BRL">Outras casas</option>
                  </select>
                  <a
                    className="sf-balance"
                    href="#central/painel"
                    title={stale ? 'Leitura pendente ou desatualizada' : undefined}
                  >
                    Patrimônio<b>{amount(value)}</b>
                  </a>
                  <a
                    className="sf-balance"
                    href="#central/banca"
                    title={stale ? 'Leitura pendente ou desatualizada' : undefined}
                  >
                    Disponível<b>{amount(cash)}</b>
                  </a>
                </>
              )}
              <a className="sf-primary" href="#central/bot">
                Ver bot
              </a>
              <button
                className="sf-icon"
                aria-label={light ? 'Tema escuro' : 'Tema claro'}
                title={light ? 'Tema escuro' : 'Tema claro'}
                onClick={toggleTheme}
              >
                <MarkIcon icon={light ? 'moon' : 'sun'} />
              </button>
              <button
                className="sf-icon"
                aria-label={prefs.hidden ? 'Mostrar valores' : 'Ocultar valores'}
                disabled={!settingsReady}
                title={prefs.hidden ? 'Mostrar valores' : 'Ocultar valores'}
                onClick={() => save({ hidden: !prefs.hidden })}
              >
                <MarkIcon icon={prefs.hidden ? 'hidden' : 'eye'} />
              </button>
              <a className="sf-icon" aria-label="Avisos" title="Avisos" href="#central/avisos">
                <MarkIcon icon="bell" />
              </a>
              <button
                className="sf-account"
                aria-label="Minha conta"
                title={name}
                aria-haspopup="dialog"
                aria-expanded={menu === 'account'}
                onClick={() => show('account')}
              >
                {initials}
              </button>
            </div>
          </div>
          <nav className="sf-links sf-primary-nav" aria-label="Principal">
            <div className="sf-direct">
              {nav.map(([id, label]) => (
                <a key={id} href={'#' + id} aria-current={active === id ? 'page' : undefined}>
                  {label}
                </a>
              ))}
            </div>
            <a
              className="sf-settings-shortcut"
              aria-label="Configurações"
              aria-current={active === 'settings' ? 'page' : undefined}
              href="#settings"
            >
              <MarkIcon icon="gear" />
              <span>Configurações</span>
            </a>
          </nav>
        </div>
      </header>
      <nav className="sf-ui sf-mobile-dock" aria-label="Atalhos do celular">
        {(
          [
            ['central/painel', 'overview', 'Painel'],
            ['central/apostas', 'bets', 'Apostas'],
            ['central/tipsters', 'ranking', 'Tipsters'],
            ['central/banca', 'wallet', 'Banca'],
            ['central/bot', 'play', 'Bot'],
          ] as const
        ).map(([id, icon, label]) => (
          <a key={id} href={'#' + id} aria-current={active === id ? 'page' : undefined}>
            <NavGlyph icon={icon} />
            {label}
          </a>
        ))}
      </nav>
      {menu === 'more' && (
        <Sheet title="Buscar páginas" close={() => show(false)}>
          <MoreMenu
            pages={pages}
            labels={localLabels}
            active={local}
            route={route}
            trial={!!trial}
            close={() => show(false)}
          />
        </Sheet>
      )}
      {menu === 'account' && (
        <Sheet title={name} close={() => show(false)}>
          <div className="sf-menu">
            {pages
              .filter(([id]) =>
                ['profile', 'settings', 'central/personalizar', 'central/avisos'].includes(id),
              )
              .map(([id, label]) => (
                <a href={'#' + id} key={id} onClick={() => show(false)}>
                  {label}
                </a>
              ))}
            <button disabled={signingOut} onClick={logout}>
              <NavGlyph icon="exit" size={16} /> Sair da conta
            </button>
          </div>
        </Sheet>
      )}
    </>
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
// Fixed groups keep their original membership and order, but use the latest records.
function selectedRows(list: Entry[]): RowSelection {
  const ids = list.map((item) => item.id);
  return (all) => {
    const byId = new Map(all.map((item) => [item.id, item]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  };
}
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
    selectRows: RowSelection;
    note: SheetNote | undefined;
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
    open: (name, list, note) =>
      show({ name, selectRows: typeof list === 'function' ? list : selectedRows(list), note }),
    detail: (r) => select(r.id),
  };
  const row = rows.find((r) => r.id === selected);
  const drawerRows = drawer?.selectRows(rows);
  const ready = coin === 'USD' ? ledger : bets;
  const last = state?.real?.balances?.checkedAt;
  const old = coin === 'USD' && !ready.isPending && (!last || now - last > 120000);
  const bad = coin === 'USD' && scope.blocked;
  useEffect(() => {
    show(null);
    select(null);
    ask(null);
  }, [scope.wallet, scope.from, scope.blocked, coin, owner]);
  const panels = {
    banca: <Bank ctx={ctx} workspace={workspace} />,
    bot: <BotDesk ctx={ctx} owner={owner} />,
    painel: <Home ctx={ctx} workspace={workspace} />,
    tipsters: (
      <Suspense fallback={<LoadingStatus>Carregando carteira…</LoadingStatus>}>
        <MyTipsters ctx={ctx} owner={owner} />
      </Suspense>
    ),
    apostas: (
      <Register
        key={owner + coin + (coin === 'USD' ? (scope.wallet ?? '') : '')}
        owner={owner}
        ctx={ctx}
        archive={ask}
        saveFilters={saveArchive}
      />
    ),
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
    <div className={'sf-ui sf-central sf-page-' + tab}>
      <div className="sf-line sf-page-title">
        <div>
          <h1>{sections[tab] ?? 'Painel'}</h1>
          {tab !== 'painel' && (
            <small>{coin === 'USD' ? 'Polymarket · USD' : 'Outras casas · BRL'} · Brasília</small>
          )}
        </div>
        <div className="sf-tools">
          {tab === 'painel' ? (
            <a href="#calendar">
              <NavGlyph icon="calendar" size={16} />
              Calendário
            </a>
          ) : tab === 'avisos' ? (
            <a href="#central/conciliacao">Conferir</a>
          ) : tab === 'apostas' && workspace.initialized ? (
            <a className="sf-primary" href="#bets/new">
              + Nova aposta
            </a>
          ) : null}
          {tab !== 'personalizar' && (
            <a aria-label="Personalizar" title="Personalizar" href="#central/personalizar">
              <MarkIcon icon="sliders" />
            </a>
          )}
        </div>
      </div>
      <SectionNav route={route} />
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
      ) : !bad && drawer && drawerRows ? (
        <Sheet title={drawer.name} close={() => show(null)}>
          <p>{typeof drawer.note === 'function' ? drawer.note(ctx, workspace) : drawer.note}</p>
          <Summary rows={drawerRows} coin={coin} open={ctx.open} selectRows={drawer.selectRows} />
          <List rows={drawerRows} detail={ctx.detail} />
        </Sheet>
      ) : null}
    </div>
  );
}
