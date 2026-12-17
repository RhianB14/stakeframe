import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  TRIAL_PAGE_SIZE,
  trialScheduleResultSchema,
  type TrialQuery,
  type TrialReport,
  type TrialScheduleEdit,
} from '@stakeframe/shared';
import { request } from './api.js';
import { shortTipster } from './polymarket-paper-engine.js';
import { type Entry, numberBR, stamp, trialRead } from './trial-model.js';
import './trial-schedule-review.css';

type Counts = NonNullable<TrialReport['scheduleCounts']>;
type State = NonNullable<TrialQuery['review']>;
const labels: Record<State, string> = {
  conflict: 'Dados divergentes',
  pending: 'A confirmar',
  unavailable: 'Consulta indisponível',
  flexible: 'Sem horário fixo',
};
const states = Object.keys(labels) as State[];
const notes: Record<State, string> = {
  conflict: 'Os dados do contrato divergem. Confira a fonte antes de preencher.',
  pending: 'A Polymarket ainda não confirmou o início. O bot verifica novamente em segundo plano.',
  unavailable: 'A última consulta falhou. O bot tentará novamente.',
  flexible:
    'Esses mercados podem ficar sem horário fixo. Só preencha se houver um início confirmado.',
};

type Props = { owner: string; wallet: string; category: string; counts: Counts };
function ManualTime({
  entry,
  busy,
  onSave,
}: {
  entry: Entry;
  busy: boolean;
  onSave: (time: string) => void;
}) {
  const [value, change] = useState('');
  return (
    <form
      className="tr-time-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (value && !busy) onSave(value + ':00-03:00');
      }}
    >
      <label>
        Início do evento · Brasília
        <input
          required
          type="datetime-local"
          min="2000-01-01T00:00"
          max="2099-12-31T23:59"
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <button type="submit" disabled={!value || busy}>
        Salvar horário
      </button>
      <small>
        {value
          ? 'O resultado ficará em ' + value.slice(0, 10).split('-').reverse().join('/') + '. '
          : 'Use o horário confirmado na fonte. '}
        A correção vale apenas para a entrada de {shortTipster(entry.name)}.
      </small>
    </form>
  );
}

function ReviewList({ owner, wallet, category, counts, kind }: { kind: State } & Props) {
  const [page, go] = useState(1);
  const [editing, edit] = useState('');
  const [notice, notify] = useState('');
  const cache = useQueryClient();
  const qs: TrialQuery = {
    calendar: '1',
    review: kind,
    page,
    ...(wallet ? { wallet } : {}),
    ...(category ? { category } : {}),
    ...(counts.period.length === 7 ? { month: counts.period } : { day: counts.period }),
  };
  const { data, isFetching, isError, refetch } = useQuery(trialRead(owner, qs));
  const save = useMutation({
    mutationFn: (body: TrialScheduleEdit) =>
      request('/api/v1/polymarket/paper-trial/schedule', trialScheduleResultSchema, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onMutate: () => notify(''),
    onSuccess: async ({ result }) => {
      if (result === 'saved' || result === 'stale') edit('');
      notify(
        {
          saved: 'Horário salvo. O calendário foi recalculado.',
          queued: 'Consulta solicitada. O bot vai conferir o contrato no próximo lote.',
          paused: 'A consulta automática exige o teste ativo.',
          stale: 'A entrada já mudou. Confira a lista atualizada.',
        }[result],
      );
      await cache.invalidateQueries({ queryKey: ['polymarket', 'paper-trial', owner] });
    },
    onError: () =>
      notify('Não foi possível confirmar a alteração. Atualize a lista antes de tentar novamente.'),
  });
  const total = data?.matched ?? counts[kind];
  const pages = Math.max(1, Math.ceil(total / TRIAL_PAGE_SIZE));
  const busy = save.isPending;
  function move(next: number) {
    edit('');
    notify('');
    go(next);
  }
  return (
    <div className="tr-time-list">
      <small>{notes[kind]}</small>
      {notice && <p role="status">{notice}</p>}
      {isError ? (
        <p role="alert">
          Falha ao consultar as pendências.{' '}
          <button onClick={() => void refetch()}>Tentar novamente</button>
        </p>
      ) : !data ? (
        <p role="status">Buscando entradas…</p>
      ) : data.latest.length === 0 ? (
        <p role="status">Nenhuma pendência nesta página.</p>
      ) : (
        data.latest.map((r) => {
          const key = [r.wallet, r.token, r.at].join(':');
          const waiting = (r.scheduleRequested ?? 0) > (r.scheduleChecked ?? 0);
          const disabled = busy || !r.wallet || !r.token || !data.started;
          const correct = (correction: string) => {
            if (!disabled)
              save.mutate({
                wallet: r.wallet!,
                token: r.token!,
                at: r.at,
                started: data.started!,
                correction,
              });
          };
          return (
            <article key={key}>
              <div>
                <strong>
                  {r.market} · {r.side}
                </strong>
                <small>
                  {shortTipster(r.name)} · {r.category} · Entrada {stamp(r.at)}
                </small>
                {r.scheduleChecked && <small>Última consulta {stamp(r.scheduleChecked)}</small>}
              </div>
              <div className="tr-time-actions">
                <button
                  type="button"
                  disabled={disabled || waiting}
                  onClick={() => correct('refresh')}
                >
                  {waiting ? 'Na fila' : 'Reconsultar'}
                </button>
                <button
                  type="button"
                  aria-expanded={editing === key}
                  disabled={disabled}
                  onClick={() => edit(editing === key ? '' : key)}
                >
                  {editing === key ? 'Cancelar' : 'Informar horário'}
                </button>
              </div>
              {editing === key && <ManualTime entry={r} busy={busy} onSave={correct} />}
            </article>
          );
        })
      )}
      <footer>
        <span>
          {numberBR(total)} {total === 1 ? 'entrada' : 'entradas'} · Página {page} de {pages}
        </span>
        {page > 1 && (
          <button
            type="button"
            disabled={busy || isFetching}
            onClick={() => move(Math.min(pages, page - 1))}
          >
            Anterior
          </button>
        )}
        {page < pages && (
          <button type="button" disabled={busy || isFetching} onClick={() => move(page + 1)}>
            Próxima
          </button>
        )}
      </footer>
    </div>
  );
}

export function ScheduleReview(props: Props) {
  const { counts } = props;
  const [kind, select] = useState<State>();
  const total = states.reduce((n, k) => n + counts[k], 0);
  return (
    <section className="e9-schedule" aria-label="Horários dos eventos">
      <strong>Horários {counts.period.length === 7 ? 'do mês' : 'do dia'}</strong>
      <span>
        Confirmados <b>{numberBR(counts.confirmed)}</b>
      </span>
      {states.map(
        (k) =>
          (counts[k] > 0 || k === kind || k === 'pending' || k === 'flexible') && (
            <button
              key={k}
              type="button"
              className="tr-time-filter"
              aria-expanded={kind === k}
              disabled={!counts[k] && kind !== k}
              onClick={() => select(kind === k ? undefined : k)}
            >
              {labels[k]} <b>{numberBR(counts[k])}</b>
            </button>
          ),
      )}
      {!!total && (
        <small>
          Selecione uma situação para revisar as entradas. Sem horário confirmado, vale a data da
          entrada. Quando a Polymarket informar o início, o resultado passa para o dia do evento.
        </small>
      )}
      {kind && <ReviewList key={kind} {...props} kind={kind} />}
    </section>
  );
}
