import {
  apiErrorSchema,
  financeCommandSchema,
  commandResultSchema,
  importStatusResultSchema,
  importBookmakerResultSchema,
  importTipsterResultSchema,
  importOriginResultSchema,
  importEventResultSchema,
  importCreditsResultSchema,
  importConfirmResultSchema,
  cents,
  money,
  normalizeDecimalInput,
  type TicketKind,
  type FinanceCommand,
} from '@stakeframe/shared';
import { miniAppHeaders } from './miniapp-session.js';
import { displayDateInTimeZone, displayLocale, displayTimeZone } from './preferences.js';

export type CommandInput = FinanceCommand extends infer C
  ? C extends FinanceCommand
    ? Omit<C, 'expectedVersion'>
    : never
  : never;
export class ApiFailure extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
  }
}

/**
 * STK-F3-04 — um 401 só é SESSÃO EXPIRADA quando a rota É a sessão; de qualquer
 * outra rota ele é SUSPEITA, e quem confirma é o `/me`.
 *
 * O evento `stakeframe:session-expired` limpa o cache do produto inteiro
 * (`App.tsx` chama `removeQueries({ queryKey: ['product'] })`), e `ProductApp`
 * desmonta a árvore enquanto `/workspace` não volta. Tratar QUALQUER 401 como
 * sessão é exatamente esse efeito: uma rota de recurso que responde 401 — e
 * responde, por desenho, em produto sem o recurso liberado — derrubava a tela
 * de quem estava lendo as apostas, e o ciclo se repetia a cada nova consulta.
 *
 * R2: ausência de dado não vira ausência de tela. Um 401 de recurso é erro
 * LOCAL, do componente que pediu; um 401 de sessão é o produto inteiro saindo.
 *
 * A lista é curta, e é essa brevidade que a faz auditável: `/me` é a fonte de
 * identidade e é a única que pode derrubar tudo. As rotas de Telegram NÃO
 * entram — `/api/v1/telegram/session` responde 401 justamente para distinguir
 * "conta sem vínculo" de conta revogada, e essa distinção é orientacional:
 * tratá-la como sessão apagaria a tela em vez de mostrar o vínculo ausente.
 *
 * O 401 de `/me` continua chegando por `loadOwner` (`OwnerAccess.tsx`), que
 * NÃO usa `request()` e resolve a sessão por `owner.data === null` em
 * `App.tsx` — inclusive no Mini App, onde a sessão do navegador não vale. A
 * entrada abaixo existe para o comando autenticado, que passa por aqui.
 */
const SESSION_ROUTES = new Set(['/api/v1/me']);
export function isSessionRoute(url: string): boolean {
  const path = url.split('?')[0] ?? url;
  return SESSION_ROUTES.has(path);
}
export async function request<T>(
  url: string,
  schema: { parse: (value: unknown) => T },
  init: RequestInit = {},
  /**
   * STK-F3-01 — consultas DECORATIVAS marcam isto como verdadeiro para que o
   * 401 delas NÃO seja tratado como sessão expirada.
   *
   * O 401 global limpa o cache do produto inteiro (`App.tsx` escuta
   * `stakeframe:session-expired` e chama `removeQueries({ queryKey: ['product'] })`),
   * e essa leitura está correta para o resto do produto: se a sessão acabou,
   * a tela inteira tem que sair. Ela NÃO está correta para uma consulta de
   * enfeite — a badge de contagem da sidebar responde 401 em qualquer
   * produto sem o Polymarket liberado, e usar isso para derrubar a tela de
   * quem está lendo as apostas seria trocar um número faltando pela tela
   * inteira faltando.
   *
   * A consequência é a que R2 já exige: sem base, não se escreve número. A
   * badge simplesmente não aparece, e o destino de Favoritos continua
   * funcionando.
   */
  options: { decorative?: boolean } = {},
) {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(20_000),
      ...init,
      // STK-F2-12 — a sessão do Mini App (initData validado no servidor) entra
      // AQUI, e não em cada chamada: os componentes da web são reutilizados
      // sem alteração e não podem esquecer a credencial ao trocar de tela. O
      // header explícito do chamador continua valendo (a importação do G0-19
      // já passa o initData por parâmetro), então a ordem do spread é
      // intencional: vem DEPOIS de `...init` e o que a chamada nomeia vence.
      headers: { ...miniAppHeaders(), ...(init.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new ApiFailure(
      'Não foi possível confirmar o resultado. Verifique a operação antes de continuar.',
      0,
      'NETWORK_ERROR',
    );
  }
  if (!response.ok) {
    if (response.status === 401 && options.decorative !== true) {
      if (isSessionRoute(url)) window.dispatchEvent(new Event('stakeframe:session-expired'));
      // STK-F3-04 — um 401 de RECURSO não é prova de nada: a rota pode estar
      // bloqueada por produto (é assim que `/polymarket/favorites` e
      // `/import-batches` respondem). Derrubar a tela aqui apagaria a leitura de
      // quem está usando o produto, e o pedido voltaria, refazendo o ciclo
      // inteiro. Este evento NÃO derruba nada: ele pede a CONFIRMAÇÃO no
      // `/me`, que é a fonte de identidade. Se o `/me` responder 401 também, aí
      // sim a sessão acabou e o `App.tsx` trata pelo caminho que já existe.
      else window.dispatchEvent(new Event('stakeframe:session-suspected'));
    }
    let error;
    try {
      error = apiErrorSchema.safeParse(await response.json());
    } catch {
      error = null;
    }
    throw new ApiFailure(
      error?.success ? error.data.error.message : 'Não foi possível concluir a operação.',
      response.status,
      error?.success ? error.data.error.code : 'UNKNOWN',
    );
  }
  return schema.parse(await response.json());
}
type DraftResult = {
  version: number;
  freebetCleared: boolean;
  automaticPolicy: 'disabled' | 'absent' | 'invalid' | 'approved';
};
const draftResultSchema = {
  parse: (value: unknown): DraftResult => {
    const result = value as {
      version?: unknown;
      freebetCleared?: unknown;
      automaticPolicy?: unknown;
    } | null;
    const version = result?.version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
      throw new Error('Resposta inválida do servidor.');
    const policy = result?.automaticPolicy;
    return {
      version,
      freebetCleared: result?.freebetCleared === true,
      automaticPolicy:
        policy === 'approved' || policy === 'absent' || policy === 'invalid'
          ? policy
          : ('disabled' as const),
    };
  },
};
// STK-G0-19-R5 — edição canônica do rascunho (web com sessão; Mini App com o
// initData validado no servidor). A web nunca chama o Telegram diretamente.
export function patchImportDraft(
  id: string,
  body: {
    version: number;
    reason?: string;
    betOrigin?: 'real' | 'freebet' | 'hibrida' | null;
    freebetId?: string | null;
    eventAt?: string | null;
    bookmakerId?: string | null;
    tipsterId?: string | null;
    sport?: string | null;
    tournament?: string | null;
    country?: string | null;
    ticketKind?: TicketKind | null;
    stake?: string | null;
    odds?: string | null;
    selections?: { event: string | null; market: string | null; selection: string | null }[];
  },
  initData?: string,
) {
  return request(`/api/v1/imports/${id}`, draftResultSchema, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(initData ? { 'x-telegram-init-data': initData } : {}),
    },
    body: JSON.stringify(body),
  });
}
export function confirmImport(id: string, body: { version: number }, initData?: string) {
  const key = crypto.randomUUID();
  const send = () =>
    request(`/api/v1/imports/${id}/confirm`, importConfirmResultSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify(body),
    });
  return sendWithIdempotentRetry(send);
}
// STK-G0-19-R8 — ações canônicas por importação (rascunho OU aposta
// importada): casa, origem e data do evento por seleção.
export function applyImportBookmaker(
  id: string,
  body: { version: number; bookmakerId: string; freebetId?: string | null },
  initData?: string,
) {
  // R9 — chave NOVA por confirmação intencional; retry de transporte repete
  // uma única vez com a MESMA chave (replay legítimo, sem efeito duplicado).
  const key = crypto.randomUUID();
  const send = () =>
    request(`/api/v1/imports/${id}/bookmaker`, importBookmakerResultSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify(body),
    });
  return sendWithIdempotentRetry(send);
}
async function sendWithIdempotentRetry<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    // STK-G0-19-R10 — retry REAL de transporte: SOMENTE `ApiFailure` com
    // status 0 e código NETWORK_ERROR (a requisição pode ter sido aplicada e a
    // resposta perdida). Exatamente UMA repetição, reutilizando a MESMA chave
    // de idempotência e o mesmo corpo — o servidor devolve o recibo. Respostas
    // HTTP (4xx/5xx) nunca são repetidas automaticamente; a segunda falha
    // devolve o erro acionável original ao usuário.
    if (error instanceof ApiFailure && error.status === 0 && error.code === 'NETWORK_ERROR')
      return send();
    throw error;
  }
}
export function applyImportOrigin(
  id: string,
  body: { version: number; kind: 'real' | 'freebet' | 'hibrida'; freebetId?: string | null },
  initData?: string,
) {
  const key = crypto.randomUUID();
  const send = () =>
    request(`/api/v1/imports/${id}/origin`, importOriginResultSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify(body),
    });
  return sendWithIdempotentRetry(send);
}
export function applyImportEvent(
  id: string,
  body: { version: number; selectionId: string; eventAt: string | null },
  initData?: string,
) {
  const key = crypto.randomUUID();
  const send = () =>
    request(`/api/v1/imports/${id}/event`, importEventResultSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify(body),
    });
  return sendWithIdempotentRetry(send);
}
// STK-G0-20 B5 — troca de tipster canônica pelo Mini App/Web (cadastro ATIVO
// revalidado no servidor, com recibo idempotente).
export function applyImportTipster(
  id: string,
  body: { version: number; tipsterId: string },
  initData?: string,
) {
  const key = crypto.randomUUID();
  const send = () =>
    request(`/api/v1/imports/${id}/tipster`, importTipsterResultSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify(body),
    });
  return sendWithIdempotentRetry(send);
}
// R9 — créditos freebet válidos PARA A CASA DE DESTINO (filtro integral no
// servidor); o crédito já consumido nunca aparece.
export function getImportCredits(id: string, bookmakerId: string, initData?: string) {
  return request(
    `/api/v1/imports/${id}/credits?bookmakerId=${bookmakerId}`,
    importCreditsResultSchema,
    { headers: { ...(initData ? { 'x-telegram-init-data': initData } : {}) } },
  );
}
// STK-G0-19-R7 / STK-G0-20 B4/B5 — liquidação real pelo Mini App (seção
// "Alterar Status"): TODAS as transições do produto (Ganha, Perdida, Meio-
// Ganha, Meio-Perdida, Reembolsada, Pendente) mais o cashout (total/parcial,
// com o valor recebido informado pelo usuário) pelo comando canônico.
export function setImportStatus(
  id: string,
  body: {
    version: number;
    action:
      | 'win'
      | 'loss'
      | 'void'
      | 'half_win'
      | 'half_loss'
      | 'pending'
      | 'cashout'
      | 'partial_cashout';
    returnAmount?: string;
    closedPrincipal?: string;
  },
  initData?: string,
) {
  return request(`/api/v1/imports/${id}/status`, importStatusResultSchema, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(initData ? { 'x-telegram-init-data': initData } : {}),
    },
    body: JSON.stringify(body),
  });
}
export function sendCommand(command: FinanceCommand, key: string) {
  return request('/api/v1/commands', commandResultSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(financeCommandSchema.parse(command)),
  });
}
export function decimalInput(value: string) {
  // STK-UX-DADOS — a normalização pt-BR mora em `normalizeDecimalInput`
  // (packages/shared), agora a implementação única do produto. Aqui só o
  // caminho "tem valor e é válido", que os formulários já tratam como erro.
  const decimal = normalizeDecimalInput(value);
  if (decimal === null) throw new Error('Informe um valor válido.');
  return money(cents(decimal));
}
/**
 * A odd tem 4 casas (oddsSchema) e NÃO é dinheiro: por isso não passa por
 * `cents`/`money`. Antes o formulário fazia `odds.replace(',', '.')`, que
 * aceitava "1,80" mas transformava "1.500" (milhar pt-BR) em "1.500", uma odd
 * inválida sem aviso. Aqui a entrada é normalizada e validada, nunca remendada.
 */
export function decimalInputOdds(value: string) {
  const decimal = normalizeDecimalInput(value, 4);
  if (decimal === null) throw new Error('Informe uma odd válida.');
  return decimal;
}
export function localNow() {
  const date = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: displayTimeZone(),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  return `${displayDateInTimeZone(date)}T${parts}`;
}
export function localDateTime(value: string, timezone = displayTimeZone()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
}
export function localInstant(value: string, timezone = displayTimeZone()) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value))
    throw new Error('Informe uma data e hora válidas.');
  const normalized = value.length === 16 ? `${value}:00` : value;
  const [datePart, timePart] = normalized.split('T') as [string, string];
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = timePart.split(':').map(Number);
  const target = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const toLocalValue = (instant: Date) => {
    const parts = formatter.formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((item) => item.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
  };
  const matches = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = target + hours * 3_600_000;
    const parts = formatter.formatToParts(new Date(sample));
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((item) => item.type === type)?.value ?? 0);
    const localAsUtc = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
      part('second'),
    );
    const candidate = target - (localAsUtc - sample);
    if (toLocalValue(new Date(candidate)) === normalized) matches.add(candidate);
  }
  const candidates = [...matches];
  if (candidates.length !== 1)
    throw new Error(
      'Este horário é ambíguo ou não existiu na mudança de fuso. Confira o horário original.',
    );
  return new Date(candidates[0]!).toISOString();
}
export const dateLabel = (value: string) =>
  new Intl.DateTimeFormat(displayLocale(), {
    timeZone: displayTimeZone(),
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));
