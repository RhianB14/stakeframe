import { DailySelection } from './trial-selection.js';
import { useQuery } from '@tanstack/react-query';
import type { TrialReport } from '@stakeframe/shared';
import { numberBR as n, trialRead, stamp } from './trial-model.js';
import './trial-lab.css';
import { DeliveryBatches } from './trial-deliveries.js';

type Status = NonNullable<TrialReport['health']>;
type Sample = Status['incidents'][number];
const names: Record<string, string> = {
  entry: 'Entradas',
  hourly: 'Resumo da hora',
  daily: 'Fechamento diário',
  pending: 'Pendente',
  sending: 'Em envio',
  sent: 'Enviado',
  failed: 'Falhou',
  unconfirmed: 'Sem confirmação',
  running: 'Em andamento',
  overdue: 'Atrasado',
  ready: 'Em dia',
};
function issue(p: Sample) {
  const reason = {
    ok: '',
    feed: 'Falha na API de sinais',
    pagination: 'Limite de páginas',
    cursor: 'Leitura anterior há mais de 15 min',
    both: 'Leitura atrasada e limite de páginas',
    timeout: 'Tempo esgotado',
    processing: 'Falha no processamento',
  };
  return [
    reason[p.outcome],
    p.metadata ? 'Falha nos mercados' : '',
    p.books ? 'Livro indisponível' : '',
    p.report ? 'Falha ao preparar relatório' : '',
    p.recoveryFailed ? 'Falha na releitura' : '',
    p.unresolved ? 'Releitura inconclusiva' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
const elapsed = (ms: number | null) =>
  ms === null
    ? '—'
    : ms < 1000
      ? n(Math.max(0, Math.round(ms))) + ' ms'
      : ms < 60000
        ? n(Math.round(ms / 100) / 10) + ' s'
        : n(Math.floor(ms / 60000)) + ' min';
const time = (at: number | null) => (at ? stamp(at, true) + ' BRT' : '—');

function Meter({ title, value }: { title: string; value: number | null }) {
  return (
    <div className="th-meter">
      <span>{title}</span>
      <strong>{value === null ? 'Sem leitura' : n(Math.round(value * 10) / 10) + '%'}</strong>
      {value !== null && (
        <meter aria-label={title} value={value} high={85} max={100} optimum={45} />
      )}
    </div>
  );
}

export default function TrialHealth({ owner }: { owner: string }) {
  const { data, error, refetch, isFetching, dataUpdatedAt } = useQuery({
    ...trialRead(owner, { health: '1' }),
    refetchInterval: 15000,
    staleTime: 5000,
    retry: 1,
  });
  const h = data?.health;
  if (!h || !data)
    return (
      <section className="lab-card" role="status">
        <h2>Saúde do bot</h2>
        {error
          ? 'Não foi possível consultar a sessão.'
          : isFetching
            ? 'Lendo o último ciclo…'
            : 'Não há sessão de teste nesta conta.'}
        <button type="button" disabled={isFetching} onClick={() => void refetch()}>
          Tentar novamente
        </button>
      </section>
    );
  const { recent: r, hour, last, infrastructure: infra } = h;
  const seen = data.seen ? Date.parse(data.seen) : null;
  const stale = !!error || Date.now() - dataUpdatedAt > 45000;
  const late = h.now - (seen ?? Date.parse(data.started ?? '')) > 90000;
  const feedLate = h.feed !== null && h.now - h.feed > 90000;
  const coverage = data.coverage;
  const prior = coverage
    ? Math.max(0, data.gaps - coverage.pending - coverage.repaired - coverage.unresolved)
    : 0;
  const problem = last ? issue(last) : '';
  const missingPulse = !!last && h.now - last.at > 90000;
  const critical = stale || late || feedLate || missingPulse || !!problem;
  const status = stale
    ? 'Leitura desatualizada'
    : !h.active
      ? 'Teste pausado'
      : late
        ? 'Ciclo atrasado'
        : (missingPulse ? 'Diagnóstico atrasado' : problem) ||
          (feedLate
            ? 'Fonte atrasada'
            : !seen
              ? 'Aguardando o primeiro ciclo'
              : !last
                ? 'Aguardando diagnóstico'
                : !r.signals
                  ? 'Coleta ativa · sem sinais recentes'
                  : !r.entries
                    ? 'Coleta ativa · sem entradas recentes'
                    : 'Coleta ativa');
  const unknown = h.batches
    ? h.batches
        .flatMap((b) => b.items)
        .filter((p) => p.state === 'failed' || (p.state === 'unconfirmed' && p.reviewed === null))
        .length
    : h.delivery
        .filter((m) => m.state === 'unconfirmed' || m.state === 'failed')
        .reduce((v, m) => v + m.count, 0);
  const failures = hour.failed + hour.partial;
  const offline = !h.active || !last || h.now - last.at > 90000;
  const load = offline ? null : infra;
  const alert =
    load?.backup === 'failed' ||
    load?.backup === 'overdue' ||
    (load?.disk ?? 0) >= 85 ||
    (load?.ram ?? 0) >= 90 ||
    (load?.cpu ?? 0) >= 95;
  return (
    <div className="lab-layout th-view">
      <div className="tr-header">
        <div>
          <h2>Saúde do bot</h2>
          <small>
            Modo Teste · {n(data.total)} carteiras · {time(h.now)}
          </small>
        </div>
        <button
          type="button"
          className="th-refresh"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          {isFetching ? 'Atualizando…' : 'Atualizar'}
        </button>
      </div>
      <DailySelection selection={data.selection} gaps={data.gaps} stale={stale || late} />
      <section className="lab-card th-banner" aria-label="Estado da coleta">
        <div>
          <strong
            className={
              stale || (h.active && critical) ? 'th-warn' : !h.active || !last ? '' : 'th-good'
            }
            role="status"
          >
            {status}
          </strong>
          <small>
            {stale
              ? 'Exibindo a última leitura disponível.'
              : !h.active
                ? 'Os valores correspondem à última sessão.'
                : late
                  ? 'Sem confirmação há mais de 90 segundos. Consulte as ocorrências.'
                  : missingPulse
                    ? 'O bot concluiu ciclos, mas as medições estão atrasadas.'
                    : problem
                      ? 'O serviço tenta novamente no próximo ciclo.'
                      : feedLate
                        ? 'A última negociação observada na fonte tem mais de 90 segundos.'
                        : 'Consulta automática a cada 15 segundos enquanto esta tela estiver aberta.'}
          </small>
        </div>
        <div>
          <small>Último ciclo concluído</small>
          <b>{time(seen)}</b>
        </div>
        <div>
          <small>Último negócio na fonte</small>
          <b>{time(h.feed)}</b>
        </div>
      </section>
      <div className="lab-figures">
        <div>
          <small>Sinais · 5 min</small>
          <strong>{n(r.signals)}</strong>
          <small>
            {n(r.skipped)} descartados · {n(r.repeated)} repetidos
          </small>
        </div>
        <div>
          <small>Entradas · 5 min</small>
          <strong>{n(r.entries)}</strong>
          <small>
            Do sinal à entrada · mediana {elapsed(r.median)} · P95 {elapsed(r.p95)}
          </small>
        </div>
        <div>
          <small>Fila de liquidez</small>
          <strong>{n(r.queue)}</strong>
          <small>{r.oldest ? 'Mais antigo há ' + elapsed(h.now - r.oldest) : 'Sem espera'}</small>
        </div>
        <div>
          <small>Com preço de saída · 5 min</small>
          <strong>{r.open ? n(Math.round((1000 * r.priced) / r.open) / 10) + '%' : '—'}</strong>
          <small>
            {n(r.priced)} de {n(r.open)} abertas
          </small>
        </div>
      </div>
      {coverage && (
        <section className="lab-card th-recovery" aria-label="Cobertura da coleta">
          <div className="lab-line">
            <h3>Recuperação de sinais</h3>
            <small>Desde {time(coverage.since)}</small>
          </div>
          <div className="th-coverage">
            <div>
              <span>Na fila</span>
              <strong className={coverage.pending ? 'th-warn' : ''}>{n(coverage.pending)}</strong>
              <small>
                {coverage.oldest
                  ? 'Mais antiga há ' + elapsed(h.now - coverage.oldest)
                  : 'Sem espera'}
              </small>
            </div>
            <div>
              <span>Janelas recuperadas</span>
              <strong>{n(coverage.repaired)}</strong>
              <small>
                {coverage.lastRepair
                  ? 'Última em ' + time(coverage.lastRepair)
                  : 'Nenhuma releitura concluída'}
              </small>
            </div>
            <div>
              <span>Sem recuperação</span>
              <strong className={coverage.unresolved ? 'th-warn' : ''}>
                {n(coverage.unresolved)}
              </strong>
              <small>
                {coverage.lastLoss
                  ? 'Última em ' + time(coverage.lastLoss)
                  : 'Nenhuma janela abandonada'}
              </small>
            </div>
          </div>
          <small>
            {prior > 0 && n(prior) + ' lacunas anteriores sem rastreamento. '}A releitura recupera o
            histórico. Entradas só podem ser simuladas com oferta atual e prazo válido.
          </small>
          {h.recoveryDay && (
            <div className="tr-line tr-note">
              <small>
                <b>
                  {h.now - h.recoveryDay.from >= 86400000
                    ? 'Últimas 24 h'
                    : 'Desde ' + time(h.recoveryDay.from)}
                </b>
                {h.recoveryDay.cycles ? (
                  <>
                    {' · '}
                    {n(h.recoveryDay.cycles)} ciclos · {n(h.recoveryDay.incomplete)} incompletos ·{' '}
                    {n(h.recoveryDay.failed)} com falha
                    <br />
                    {n(h.recoveryDay.repaired)} janelas recuperadas no período ·{' '}
                    {n(h.recoveryDay.unresolved)} sem recuperação · {n(h.recoveryDay.retries)}{' '}
                    falhas de releitura
                  </>
                ) : (
                  ' · Aguardando o primeiro ciclo registrado.'
                )}
              </small>
            </div>
          )}
          {coverage.lastFailure && (
            <small>Última falha de releitura em {time(coverage.lastFailure)}</small>
          )}
        </section>
      )}
      <div className="lab-split">
        <section className="lab-card">
          <h3>Coleta · última hora</h3>
          <small>
            {h.observedSince
              ? 'Medição desde ' + time(h.observedSince)
              : 'Sem amostras nesse intervalo.'}
          </small>
          {hour.cycles > 0 && (
            <>
              <div className="lab-line">
                <b>{n(hour.cycles - failures)} ciclos completos</b>
                <span>{n(hour.cycles)} observados</span>
              </div>
              <div className="th-bar" aria-hidden="true">
                <i style={{ width: 100 - (100 * failures) / hour.cycles + '%' }} />
                <i style={{ width: (100 * hour.partial) / hour.cycles + '%' }} />
              </div>
              <div className="lab-line">
                <span>Parciais · falhas</span>
                <b>
                  {n(hour.partial)} · {n(hour.failed)}
                </b>
              </div>
              <div className="lab-line">
                <span>Janela excedida · limite de páginas</span>
                <b>
                  {n(hour.cursors)} · {n(hour.pagination)}
                </b>
              </div>
              <div className="lab-line">
                <span>Falhas de API · sinais / mercados / livros</span>
                <b>
                  {hour.feeds} / {hour.metadata} / {hour.books}
                </b>
              </div>
              <div className="lab-line">
                <span>Duração · mediana / P95</span>
                <b>
                  {elapsed(hour.median)} / {elapsed(hour.p95)}
                </b>
              </div>
            </>
          )}
          <small>
            {n(data.gaps)} janelas inicialmente incompletas desde o início da sessão. Um ciclo pode
            ter duas causas. A contagem não indica quantas apostas foram perdidas.
          </small>
        </section>
        <section className="lab-card">
          <h3>Recursos da VPS</h3>
          {alert && (
            <strong className="th-warn" role="status">
              Verificar recursos ou backup
            </strong>
          )}
          <Meter title="CPU" value={load?.cpu ?? null} />
          <Meter title="Memória em uso" value={load?.ram ?? null} />
          <Meter title="Disco em uso" value={load?.disk ?? null} />
          <div className="lab-line">
            <span>Backup</span>
            <b>{load?.backup ? names[load.backup] : 'Sem leitura'}</b>
          </div>
          <div className="lab-line">
            <span>P95 sem backup · {hour.normalCount} ciclos</span>
            <b>{elapsed(hour.normal)}</b>
          </div>
          <div className="lab-line">
            <span>P95 durante backup · {hour.duringCount} ciclos</span>
            <b>{elapsed(hour.during)}</b>
          </div>
          <small>
            Leitura do servidor pelo coletor. O P95 é o tempo em que 95% dos ciclos terminaram.
            Comparação da última hora.
          </small>
        </section>
      </div>
      <section className="lab-card">
        <h3>Ocorrências da coleta · 24 horas</h3>
        {h.incidents.length === 0 ? (
          <small>Nenhuma ocorrência nas medições disponíveis.</small>
        ) : (
          h.incidents.map((p) => (
            <div key={p.at} className="th-incident">
              <small>{stamp(p.at, true)}</small>
              <b>
                {[issue(p), p.repaired ? 'Releitura concluída' : ''].filter(Boolean).join(' · ')}
              </b>
              <span>
                {p.pages} pág. · {elapsed(p.ms)}
              </span>
            </div>
          ))
        )}
        <small>
          Até 12 ocorrências recentes. A causa das janelas anteriores à instalação do diagnóstico é
          desconhecida.
        </small>
      </section>
      <section className="lab-card">
        <h3>Telegram · 24 horas</h3>
        {!!hour.reports && (
          <b className="th-warn">Falhas ao preparar relatórios na última hora · {hour.reports}</b>
        )}
        {!!unknown && (
          <b className="th-warn">
            {unknown === 1 ? '1 parte para conferir.' : n(unknown) + ' partes para conferir.'} Uma
            mensagem sem confirmação pode ter chegado. O bot não repete envios incertos.
          </b>
        )}
        {h.delivery.map((m) => (
          <div className="lab-line" key={m.kind + m.state}>
            <span>
              {names[m.kind]} · {names[m.state] ?? m.state}
              <small>Última janela · {stamp(m.latest)}</small>
            </span>
            <strong>{m.count}</strong>
          </div>
        ))}
        {!h.delivery.length && <small>Sem mensagens registradas no período.</small>}
        {!!h.batches?.length && <DeliveryBatches batches={h.batches} />}
        {!h.batches?.length && !!h.windows.length && (
          <details>
            <summary>Conferir janelas e partes</summary>
            <small>Até 16 partes, com falhas e entregas incertas primeiro.</small>
            {h.windows.map((m) => (
              <div className="lab-line" key={m.kind + m.at + '-' + m.part}>
                <span>
                  {stamp(m.at)} · {names[m.kind]} · parte {m.part}
                </span>
                <b>{names[m.state] ?? m.state}</b>
              </div>
            ))}
          </details>
        )}
      </section>
    </div>
  );
}
