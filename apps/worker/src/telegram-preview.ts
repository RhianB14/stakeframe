import { createHash } from 'node:crypto';
import {
  createFinanceService,
  createImportService,
  systemOrganizationContext,
  type Database,
  type OrganizationContext,
  type TelegramTicketService,
} from '@stakeframe/db';
import { createTelegramTicketService } from '@stakeframe/db';
// A fila libera o rascunho para revisão no Mini App e enfileira o resultado.
const IDLE_POLL_MS = 2_000;
const FAILURE_BACKOFF_MS = 5_000;

/** Chave idempotente determinística da decisão, por importação + versão. */
export const telegramPreviewDecisionKey = (inboxId: string, version: number) => {
  const digest = createHash('sha256')
    .update(`telegram:preview:${inboxId}:${version}`)
    .digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
};

export function createTelegramPreviewFlow(
  database: Database,
  tickets: TelegramTicketService = createTelegramTicketService(database),
) {
  const finance = createFinanceService(database);
  const imports = createImportService(database);

  /**
   * Drena UM bilhete por vez. Devolve `true` quando houve trabalho, para que o
   * chamador siga admitindo em vez de dormir.
   */
  async function drainOnce(context: OrganizationContext): Promise<boolean> {
    const inboxId = await tickets.admitNext(context);
    if (!inboxId) return false;
    try {
      // O preview é publicado a partir do rascunho JÁ extraído pela fila de OCR;
      // o worker não chama o modelo aqui. Se a extração ainda não existe, a
      // vaga volta e o bilhete espera a extração/retry explícito.
      const preview = await tickets.preview(context, inboxId);
      if (preview.state === 'pending' || preview.state === 'processing') {
        await tickets.releaseAdmission(context, inboxId);
        return false;
      }
      await tickets.publishPreview(context, inboxId);
      return true;
    } catch (error) {
      // Nenhum detalhe do bilhete sai daqui: só o nome do erro.
      await tickets.releaseAdmission(context, inboxId);
      console.warn(
        `TELEGRAM_TICKET_DRAIN_FAILED ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return false;
    }
  }

  /**
   * Confirmação pelo botão do preview.
   *
   * O botão Confirmar NÃO cria aposta sozinho: ele chama o MESMO
   * `confirmDraft` que o Mini App usa, que monta o comando `import.confirm` a
   * partir do rascunho canônico e o entrega ao serviço financeiro — que
   * revalida casa, origem, crédito, campos e duplicata no servidor. Se algo
   * faltar, a resposta é `incomplete` e o preview continua aberto para edição.
   */
  async function confirm(
    context: OrganizationContext,
    inboxId: string,
    version: number,
  ): Promise<
    | { state: 'confirmed'; betId: string; version: number }
    | { state: 'already' | 'discarded' | 'duplicate' | 'incomplete'; blockedReason?: string }
  > {
    const preview = await tickets.preview(context, inboxId);
    if (preview.state === 'imported') return { state: 'already' };
    if (preview.state === 'discarded') return { state: 'discarded' };
    if (preview.duplicate.detected)
      return { state: 'duplicate', blockedReason: 'DUPLICATE_REVIEW_REQUIRED' };
    if (!preview.stake || !preview.odds || preview.blockedReason)
      return { state: 'incomplete', blockedReason: preview.blockedReason ?? 'FIELDS_PENDING' };
    const settings = await finance.workspace(context);
    if (!settings.initialized) return { state: 'incomplete', blockedReason: 'NOT_INITIALIZED' };
    const applied = await imports.confirmDraft(
      context,
      inboxId,
      { version },
      'telegram:bot',
      telegramPreviewDecisionKey(inboxId, version),
    );
    return { state: 'confirmed', betId: applied.betId, version: applied.version };
  }

  /**
   * Descarte com ARQUIVO recuperável de 30 dias. Não apaga nada e não manda
   * "desfazer": o registro continua endereçável pela API durante a janela.
   */
  async function discard(
    context: OrganizationContext,
    inboxId: string,
  ): Promise<{ recoverableUntil: string }> {
    const preview = await tickets.preview(context, inboxId);
    if (preview.archive.archived) {
      // Já arquivado: o prazo vigente é o do arquivo vivo, sem segunda janela.
      return { recoverableUntil: preview.archive.recoverableUntil ?? new Date(0).toISOString() };
    }
    return tickets.archive(context, inboxId, 'discarded');
  }

  /**
   * Recuperação dentro da janela. Devolve o bilhete à fila — nunca cria uma
   * aposta por reenvio.
   */
  async function restore(context: OrganizationContext, archiveId: string) {
    return tickets.restore(context, archiveId);
  }

  return { drainOnce, confirm, discard, restore, preview: tickets.preview };
}

export type TelegramPreviewFlow = ReturnType<typeof createTelegramPreviewFlow>;
export { IDLE_POLL_MS as telegramPreviewIdleMs, FAILURE_BACKOFF_MS as telegramPreviewBackoffMs };
export { systemOrganizationContext };
