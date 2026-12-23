import { useState, useRef } from 'react';
import { NavGlyph, type NavIcon } from './nav-icons.js';
import './central-more.css';

export function searchKey(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR');
}

type Link = readonly [string, string];
const shortcuts: Link[] = [
  ['pm-bot-results?lab=health', 'Saúde do bot'],
  ['pm-bot-results?lab=validation&strategy=1', 'Comparar Top 20'],
  ['pm-bot-results?lab=specialties', 'Especialidades'],
  ['pm-bot-results?lab=day', 'Resumo do dia'],
];

const categories: { title: string; icon: NavIcon; ids: string[] }[] = [
  {
    title: 'Tipsters',
    icon: 'ranking',
    ids: [
      'central/tipsters',
      'pm-bot-copy',
      'pm-recommendations',
      'pm-global',
      'pm-favorites',
      'pm-simulation',
      'central/ranking',
    ],
  },
  {
    title: 'Bot Polymarket',
    icon: 'play',
    ids: [
      'central/bot',
      'central/avisos',
      'pm-bot-results',
      'pm-bot-activate',
      'pm-bot-settings',
      'pm-telegram',
    ],
  },
  {
    title: 'Apostas',
    icon: 'bets',
    ids: [
      'central/apostas',
      'central/acompanhar',
      'calendar',
      'bets',
      'telegram-bilhetes',
      'bets/new',
    ],
  },
  {
    title: 'Análises',
    icon: 'analytics',
    ids: [
      'central/painel',
      'central/relatorio',
      'analytics',
      'overview?mensal',
      'central/exposicao',
      'central/origens',
    ],
  },
  {
    title: 'Banca',
    icon: 'wallet',
    ids: ['central/banca', 'finance', 'central/conciliacao', 'pm-bot-account'],
  },
  {
    title: 'Conta e preferências',
    icon: 'settings',
    ids: [
      'profile',
      'settings',
      'settings?tab=casas',
      'settings?tab=integracoes',
      'settings?tab=dados',
      'central/personalizar',
    ],
  },
];
const menuLabels: Record<string, string> = {
  'pm-recommendations': 'Recomendações',
  'central/tipsters': 'Minha carteira de tipsters',
  'central/bot': 'Atividade do bot',
  'central/apostas': 'Histórico de apostas',
  'central/acompanhar': 'Acompanhar apostas',
  'central/relatorio': 'Desempenho',
  'central/banca': 'Visão geral da banca',
  'telegram-bilhetes': 'Bilhetes do Telegram',
};
const aliases: Record<string, string> = {
  finance: 'deposito saque extrato',
  'pm-bot-account': 'carteira saldo',
  'pm-bot-copy': 'copiar editar favoritos tipsters',
  'pm-recommendations': 'recomendados',
  'telegram-bilhetes': 'telegram',
  'central/conciliacao': 'auditoria',
  'pm-bot-results?lab=validation&strategy=1': 'estrategias validacao selecao diaria',
  'pm-bot-results?lab=health': 'diagnostico coleta alertas',
};
export function MoreMenu({
  pages,
  labels,
  route,
  active,
  trial,
  close,
}: {
  pages: readonly Link[];
  labels: Record<string, string>;
  route: string;
  active: string;
  trial: boolean;
  close: () => void;
}) {
  function select(id: string) {
    // Reselecting the current shortcut does not trigger a native hashchange.
    if (shortcuts.some(([path]) => id === path) && location.hash === '#' + id)
      window.dispatchEvent(new Event('stakeframe:reopen-lab'));
    close();
  }
  const [term, change] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const words = searchKey(term.trim()).split(/\s+/);
  const directory = new Map<string, string>(pages);
  const groups = categories.map(({ title, icon, ids }) => ({
    title,
    icon,
    links: ids.flatMap((id): Link[] => {
      const label = directory.get(id);
      if (!label) return [];
      directory.delete(id);
      return [[id, label]];
    }),
  }));
  if (directory.size)
    groups.push({ title: 'Outras páginas', icon: 'panel', links: [...directory] });
  if (trial)
    groups.unshift({ title: 'Laboratório de teste', icon: 'simulation', links: shortcuts });
  const filtered = groups
    .map((g) => ({
      ...g,
      links: g.links.filter(([id, label]) => {
        const text = searchKey([g.title, label, labels[id], menuLabels[id], aliases[id]].join(' '));
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((g) => g.links.length);
  const count = filtered.reduce((sum, g) => sum + g.links.length, 0);
  const first = filtered[0]?.links[0];
  const current =
    trial && route.startsWith('pm-bot-results?lab=')
      ? (shortcuts.find(([id]) => id.split('&')[0] === route.split('&')[0])?.[0] ?? active)
      : route === 'bets/new'
        ? route
        : active;
  return (
    <div className="sf-menu sf-directory">
      <div className="sf-dir-filter">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (!first || !term.trim()) return;
            select(first[0]);
            location.hash = '#' + first[0];
          }}
        >
          <NavGlyph icon="search" size={18} />
          <input
            ref={input}
            type="text"
            autoComplete="off"
            aria-label="Filtrar páginas"
            placeholder="Buscar páginas e ferramentas"
            value={term}
            onChange={(e) => change(e.target.value)}
          />
          {term && (
            <button
              type="button"
              onClick={() => {
                change('');
                input.current?.focus();
              }}
            >
              Limpar
            </button>
          )}
        </form>
        <span role="status">{count === 1 ? '1 página' : count + ' páginas'}</span>
      </div>
      <div className="sf-dir-groups" key={term}>
        {filtered.map(({ title, icon, links }) => (
          <section
            key={title}
            aria-label={title}
            className={icon === 'simulation' ? 'sf-dir-trial' : ''}
          >
            <h3>
              <NavGlyph icon={icon} size={18} />
              {title}
            </h3>
            <div>
              {links.map(([id, label]) => (
                <a
                  key={id}
                  href={'#' + id}
                  onClick={(event) => {
                    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
                      select(id);
                  }}
                  aria-current={current === id ? 'page' : undefined}
                >
                  {menuLabels[id] ?? label}
                  <span aria-hidden="true">{current === id ? '●' : '›'}</span>
                </a>
              ))}
            </div>
          </section>
        ))}
        {!count && (
          <div className="sf-dir-empty">
            <NavGlyph icon="search" size={24} />
            <strong>Nenhuma página encontrada</strong>
            <span>Busque por uma palavra como “banca” ou “ranking”.</span>
          </div>
        )}
      </div>
    </div>
  );
}
