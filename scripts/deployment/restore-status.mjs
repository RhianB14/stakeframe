import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, writeFile, chown, rename, unlink, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';

// Fixed host bind backs /status in the operations container. Recording a failed
// monthly run never depends on the deployment env file, image or Docker daemon.
const directory = '/var/lib/stakeframe/operations-status';
async function verifyDirectory() {
  const stat = await lstat(directory);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
  assert.equal(await realpath(directory), directory);
  assert.equal(stat.uid, 1000);
  assert.equal(stat.gid, 1000);
  assert.equal(stat.mode & 0o077, 0);
}
async function publish(name, report) {
  await verifyDirectory();
  const path = join(directory, `restore-${randomUUID()}.tmp`);
  let created = false;
  try {
    await writeFile(path, JSON.stringify(report) + '\n', { flag: 'wx', mode: 0o600 });
    created = true;
    await chown(path, 1000, 1000);
    await rename(path, join(directory, name));
    created = false;
  } finally {
    if (created) await unlink(path);
  }
}

export const publishRestoreStatus = (report) => publish('restore-latest.json', report);

// Read only bounded, regular status files. The host runner is privileged,
// whereas the daemon owns this directory.
async function readState(name) {
  const fd = await open(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const meta = await fd.stat();
    assert.ok(meta.isFile() && meta.uid === 1000 && meta.size <= 4096);
    const buf = Buffer.alloc(4097);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    assert.ok(bytesRead < buf.length);
    return JSON.parse(buf.toString('utf8', 0, bytesRead));
  } finally {
    await fd.close();
  }
}

// Use an already mirrored snapshot. Reserve no more than eight minutes
// beyond the next half-hour and leave a minute for teardown.
export function restoreWindow(backup, dual, now) {
  const slot = Math.floor(now / 1800000) * 1800000;
  const cutoff = Date.parse(backup?.cutoff);
  const finished = Date.parse(backup?.completedAt);
  const mirrored = Date.parse(dual?.sync?.at);
  if (
    backup?.version !== 1 ||
    backup.state !== 'ready' ||
    backup.retention !== true ||
    dual?.version !== 1 ||
    dual.sync?.state !== 'ready' ||
    !(slot <= cutoff && cutoff <= finished && finished <= mirrored && mirrored <= now) ||
    now - slot > 15 * 60000
  )
    return null;
  return { version: 1, cutoff: backup.cutoff, until: slot + 38 * 60000 };
}

export async function reserveRestoreWindow(signal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(46 * 60000)]);
  while (!limit.aborted) {
    await verifyDirectory();
    const [backup, dual] = await Promise.all(
      ['backup.json', 'backup-dual.json'].map((name) => readState(name).catch(() => null)),
    );
    const window = restoreWindow(backup, dual, Date.now());
    if (window) {
      await publish('restore-active.json', window);
      return window.until;
    }
    await delay(15000, undefined, { signal: limit }).catch((error) => {
      if (!limit.aborted) throw error;
    });
  }
  signal.throwIfAborted();
  throw new Error('RESTORE_WINDOW_UNAVAILABLE');
}
export const releaseRestoreWindow = () => publish('restore-active.json', { version: 1, until: 0 });
