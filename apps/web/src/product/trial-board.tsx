import { DailySelection } from './trial-selection.js';
import { memo, lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TRIAL_PAGE_SIZE, type TrialQuery, type TrialReport } from '@stakeframe/shared';
import { Badge } from './central-ui.js';
import { shortTipster, odds, type defaults } from './polymarket-paper-engine.js';
import { Entries } from './trial-entries.js';
import { Ranking, Pager, RankingPreview } from './trial-ranking.js';
import { CalendarTrial, Decisions, TrialSection } from './trial-sections.js';
import { ExitEstimate, TrialSummary } from './trial-summary.js';
import {
  cash,
  count,
  downloadTable,
  emptyStat,
  groups,
  linkTo,
  numberBR,
  stamp,
  summarize,
  trialRead,
} from './trial-model.js';
import { TrialNavigation, useTrialField, returnToTrial } from './trial-navigation.js';
import { TrialAuditBar, TrialOperations } from './trial-insights.js';
import { calendarTotals } from './trial-checks.js';
import { dateOf } from './central-model.js';
import './trial.css';
import './trial-insights.css';
import { ClutchTrial } from './clutch-trial.js';

const RankedProfiles = memo(Ranking);
const Specialties = lazy(() => import('./trial-specialties.js'));
const ValidationBoard = lazy(() => import('./trial-validation.js'));
const TrialHealth = lazy(() => import('./trial-health.js'));
const TrialCapital = lazy(() => import('./trial-capital.js'));
const Opportunities = lazy(() => import('./trial-opportunities.js'));
const TrialCompare = lazy(() => import('./trial-compare.js'));
const TrialLaboratory = lazy(() =>
  import('./trial-lab.js').then(({ TrialLaboratory }) => ({ default: TrialLaboratory })),
);

const WalletImpact = lazy(() =>
  import('./trial-lab.js').then(({ WalletImpact }) => ({ default: WalletImpact })),
);

function current() {
  const params = new URLSearchParams(location.hash.split('?')[1]);
  const wallet = params.get('tipster')?.toLowerCase() ?? '';
  const category = params.get('categoria') ?? '';
  return {
    wallet: /^0x[0-9a-f]{40}$/.test(wallet) ? wallet : '',
    category: category.length <= 100 ? category : '',
  };
}
type Tab =
  'ranking' | 'all' | 'queue' | 'closed' | 'open' | 'signals' | 'skipped' | 'entered' | 'repeat';
function linkedView() {
  const lab = new URLSearchParams(location.hash.split('?')[1]).get('lab');
  if (lab === 'specialties') return 'specialties';
  if (lab === 'capital') return 'capital';
  if (lab === 'opportunities') return 'opportunities';
  return lab === 'health'
    ? 'health'
    : lab === 'validation'
      ? 'validation'
      : lab
        ? 'lab'
        : 'regular';
}
function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
export function TrialBoard(props: Parameters<typeof Board>[0]) {
  // Each explicit laboratory link starts its own set of filters. The same
  // history entry can still restore its filters on return from a profile.
  const scope = useSyncExternalStore(subscribe, () =>
    linkedView() === 'regular' ? current().wallet : location.hash,
  );
  const [visit, reopen] = useState(0);
  useEffect(() => {
    const reset = () => reopen((n) => n + 1);
    window.addEventListener('stakeframe:reopen-lab', reset);
    return () => window.removeEventListener('stakeframe:reopen-lab', reset);
  }, []);
  return (
    <TrialNavigation
      key={JSON.stringify([props.owner, scope, props.section, visit])}
      owner={props.owner}
    >
      <Board {...props} />
    </TrialNavigation>
  );
}
function Board({
  owner,
  settings,
  active,
  section = 'Resultados',
}: {
  owner: string;
  settings: typeof defaults;
  active: boolean;
  section?: string;
}) {
  const [lab, showLab] = useTrialField<
    | 'regular'
    | 'clutch'
    | 'lab'
    | 'validation'
    | 'health'
    | 'specialties'
    | 'capital'
    | 'opportunities'
  >('lab', () => linkedView());
  const [scope, setScope] = useState(current);
  const { wallet, category } = scope;
  const [impact, compare] = useState('');
  const canCompare =
    !wallet &&
    [
      'Painel',
      'Resultados',
      'Análises',
      'Banca',
      'Exposição',
      'Conciliação',
      'Ranking interno',
      'Origens',
      'Atividade do bot',
      'Acompanhar',
      'Decisões',
    ].includes(section);
  const toggle = canCompare && (
    <div className="tr-tabs" role="group" aria-label="Área de teste">
      <button
        type="button"
        aria-pressed={lab === 'regular'}
        onClick={() => {
          showLab('regular');
          if (location.hash.includes('lab=')) location.hash = '#pm-bot-results';
        }}
      >
        Por tipster
      </button>
      <button type="button" aria-pressed={lab === 'capital'} onClick={() => showLab('capital')}>
        Bancas virtuais
      </button>
      <button
        type="button"
        aria-pressed={lab === 'opportunities'}
        onClick={() => showLab('opportunities')}
      >
        Oportunidades
      </button>
      <button
        type="button"
        aria-pressed={lab === 'specialties'}
        onClick={() => showLab('specialties')}
      >
        Especialidades
      </button>
      <button type="button" aria-pressed={lab === 'clutch'} onClick={() => showLab('clutch')}>
        Estratégias CLUTCH
      </button>
      <button
        type="button"
        aria-pressed={lab === 'validation'}
        onClick={() => showLab('validation')}
      >
        Validação
      </button>
      <button type="button" aria-pressed={lab === 'lab'} onClick={() => showLab('lab')}>
        Laboratório
      </button>
      <button type="button" aria-pressed={lab === 'health'} onClick={() => showLab('health')}>
        Saúde do bot
      </button>
    </div>
  );
  const calendar = section === 'Calendário';
  const initial: Tab =
    section === 'Acompanhar'
      ? 'open'
      : section === 'Decisões'
        ? 'signals'
        : section === 'Conciliação'
          ? 'closed'
          : calendar || section === 'Apostas' || section === 'Bilhetes' || section === 'Lançamentos'
            ? 'all'
            : 'ranking';
  const [tab, setTab] = useTrialField<Tab>('tab', wallet ? 'all' : initial);
  const [day, selectDay] = useTrialField('day', '');
  const [chosenMonth, changeMonth] = useTrialField('month', '');
  const [term, search] = useTrialField(
    'term',
    () => new URLSearchParams(location.hash.split('?')[1]).get('q')?.slice(0, 120) ?? '',
  );
  const [keyword, apply] = useState(term.trim());
  useEffect(() => {
    if (term.trim() === keyword) return;
    const timer = setTimeout(() => {
      apply(term.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [term, keyword]);
  const auditing = ['signals', 'skipped', 'repeat', 'entered'].includes(tab);
  const [page, setPage] = useTrialField('page', 1);
  const ledger = useRef<HTMLElement>(null);
  function inspect(next: Tab) {
    setTab(next);
    search('');
    apply('');
    setPage(1);
    ledger.current?.focus({ preventScroll: true });
    ledger.current?.scrollIntoView({ block: 'start' });
  }
  const [time, setTime] = useState(Date.now);
  const month = day.slice(0, 7) || chosenMonth || dateOf(time).slice(0, 7);
  useEffect(() => {
    function changed() {
      const next = current();
      if (next.wallet) showLab('regular');
      else if (linkedView() !== 'regular') showLab(linkedView());
      if (next.wallet !== wallet) window.scrollTo({ top: 0 });
      setScope(next);
      setPage(1);
    }
    const id = setInterval(() => setTime(Date.now()), 15000);
    window.addEventListener('hashchange', changed);
    return () => {
      clearInterval(id);
      window.removeEventListener('hashchange', changed);
    };
  }, [wallet]);
  const [preview, setPreview] = useState<{ scope: string; report: TrialReport }>();
  const query: TrialQuery = {};
  if (tab === 'ranking' && !wallet) query.ranking = 'start';
  if (wallet) query.wallet = wallet;
  if (category) query.category = category;
  if (tab !== 'ranking' && tab !== 'all') query.stage = tab;
  if (page > 1) query.page = page;
  if (calendar || section === 'Conciliação' || section === 'Painel') query.calendar = '1';
  if (calendar) {
    if (day) query.day = day;
    else query.month = month;
  }
  if (tab !== 'ranking' && keyword) query.search = keyword;
  const previewKey = JSON.stringify([owner, section, query]);
  const { data, error, refetch, isFetching, isPlaceholderData } = useQuery({
    ...trialRead(owner, query, active, (report) => {
      setPreview({ scope: previewKey, report });
      return () => setPreview((current) => (current?.report === report ? undefined : current));
    }),
    enabled: lab === 'regular' || !canCompare,
    placeholderData: (previous, source) => {
      if (!source || source.queryKey[2] !== owner) return;
      const previousScope = new URLSearchParams(String(source.queryKey[3]));
      if (
        ['wallet', 'category', 'calendar'].every(
          (key) => (previousScope.get(key) ?? '') === (query[key as keyof TrialQuery] ?? ''),
        )
      )
        return previous;
    },
  });
  function choose(value: string) {
    const h = location.hash.split('?')[0] || '#central/painel';
    const url = linkTo(wallet, value);
    const target = h + (url.includes('?') ? '?' + url.split('?')[1] : '');
    const origin = history.state?.trialOrigin;
    // A profile filter belongs to this visit. Back must return to the source list.
    if (wallet && origin?.owner === owner && origin.target === location.hash) {
      history.replaceState({ ...history.state, trialOrigin: { owner, target } }, '', target);
    } else {
      location.hash = target;
    }
    // Commit the scope in this click. Otherwise the old search can accept
    // input before hashchange remounts the ranking for the new category.
    setScope(current());
    setPage(1);
  }
  if (lab === 'specialties' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Carregando especialidades…</p>}>
          <Specialties owner={owner} />
        </Suspense>
      </div>
    );
  if (lab === 'opportunities' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Carregando oportunidades…</p>}>
          <Opportunities owner={owner} initial={category} />
        </Suspense>
      </div>
    );
  if (lab === 'capital' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Consultando bancas virtuais…</p>}>
          <TrialCapital key={owner} owner={owner} />
        </Suspense>
      </div>
    );
  if (lab === 'health' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Carregando diagnóstico…</p>}>
          <TrialHealth owner={owner} />
        </Suspense>
      </div>
    );
  if (lab === 'validation' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Carregando validação…</p>}>
          <ValidationBoard
            key={owner + location.hash}
            owner={owner}
            active={active}
            initial={category}
            initialTab={
              section === 'Análises' || section === 'Conciliação'
                ? 1
                : section === 'Ranking interno'
                  ? 2
                  : 0
            }
          />
        </Suspense>
      </div>
    );
  if (lab === 'lab' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <Suspense fallback={<p role="status">Carregando o laboratório…</p>}>
          <TrialLaboratory key={owner} owner={owner} active={active} initial={category} />
        </Suspense>
      </div>
    );
  if (lab === 'clutch' && canCompare)
    return (
      <div className="tr-view">
        {toggle}
        <ClutchTrial
          key={owner}
          active={active}
          owner={owner}
          capital={settings.paperCapital}
          stake={settings.stake}
        />
      </div>
    );
  if (!data && !error && isFetching && preview?.scope === previewKey)
    return (
      <div className="tr-view">
        {toggle}
        <RankingPreview report={preview.report} category={category} />
      </div>
    );
  if (!data)
    return (
      <div className="tr-view">
        {toggle}
        <div className="tr-blank" role="status">
          {error
            ? 'Não foi possível carregar o relatório do teste. A coleta pode continuar em segundo plano.'
            : 'Consultando a simulação…'}
          {error && (
            <button type="button" disabled={isFetching} onClick={() => void refetch()}>
              Tentar novamente
            </button>
          )}
        </div>
      </div>
    );
  const member = wallet ? data.members?.find((m) => m.wallet === wallet) : undefined;
  if (wallet && !member)
    return (
      <div className="tr-view tr-blank">
        Este perfil não está no teste atual. <a href={linkTo('', '')}>Voltar ao ranking</a>
      </div>
    );
  const capital = settings.paperCapital;
  const profile = member
    ? (data.results.find((r) => r.wallet === wallet) ?? {
        ...emptyStat(),
        wallet,
        name: member.name,
        cash: capital,
      })
    : undefined;
  const fresh = !error && data.seen && time - Date.parse(data.seen) < 120000;
  const stats = summarize(data.results);
  const tabs: [Tab, string, number][] = [
    ['all', 'Entradas', count(stats)],
    ['open', 'Abertas', stats.open],
    ['closed', 'Encerradas', stats.closed],
    ['queue', 'Em avaliação', data.queued],
  ];
  const decisions = data.decisions;
  if ((wallet || section === 'Decisões') && decisions) {
    tabs.push(
      [
        'signals',
        'Sinais vistos',
        decisions.entered + decisions.queued + decisions.skipped + decisions.repeat,
      ],
      ['skipped', 'Não executadas', decisions.skipped],
      ['repeat', 'Repetições', decisions.repeat],
    );
  } else if (section === 'Decisões') tabs.push(['signals', 'Sinais vistos', 0]);
  if (calendar) {
    tabs.splice(3);
    {
      const { entries, closed } = calendarTotals(data, day || month);
      tabs[0]![2] = entries;
      tabs[1]![2] = entries - closed;
      tabs[2]![2] = closed;
    }
  }
  if (!wallet && !calendar && section !== 'Decisões')
    tabs.unshift(['ranking', 'Tipsters', data.results.filter((r) => count(r) > 0).length]);
  const categories = [
    ...new Set([
      ...(data.categories ?? []).map((c) => c.category),
      ...(data.signalCategories ?? []),
    ]),
  ];
  const total = data.matched ?? tabs.find(([key]) => key === tab)?.[2] ?? 0;
  const caption = member
    ? shortTipster(member.name)
    : section === 'Resultados'
      ? 'Teste por tipster'
      : section + ' · Teste';
  function exportPage() {
    if (!data) return;
    if (auditing)
      return downloadTable('teste-sinais-pagina-' + page, [
        [
          'Carteira',
          'Categoria',
          'Mercado',
          'Seleção',
          'Sinal UTC',
          'Odd do sinal',
          'Odd de entrada',
          'Situação',
          'Motivo',
          'Coleta UTC',
          'Tentativas',
          'Início da espera por liquidez UTC',
          'ID do sinal',
          'ID seleção',
          'Falha inicial de consulta',
          'Primeira falha UTC',
          'Reconsultas de dados',
          'Próxima consulta UTC',
          'Ciclo pretendido',
          'Encerramento anterior UTC',
        ],
        ...(data.signals ?? []).map((s) => [
          s.wallet,
          s.category,
          s.market,
          s.side,
          new Date(s.signal).toISOString(),
          1 / s.price,
          s.odd,
          s.stage,
          s.reason ?? '',
          s.seen ? new Date(s.seen).toISOString() : '',
          s.attempts,
          s.queuedAt ? new Date(s.queuedAt).toISOString() : '',
          s.id,
          "'" + s.token,
          s.dataRetry?.reason ?? '',
          s.dataRetry ? new Date(s.dataRetry.firstAt).toISOString() : '',
          s.dataRetry?.retries ?? '',
          s.dataRetry?.nextAt ? new Date(s.dataRetry.nextAt).toISOString() : '',
          s.cycle ?? (s.stage === 'repeat' ? '' : 1),
          s.previousSettled ? new Date(s.previousSettled).toISOString() : '',
        ]),
      ]);
    downloadTable('teste-entradas-pagina-' + page, [
      [
        'Tipster',
        'Carteira',
        'Categoria',
        'Mercado',
        'Seleção',
        'Evento UTC',
        'Sinal UTC',
        'Entrada UTC',
        'Tempo em segundos',
        'Odd sinal',
        'Odd de entrada',
        'Valor USD',
        'Taxa de entrada USD',
        'Taxa de saída USD',
        'Retorno bruto USD',
        'Líquido USD',
        'Encerramento UTC',
        'Saída',
        'Coleta UTC',
        'Tentativas',
        'Custo extra com taxa por cota em centavos',
        'ID seleção',
        'Ciclo',
        'Encerramento anterior UTC',
      ],
      ...data.latest.map((r) => [
        r.name,
        r.wallet,
        r.category,
        r.market,
        r.side,
        r.start && Number.isFinite(Date.parse(r.start)) ? new Date(r.start).toISOString() : '',
        r.signal ? new Date(r.signal).toISOString() : '',
        new Date(r.at).toISOString(),
        r.signal ? (r.at - r.signal) / 1000 : null,
        r.price ? 1 / r.price : null,
        r.odd,
        r.stake,
        r.entryFee,
        (r.fees ?? r.entryFee) - r.entryFee,
        r.received,
        r.pnl,
        r.settled ? new Date(r.settled).toISOString() : '',
        r.reason ?? 'Em aberto',
        r.lab ? new Date(r.lab.seen).toISOString() : '',
        r.lab?.attempts,
        r.price ? 100 * ((r.stake + r.entryFee) / (r.stake * r.odd) - r.price) : null,
        r.token ? "'" + r.token : '',
        r.cycle ?? 1,
        r.previousSettled ? new Date(r.previousSettled).toISOString() : '',
      ]),
    ]);
  }
  return (
    <div className="tr-view">
      {toggle}
      {member && (
        <a className="tr-back" href={linkTo('', category)} onClick={(e) => returnToTrial(e, owner)}>
          ← Teste por tipster
        </a>
      )}
      <div className="tr-header">
        <div className="tr-id">
          {member && <Badge name={member.name} />}
          <div>
            <div className="tr-title">
              <h2 title={member?.name}>{caption}</h2>
              <span role="status" className={'tr-status ' + (active && fresh ? 'up' : '')}>
                {!active
                  ? 'Pausado'
                  : error
                    ? 'Dados desatualizados'
                    : fresh
                      ? 'Monitorando'
                      : 'Aguardando coleta'}
              </span>
            </div>
            {member ? (
              <small>
                {wallet} · {member.groups.map((g) => groups[g] ?? g).join(' · ')}{' '}
                <a href={'#/polymarket/tipster/' + wallet}>Perfil público ↗</a>
              </small>
            ) : (
              <small>
                Dinheiro virtual · {cash(capital)} por carteira
                {data.started ? ' · Desde ' + stamp(Date.parse(data.started)) : ''}
              </small>
            )}
          </div>
        </div>
        <div className="tr-control">
          <label>
            Categoria
            <select
              aria-label="Categoria do teste"
              value={category}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Todas as categorias</option>
              {category && !categories.includes(category) && (
                <option value={category}>{category}</option>
              )}
              {categories
                .sort((a, b) => a.localeCompare(b, 'pt-BR'))
                .map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            className="tr-reload"
            onClick={() => void refetch()}
            disabled={isFetching}
            title="Atualizar relatório"
            aria-label="Atualizar relatório"
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M20 4v6h-6M4 20v-6h6M20 10a8 8 0 0 0-14-3m-2 7a8 8 0 0 0 14 3" />
            </svg>
          </button>
        </div>
      </div>
      {(error || data.gaps > 0 || (active && !fresh)) && (
        <div role="alert" className="tr-alert">
          {error
            ? data.seen
              ? 'Atualização indisponível. Exibindo dados do ciclo de ' +
                stamp(Date.parse(data.seen), true) +
                ' BRT. '
              : 'Atualização indisponível. Exibindo a última consulta. '
            : active && !fresh
              ? 'Sem confirmação recente da coleta. '
              : ''}
          {data.gaps > 0 &&
            numberBR(data.gaps) +
              ' lacunas detectadas desde o início. ' +
              (data.coverage
                ? numberBR(data.coverage.repaired) +
                  ' recuperadas · ' +
                  numberBR(data.coverage.pending) +
                  ' em espera. '
                : '') +
              'Os resultados podem ser parciais.'}{' '}
          <a href="#pm-bot-results?lab=health">Ver saúde do bot →</a>
        </div>
      )}
      {!wallet && section === 'Painel' && (
        <DailySelection
          selection={data.selection}
          gaps={data.gaps}
          stale={!!error || (active && !fresh)}
        />
      )}
      <TrialAuditBar
        report={data}
        stats={stats}
        category={category}
        error={!!error}
        time={time}
        active={active}
      />
      {member && data.coverage && (
        <section className="tr-valuation" aria-label="Cobertura do tipster">
          <div className="tr-line">
            <h3>Cobertura do tipster</h3>
            <small>
              Desde {stamp(data.coverage.since, true)} BRT · {category || 'Todas as categorias'}
            </small>
          </div>
          {member.recovery ? (
            <>
              <strong className="tr-late">
                Revisar amostra · {numberBR(member.recovery.signals)} sinais recuperados
              </strong>
              <p>
                {numberBR(member.recovery.entered)} com entrada · {numberBR(member.recovery.queued)}{' '}
                em fila · {numberBR(member.recovery.skipped)} descartados ·{' '}
                {numberBR(member.recovery.repeated)} repetidos
              </p>
              <small>
                A leitura tardia pode mudar o preço ou impedir a entrada. Confira os sinais na
                auditoria.
              </small>
            </>
          ) : (
            <small>
              Nenhum sinal deste recorte precisou de releitura entre os registros disponíveis.
            </small>
          )}
          {data.gaps > data.coverage.repaired && (
            <p>
              Há períodos sem cobertura confirmada na coleta geral. Não é possível saber quais
              perfis enviaram sinais nesses períodos.
            </p>
          )}
        </section>
      )}
      {!member && section === 'Atividade do bot' && (
        <TrialOperations data={data} stats={stats} inspect={inspect} />
      )}
      {member && (
        <Suspense fallback={null}>
          <TrialCompare
            key={JSON.stringify([owner, wallet, query.day, query.month, data.started])}
            owner={owner}
            wallet={wallet}
            category={category}
            started={data.started}
            day={query.day}
            month={query.month}
          />
        </Suspense>
      )}
      {member && (
        <Suspense fallback={<p role="status">Carregando auditoria…</p>}>
          <Opportunities key={wallet + category} owner={owner} wallet={wallet} initial={category} />
        </Suspense>
      )}
      {member &&
        (impact === wallet ? (
          <>
            <button type="button" onClick={() => compare('')}>
              Ocultar comparação
            </button>
            <Suspense fallback={<p role="status">Carregando comparação…</p>}>
              <WalletImpact
                key={owner + wallet + category}
                owner={owner}
                wallet={wallet}
                category={category}
              />
            </Suspense>
          </>
        ) : (
          <button type="button" onClick={() => compare(wallet)}>
            Comparar a banca com e sem este tipster
          </button>
        ))}
      {!member && (
        <TrialSection
          section={section}
          data={data}
          stats={stats}
          capital={capital}
          category={category}
          choose={choose}
        />
      )}
      {calendar && (
        <CalendarTrial
          owner={owner}
          wallet={wallet}
          category={category}
          unit={settings.stake}
          data={data}
          value={day}
          month={month}
          change={changeMonth}
          set={(v) => {
            selectDay(v);
            setPage(1);
          }}
        />
      )}
      {!member && section === 'Banca' && (
        <ExitEstimate report={data} stats={stats} inspect={inspect} />
      )}
      {!member && section === 'Ranking interno' && (
        <div className="tr-line">
          <h3>Comparar tipsters</h3>
          <button type="button" onClick={() => showLab('validation')}>
            Ver nota, risco e desempenho após a seleção →
          </button>
        </div>
      )}
      {(member || ['Painel', 'Resultados', 'Análises'].includes(section)) && (
        <TrialSummary
          breakdown={!!member || section !== 'Análises'}
          report={data}
          stats={stats}
          profile={profile}
          category={category}
          capital={capital}
          choose={choose}
          inspect={inspect}
        />
      )}
      <div className="tr-line tr-meta">
        <small>
          Último ciclo {data.seen ? stamp(Date.parse(data.seen), true) + ' BRT' : 'a confirmar'} ·{' '}
          {cash(settings.stake)} por entrada · Odds {odds.format(settings.minOdd)} a{' '}
          {odds.format(settings.maxOdd)} · Queda máx. {odds.format(settings.maxOddDrop)}
        </small>
        {category && (
          <button type="button" onClick={() => choose('')}>
            Limpar categoria ×
          </button>
        )}
      </div>
      <section className="tr-data" ref={ledger} tabIndex={-1} aria-label="Detalhamento do teste">
        <div className="tr-line tr-data-title">
          <h3>
            {member
              ? 'Histórico individual'
              : calendar && day
                ? 'Entradas de ' + day.split('-').reverse().join('/')
                : calendar
                  ? 'Entradas de ' + month.split('-').reverse().join('/')
                  : section === 'Decisões'
                    ? 'Histórico de decisões'
                    : 'Desempenho desde o início'}
          </h3>
          {tab !== 'ranking' &&
            tab !== 'queue' &&
            (auditing ? (data.signals?.length ?? 0) : data.latest.length) > 0 && (
              <button type="button" disabled={isPlaceholderData} onClick={exportPage}>
                ↓ CSV da página
              </button>
            )}
        </div>
        {member && decisions && (
          <div className="tr-line tr-note">
            <small>
              {numberBR(decisions.entered + decisions.skipped + decisions.queued)} sinais únicos na
              faixa de odds · {numberBR(decisions.entered)} simulados · {decisions.queued} em
              avaliação · {numberBR(decisions.skipped)} não executados
            </small>
            <small>{decisions.repeat} compras repetidas</small>
          </div>
        )}
        <div role="group" aria-label="Visualização do teste" className="tr-tabs">
          {tabs.map(([id, label, n]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => {
                setPage(1);
                setTab(id);
              }}
            >
              {label} <b>{numberBR(n)}</b>
            </button>
          ))}
        </div>
        {tab === 'ranking' ? (
          <RankedProfiles key={category} report={data} category={category} capital={capital} />
        ) : (
          <>
            <div className="tr-line tr-note">
              <input
                type="search"
                placeholder={
                  auditing ? 'Mercado, seleção, motivo ou carteira' : 'Mercado, seleção ou tipster'
                }
                value={term}
                maxLength={120}
                aria-label="Pesquisar nas entradas"
                onChange={(e) => search(e.target.value)}
              />
              <small>
                {isPlaceholderData ? 'Atualizando…' : numberBR(total) + ' registros'}{' '}
                {day ? '· ' + day.split('-').reverse().join('/') : ''} · Horário de Brasília
                {keyword && ' · A busca filtra apenas a lista abaixo.'}
              </small>
            </div>
            {isPlaceholderData ? (
              <div className="tr-blank" role="status">
                Carregando página…
              </div>
            ) : auditing ? (
              <Decisions data={data} category={category} />
            ) : (
              <Entries
                report={data}
                waiting={tab === 'queue'}
                individual={!!profile}
                category={category}
              />
            )}
            {!isPlaceholderData && (
              <Pager page={page} pages={Math.ceil(total / TRIAL_PAGE_SIZE)} select={setPage} />
            )}
          </>
        )}
      </section>
      <small>
        Simulação independente por carteira. A curva acompanha o encerramento. O calendário segue o
        dia do evento em Brasília. Poucas apostas encerradas ainda não permitem avaliar a
        consistência de um tipster.
      </small>
    </div>
  );
}
