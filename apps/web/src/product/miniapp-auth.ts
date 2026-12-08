declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData?: string;
        ready?: () => void;
        close?: () => void;
        /** STK-F2-12: o Mini App ocupa a tela inteira do Telegram. */
        expand?: () => void;
        HapticFeedback?: {
          notificationOccurred?: (type: 'success' | 'warning' | 'error') => void;
        };
      };
    };
  }
}

export function telegramInitDataFromHash(hash: string): string {
  try {
    const queryStart = hash.indexOf('?');
    const parameters = queryStart < 0 ? hash.replace(/^#/, '') : hash.slice(queryStart + 1);
    return new URLSearchParams(parameters).get('tgWebAppData')?.trim() ?? '';
  } catch {
    return '';
  }
}

/**
 * Telegram injects WebApp.initData in the official client. The hash fallback
 * makes the Mini App resilient while the Telegram bridge script is still
 * loading and covers Web Telegram's tgWebAppData handoff without exposing it
 * in the URL sent to the API.
 */
export function readTelegramInitData(): string {
  const sdkValue = window.Telegram?.WebApp?.initData?.trim() ?? '';
  return sdkValue || telegramInitDataFromHash(window.location.hash);
}

export function loadTelegramSdk(): HTMLScriptElement {
  const existing = document.querySelector<HTMLScriptElement>(
    'script[data-stakeframe-telegram-webapp="true"]',
  );
  if (existing) return existing;
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.async = true;
  script.dataset.stakeframeTelegramWebapp = 'true';
  document.head.appendChild(script);
  return script;
}
