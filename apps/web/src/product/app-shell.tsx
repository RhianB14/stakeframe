import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { polymarketBotUptimeSchema } from '@stakeframe/shared';
import { request } from './api.js';
import { Button } from '../components/ui/button.js';
import { NavGlyph, type NavIcon } from './nav-icons.js';
import { SIDEBAR_MODES, writeSidebarMode, type SidebarMode } from './sidebar-mode.js';

/** Cabeçalho do produto: marca, identidade conectada e saída de sessão. */

export function BotUptime({ ownerId }: { ownerId: string }) {
  const query = useQuery({
    queryKey: ['product', 'bot-uptime', ownerId],
    queryFn: ({ signal }) =>
      request(
        '/api/v1/polymarket/bot-uptime',
        polymarketBotUptimeSchema,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
        { decorative: true },
      ),
    refetchInterval: 15_000,
    networkMode: 'always',
    retry: false,
  });
  const status = query.isError ? undefined : query.data?.status;
  if (status === 'unconfigured') return null;
  const labels = {
    online: 'Bot online',
    offline: 'Bot offline',
    paused: 'Bot pausado',
    waiting: 'Aguardando VPS',
  };
  const minutes = status === 'online' ? query.data?.minutes : null;
  return (
    <span className="bot-uptime" data-online={status === 'online'}>
      <span className="bot-uptime-label">
        <i aria-hidden="true" />
        {status ? labels[status] : query.isPending ? 'Consultando bot…' : 'Status indisponível'}
      </span>
      {minutes != null && (
        <span
          className="bot-uptime-duration"
          aria-label={`${Math.floor(minutes / 1440)} dias, ${Math.floor(minutes / 60) % 24} horas e ${minutes % 60} minutos`}
        >
          {Math.floor(minutes / 1440)}d {Math.floor(minutes / 60) % 24}h {minutes % 60}min
        </span>
      )}
    </span>
  );
}

export function TopBar({
  centralSwitch,
  brand = 'stakeframe',
  collapsed,
  onToggleSidebar,
  ownerName,
  ownerId,
  onSignOut,
  signingOut,
  newBetDisabled,
  onNewBet,
  mobileNavOpen = false,
  onToggleMobileNav,
}: {
  centralSwitch?: React.ReactNode;
  brand?: 'stakeframe' | 'bettrack';
  collapsed: boolean;
  onToggleSidebar: () => void;
  ownerName: string;
  ownerId: string;
  onSignOut: () => void;
  signingOut: boolean;
  newBetDisabled: boolean;
  onNewBet: () => void;
  mobileNavOpen?: boolean;
  onToggleMobileNav?: () => void;
}) {
  const displayName = ownerName.replace(/\s*\(prévia\)/i, '').trim();
  const initials = displayName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <header className={`product-topbar-github${brand === 'bettrack' ? ' bettrack-topbar' : ''}`}>
      {/* STK-F3-01: o hamburger alterna o modo recolhido e diz qual é o
          estado agora. Um botão que parece agir e não age é pior que um
          botão ausente — o `aria-expanded` aqui é o que impede isso. */}
      <button
        type="button"
        className="product-topbar-icon"
        aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'}
        aria-expanded={window.matchMedia('(max-width: 760px)').matches ? mobileNavOpen : !collapsed}
        onClick={() => {
          if (window.matchMedia('(max-width: 760px)').matches && onToggleMobileNav)
            onToggleMobileNav();
          else onToggleSidebar();
        }}
      >
        <NavGlyph icon="menu" size={18} />
      </button>
      <a href="#overview" className="product-topbar-brand" aria-label="StakeFrame, visão geral">
        <span className="product-topbar-logo" aria-hidden="true">
          {brand === 'bettrack' ? (
            <span className="product-topbar-logo-mark bettrack-logo-mark">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <span className="product-topbar-logo-mark">S</span>
          )}
        </span>
        {brand === 'bettrack' ? (
          <span className="product-topbar-brand-copy">
            <strong>STAKEFRAME</strong>
            <small>CONTROLE SEU JOGO</small>
          </span>
        ) : (
          <span>STAKEFRAME</span>
        )}
      </a>
      <div className="product-topbar-spacer" />
      {centralSwitch}
      <BotUptime ownerId={ownerId} />
      {/* O cabecalho da skin e o unico visivel em todas as larguras (ela
          esconde .product-topbar a partir de 761px, e o CTA da sidebar saiu por
          decisao do dono): a acao principal mora aqui, com o mesmo estado
          desabilitado de antes. */}
      {brand !== 'bettrack' ? (
        <Button disabled={newBetDisabled} onClick={onNewBet}>
          + Nova aposta
        </Button>
      ) : null}
      <a className="product-topbar-profile" href="#profile" aria-label={`Perfil de ${displayName}`}>
        <span className="product-topbar-profile-name">
          {brand === 'bettrack' ? (
            <>
              <strong>{displayName.split(/\s+/)[0]}</strong>
              <small>CONTA</small>
            </>
          ) : (
            ownerName
          )}
        </span>
        <span className="product-topbar-avatar" aria-hidden="true">
          {initials}
        </span>
      </a>
      <button
        type="button"
        className="product-topbar-signout"
        aria-label={signingOut ? 'Saindo da conta' : 'Sair da conta'}
        title="Sair da conta"
        disabled={signingOut}
        onClick={onSignOut}
      >
        <NavGlyph icon="exit" size={18} />
      </button>
    </header>
  );
}

const sidebarGroups = [
  {
    links: [
      ['overview', 'Painel', 'overview'],
      ['bets', 'Apostas', 'bets'],
      ['calendar', 'Calendário', 'calendar'],
      ['finance', 'Banca', 'finance'],
      ['analytics', 'Análises', 'analytics'],
      ['settings', 'Configurações', 'settings'],
      ['telegram-bilhetes', 'Telegram · Bilhetes', 'telegram'],
    ],
  },
  {
    label: 'Polymarket',
    links: [
      ['pm-global', 'Ranking global', 'global'],
      ['pm-recommendations', 'Recomendações', 'trend'],
      ['pm-favorites', 'Favoritos', 'favorite'],
      ['pm-simulation', 'Simulação', 'simulation'],
    ],
  },
  {
    label: 'Bot Polymarket',
    links: [
      ['pm-bot-account', 'Conta Polymarket', 'wallet'],
      ['pm-bot-settings', 'Configuração', 'settings'],
      ['pm-bot-activate', 'Ativação', 'play'],
      ['pm-bot-results', 'Resultados', 'reports'],
      ['pm-telegram', 'Telegram', 'telegram'],
    ],
  },
] satisfies { label?: string; links: readonly [string, string, NavIcon][] }[];

export function BetTrackSidebar({
  page,
  mode,
  onChangeMode,
  disabled,
  onNewBet,
  mobileOpen = false,
  onNavigate,
}: {
  page: string;
  mode: SidebarMode;
  onChangeMode: (mode: SidebarMode) => void;
  disabled: boolean;
  onNewBet: () => void;
  mobileOpen?: boolean;
  onNavigate?: () => void;
}) {
  const activePage = page === 'new-bet' ? 'bets' : page;
  const [previewSuppressed, setPreviewSuppressed] = useState(false);
  return (
    <aside
      className={`product-sidebar bettrack-sidebar${mobileOpen ? ' is-mobile-open' : ''}${previewSuppressed ? ' is-preview-suppressed' : ''}`}
      aria-label="StakeFrame"
      onPointerLeave={() => setPreviewSuppressed(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPreviewSuppressed(false);
      }}
    >
      <nav aria-label="Main navigation">
        {sidebarGroups.map(({ label, links }) => (
          <section className="bettrack-nav-group" aria-label={label} key={label ?? 'StakeFrame'}>
            {label && <h2>{label}</h2>}
            {links.map(([id, title, icon]) => (
              <a
                href={`#${id}`}
                key={id}
                aria-label={title}
                aria-current={activePage === id ? 'page' : undefined}
                title={title}
                onClick={onNavigate}
              >
                <NavGlyph icon={icon} size={18} />
                <span className="bettrack-nav-label">{title}</span>
              </a>
            ))}
          </section>
        ))}
      </nav>
      <div className="bettrack-sidebar-actions">
        <button
          type="button"
          className="bettrack-sidebar-new"
          aria-label="Nova aposta"
          title="Nova aposta"
          disabled={disabled}
          onClick={() => {
            onNavigate?.();
            onNewBet();
          }}
        >
          <NavGlyph icon="actions" size={18} />
          <span className="bettrack-nav-label">Nova aposta</span>
        </button>
        <SidebarFooter
          mode={mode}
          onChange={(next) => {
            setPreviewSuppressed(next === 'hover');
            onChangeMode(next);
          }}
        />
      </div>
    </aside>
  );
}

/**
 * STK-F3-01 — o rodapé da sidebar com o controle de três modos.
 *
 * O botão abre um popover com os três modos, e o modo vigente é o mesmo que
 * `sidebarMetrics` aplica ao layout — uma única fonte para o que está
 * selecionado e para a geometria. O valor persiste por PRÓPRIO: quem escolhe
 * a sidebar recolhida espera a mesma coisa na próxima aba, e o modo é por
 * dispositivo (é uma preferência de tela, não de conta).
 *
 * O popover fecha por Escape, clique fora e devolve o foco ao botão — o
 * mesmo contrato do painel de colunas, e pelo mesmo motivo: é um controle
 * de preferência, não um diálogo, então o foco não fica preso e quem abriu
 * precisa conseguir sair com o teclado.
 */
const MODE_LABELS: Record<SidebarMode, string> = {
  expanded: 'Fixar expandida',
  collapsed: 'Fixar recolhida',
  hover: 'Expandir ao passar o cursor',
};

export function SidebarFooter({
  mode,
  onChange,
}: {
  mode: SidebarMode;
  onChange: (mode: SidebarMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [open]);

  const choose = (next: SidebarMode) => {
    writeSidebarMode(typeof window === 'undefined' ? null : window.localStorage, next);
    onChange(next);
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className="sidebar-bottom" ref={container}>
      <button
        type="button"
        className="sidebar-control"
        ref={trigger}
        aria-expanded={open}
        aria-controls="sidebar-control-popover"
        /* STK-F3-01: o rótulo VISÍVEL some quando o item fica com só o
           ícone (coluna de 56px), e o nome acessível do botão passa a vir
           do texto. Sem este `aria-label` explícito, o botão deixaria de ter
           nome — o leitor de tela anunciaria "botão" sem dizer o que ele
           controla. A regra vale para todo botão que vira só ícone. */
        aria-label="Controle da barra lateral"
        title="Controle da barra lateral"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="nav-icon">
          <NavGlyph icon="panel" size={18} />
        </span>
        <span className="bettrack-nav-label">Barra lateral</span>
      </button>
      {open ? (
        <div
          className="sidebar-control-popover"
          id="sidebar-control-popover"
          role="group"
          aria-label="Modo da barra lateral"
        >
          <p className="sidebar-control-title">Barra lateral</p>
          {SIDEBAR_MODES.map((value) => (
            <button
              key={value}
              type="button"
              className={
                value === mode ? 'sidebar-control-option is-active' : 'sidebar-control-option'
              }
              // O modo vigente é anunciado, não só pintado: sem isto o
              // popover seria três botões visualmente iguais para um
              // leitor de tela.
              aria-pressed={value === mode}
              onClick={() => choose(value)}
            >
              <span>{MODE_LABELS[value]}</span>
              <span className="sidebar-control-bullet" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
