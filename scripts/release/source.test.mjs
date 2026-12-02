import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPushCi, validateSource, requiredChecks } from './source.mjs';

const sha = 'a'.repeat(40);
const branch = { commit: { sha } };
const run = {
  id: 123,
  head_sha: sha,
  head_branch: 'main',
  event: 'push',
  path: '.github/workflows/ci.yml',
  status: 'completed',
  conclusion: 'success',
};
const jobs = requiredChecks.map((name) => ({ name, status: 'completed', conclusion: 'success' }));
const expectedChecks = [
  'format-check',
  'check-static',
  'integration-check',
  'browser-check',
  'browser-arm64-check',
  'rehearsal-check',
  'arm64-images-check',
  'network-security-simulation',
  'recovery-check',
  'promotion-check',
];

test('binds a candidate to current main and all ten successful jobs in its push CI', () => {
  assert.deepEqual(requiredChecks, expectedChecks);
  assert.equal(validateSource(sha, branch, [run], jobs).ciRunId, 123);
  assert.throws(() => validateSource('b'.repeat(40), branch, [run], jobs));
  for (const change of [
    { event: 'pull_request' },
    { path: '.github/workflows/other.yml' },
    { head_sha: 'b'.repeat(40) },
    { conclusion: 'failure' },
    { status: 'in_progress' },
  ])
    assert.throws(() => validateSource(sha, branch, [{ ...run, ...change }], jobs));
});

test('refuses missing, skipped, duplicate and unsuccessful architecture evidence', () => {
  assert.throws(() => validateSource(sha, branch, [], jobs));
  assert.throws(() => validateSource(sha, branch, [run], jobs.slice(1)));
  assert.throws(() => validateSource(sha, branch, [run], [...jobs.slice(1), jobs[1]]));
  for (const conclusion of ['skipped', 'failure', null])
    assert.throws(() =>
      validateSource(
        sha,
        branch,
        [run],
        jobs.map((job) => (job.name === 'browser-arm64-check' ? { ...job, conclusion } : job)),
      ),
    );
});

test('finds the exact CI run through commit checks when the workflow index is empty', async () => {
  const details = 'https://github.com/RhianB14/stakeframe/actions/runs/123/job/456';
  const check = { name: 'format-check', app: { slug: 'github-actions' }, details_url: details };
  const lookup = (checks) => async (path) => {
    if (path.startsWith('actions/workflows/')) return { workflow_runs: [] };
    if (path === `commits/${sha}/check-runs?filter=all&per_page=100`) return { check_runs: checks };
    assert.equal(path, 'actions/runs/123');
    return run;
  };
  const found = await findPushCi(lookup([check]), sha);
  assert.equal(validateSource(sha, branch, found, jobs).ciRunId, 123);
  await assert.rejects(findPushCi(lookup([{ ...check, app: { slug: 'other-app' } }]), sha));
  await assert.rejects(
    findPushCi(lookup([check, { ...check, details_url: details.replace('/123/', '/124/') }]), sha),
  );
});
