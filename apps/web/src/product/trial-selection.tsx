import {
  TRIAL_COMPARISON_CUT,
  type TrialSelection,
  type TrialValidation,
} from '@stakeframe/shared';
import { NavGlyph } from './nav-icons.js';
import { stamp } from './trial-model.js';
import './trial-selection.css';

const labels = {
  paused: 'Teste pausado',
  first: 'Primeiro dia de coleta',
  pending: 'Preparando a seleção',
  overdue: 'Seleção em atraso',
  late: 'Gravada com atraso',
  ready: 'Gravada no prazo',
};

export function DailySelection({
  selection,
  gaps,
  stale,
}: {
  selection?: TrialSelection | undefined;
  gaps: number;
  stale: boolean;
}) {
  if (!selection) return null;
  const { state, latest, checked } = selection;
  const incomplete = latest && (latest.current < 20 || latest.previous < 20);
  const warn = stale || state === 'overdue' || state === 'late' || incomplete;
  const today = state === 'late' || state === 'ready';
  const detail = stale
    ? 'Consulta desatualizada. Confira a saúde do bot.'
    : state === 'first'
      ? 'A primeira seleção será feita após a meia-noite de Brasília.'
      : state === 'pending'
        ? 'Aguardando a lista de hoje até 00h10 BRT.'
        : state === 'overdue'
          ? 'A lista de hoje ainda não foi gravada. O bot tentará novamente.'
          : state === 'late'
            ? 'A comparação começa no horário da gravação.'
            : state === 'paused'
              ? 'Sem nova seleção enquanto o teste estiver pausado.'
              : '';
  return (
    <section className="ts-selection" aria-label="Seleção diária">
      <span className="ts-icon">
        <NavGlyph icon="calendar" />
      </span>
      <div className="ts-copy">
        <div>
          <h3>Seleção diária</h3>
          <span className="ts-state" data-warn={!!warn} data-muted={!warn && !today}>
            {stale ? 'Sem atualização' : labels[state]}
          </span>
        </div>
        <p>
          {latest ? (
            <>
              {today ? '' : 'Última lista · '}
              {stamp(latest.captured, true)} BRT · Nota atual <b>{latest.current}/20</b> · Anterior{' '}
              <b>{latest.previous}/20</b>
            </>
          ) : (
            <>Consulta em {stamp(checked)} BRT</>
          )}
        </p>
        {(detail || incomplete || gaps > 0) && (
          <p role={state === 'overdue' ? 'alert' : undefined}>
            {detail} {incomplete ? 'Há menos de 20 elegíveis. ' : ''}
            {gaps > 0 ? gaps + ' lacunas acumuladas desde o início do teste.' : ''}
          </p>
        )}
      </div>
      {latest && (
        <a href={'#pm-bot-results?lab=validation&strategy=1&freeze=' + latest.date}>
          {today ? 'Comparar Top 20' : 'Ver última lista'} <span aria-hidden>→</span>
        </a>
      )}
    </section>
  );
}

export function StudyPlan({
  data,
  open,
  selected,
}: {
  data: TrialValidation;
  open: (date: string) => void;
  selected: boolean;
}) {
  const start = Date.parse(TRIAL_COMPARISON_CUT + 'T03:00:00Z');
  const available = data.dates.includes(TRIAL_COMPARISON_CUT);
  const rehearsal =
    data.now < start && data.dates[0] && data.dates[0] < TRIAL_COMPARISON_CUT
      ? data.dates[0]
      : null;
  if (data.now < start - 7 * 86400000 || data.now >= start + 12 * 86400000) return null;
  const caption = available
    ? selected
      ? 'Lista de 21/12 selecionada. A avaliação cobre sete dias a partir da gravação.'
      : 'Compare as duas classificações com as regras e os participantes de 21/12.'
    : data.now < start
      ? 'A seleção vai usar os resultados de 14 a 20/12. A avaliação começa quando as listas forem gravadas e dura sete dias.'
      : 'A lista de 21/12 ainda não está disponível. Outros dias ficam fora desta comparação.';
  return (
    <section className="ts-selection" aria-label="Comparação programada">
      <span className="ts-icon">
        <NavGlyph icon="ranking" />
      </span>
      <div className="ts-copy">
        <h3>Top 20 · 21 de dezembro</h3>
        <p>{caption}</p>
      </div>
      {rehearsal && (
        <button type="button" onClick={() => open(rehearsal)}>
          Ensaiar com a lista de {rehearsal.slice(8)}/{rehearsal.slice(5, 7)} →
        </button>
      )}
      {available && !selected && (
        <button type="button" onClick={() => open(TRIAL_COMPARISON_CUT)}>
          Comparar 21/12 →
        </button>
      )}
    </section>
  );
}
