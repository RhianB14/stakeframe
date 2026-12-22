import type { QueryClient } from '@tanstack/react-query';

export function copySettingsHref(wallet: string) {
  return '#pm-bot-copy?wallet=' + encodeURIComponent(wallet);
}

export async function refreshFavoriteViews(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: ['polymarket', 'favorites'] }),
    client.invalidateQueries({ queryKey: ['polymarket', 'recommendations'] }),
    client.invalidateQueries({ queryKey: ['polymarket', 'recommendation-compare'] }),
    client.invalidateQueries({ queryKey: ['product', 'central', 'profiles'] }),
  ]);
}
