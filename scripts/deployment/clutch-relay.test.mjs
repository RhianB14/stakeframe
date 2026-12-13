import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { clutchRelay } from './clutch-relay.mjs';

test('bootstraps wallets separately, retries the same sample and ignores duplicates and stale data', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'clutch-'));
  const module = join(directory, 'clutch-relay.mjs');
  const manifest = join(directory, 'smart.json');
  const snapshot = join(directory, 'alerts.json');
  t.after(async () => {
    for (const file of [module, manifest, snapshot])
      await unlink(file).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
    await rmdir(directory);
  });
  await copyFile(new URL('./clutch-relay.mjs', import.meta.url), module);
  const wallets = ['0x' + '1'.repeat(40)];
  await writeFile(manifest, JSON.stringify(wallets));
  const alerts = Array.from({ length: 9 }, (_, id) => ({ id: id + 1 }));
  const sampled = Date.now();
  await writeFile(snapshot, JSON.stringify({ sampled: sampled - 125000, alerts }));
  await clutchRelay(directory)(() => assert.fail('stale batch'), 'test');
  const relay = (await import(pathToFileURL(module).href)).clutchRelay(directory);
  await writeFile(snapshot, JSON.stringify({ sampled, alerts }));
  const batches = [];
  const request = async (route, token, batch) => {
    assert.equal(route, '/paper-trial/clutch');
    assert.equal(token, 'test');
    batches.push(batch);
    if (batches.length === 1) return { needsWallets: true, accepted: false };
    if (batches.length === 4) throw Error('test retry');
    return { accepted: true };
  };
  await assert.rejects(relay(request, 'test'), /test retry/);
  await relay(request, 'test');
  await relay(request, 'test');
  assert.deepEqual(batches[1], { alerts: [], sampled, wallets });
  assert.deepEqual(
    batches.map((b) => b.alerts.length),
    [8, 0, 8, 1, 8, 1],
  );
  assert.deepEqual(batches[2], batches[4]);
  assert.deepEqual(batches[3], batches[5]);
});
