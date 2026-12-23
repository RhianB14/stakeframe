import type { MouseEvent } from 'react';

const origins = {
  '#pm-recommendations': 'Recomendações',
  '#pm-favorites': 'Favoritos',
  '#central/tipsters': 'Minha carteira',
  '#pm-global': 'Ranking global',
} as const;
type Origin = keyof typeof origins;
function known(value: unknown): value is Origin {
  return typeof value === 'string' && Object.hasOwn(origins, value);
}

// Attribute the return link to this history entry only. Ctrl-click, a new
// browser tab and deep links should not reuse another page's navigation.
export function rememberProfileOrigin(event: MouseEvent<HTMLAnchorElement>) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.currentTarget.target
  )
    return;
  const origin = location.hash.split('?')[0];
  const target = event.currentTarget.hash;
  if (!known(origin) || target === location.hash) return;
  window.addEventListener(
    'hashchange',
    () => {
      if (location.hash !== target) return;
      try {
        history.replaceState({ ...history.state, publicTipster: { target, origin } }, '');
      } catch {
        // Native links still work in restricted browsers.
      }
    },
    { once: true, capture: true },
  );
}

export function profileOrigin(wallet: string) {
  const entry = history.state?.publicTipster;
  const origin =
    entry?.target === location.hash && known(entry.origin)
      ? (entry.origin as Origin)
      : '#pm-global';
  return {
    title: origins[origin],
    href:
      origin === '#central/tipsters' ? origin + '?wallet=' + encodeURIComponent(wallet) : origin,
  };
}
