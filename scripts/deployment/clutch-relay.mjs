import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// The observer has no bearer token. Only the executor can post a batch, and
// the user/organization are derived from its existing paper credential.
export function clutchRelay(directory) {
  let sampled = 0;
  return async function relay(request, token) {
    const snapshot = JSON.parse(await readFile(join(directory, 'alerts.json'), 'utf8'));
    if (
      !Number.isSafeInteger(snapshot.sampled) ||
      snapshot.sampled <= sampled ||
      Date.now() - snapshot.sampled > 120000 ||
      !Array.isArray(snapshot.alerts)
    )
      return;
    const post = (alerts, wallets) =>
      request('/paper-trial/clutch', token, {
        sampled: snapshot.sampled,
        alerts,
        ...(wallets && { wallets }),
      });
    for (let i = 0; i < Math.max(1, snapshot.alerts.length); i += 8) {
      const alerts = snapshot.alerts.slice(i, i + 8);
      let reply = await post(alerts);
      if (reply.needsWallets) {
        const wallets = JSON.parse(
          await readFile(new URL('./smart.json', import.meta.url), 'utf8'),
        );
        reply = await post([], wallets);
        if (reply.accepted && alerts.length) reply = await post(alerts);
      }
      if (!reply.accepted) return;
    }
    sampled = snapshot.sampled;
  };
}
