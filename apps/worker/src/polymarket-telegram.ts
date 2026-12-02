import { readSecret } from '@stakeframe/db';
import { validMiniAppUrl, type TelegramConfig } from './telegram.js';

export type PolymarketTelegramConfig = {
  token: string;
  chatId: number;
  recipientUserId: string;
  siteUrl: string;
};

export function readPolymarketTelegramConfig(
  env: NodeJS.ProcessEnv,
  ticketBot: TelegramConfig | null,
): PolymarketTelegramConfig | null {
  const enabled = env.POLYMARKET_TELEGRAM_ENABLED;
  if (enabled === undefined || enabled === 'false') return null;
  if (enabled !== 'true') throw new Error('POLYMARKET_TELEGRAM_CONFIGURATION_INVALID');
  const token = readSecret(env, 'POLYMARKET_TELEGRAM_BOT_TOKEN');
  const rawChat = readSecret(env, 'POLYMARKET_TELEGRAM_CHAT_ID');
  const recipientUserId = readSecret(env, 'POLYMARKET_TELEGRAM_RECIPIENT_USER_ID');
  const siteUrl = env.POLYMARKET_TELEGRAM_SITE_URL?.trim();
  const chatId = Number(rawChat);
  if (
    !token ||
    !/^\d{5,16}:[A-Za-z0-9_-]{30,80}$/.test(token) ||
    token.split(':')[0] === ticketBot?.token.split(':')[0] ||
    !rawChat ||
    !/^-?[1-9]\d{0,15}$/.test(rawChat) ||
    !Number.isSafeInteger(chatId) ||
    !recipientUserId?.trim() ||
    !siteUrl ||
    !validMiniAppUrl(siteUrl)
  )
    throw new Error('POLYMARKET_TELEGRAM_CONFIGURATION_INVALID');
  return { token, chatId, recipientUserId, siteUrl };
}
