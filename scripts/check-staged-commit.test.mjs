import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasSuccessfulStagingDeployment } from './check-staged-commit.mjs';

const sha = 'a'.repeat(40);
test('only a successful staging deployment of the exact commit qualifies', async () => {
  const run = (deployments, statuses) => hasSuccessfulStagingDeployment({
    repository: 'example/auth', sha, token: 'synthetic',
    fetcher: async url => Response.json(url.includes('/statuses?') ? statuses : deployments),
  });
  assert.equal(await run([{ id: 1, sha, environment: 'auth-staging' }], [{ state: 'success' }]), true);
  assert.equal(await run([{ id: 1, sha: 'b'.repeat(40), environment: 'auth-staging' }], [{ state: 'success' }]), false);
  assert.equal(await run([{ id: 1, sha, environment: 'production' }], [{ state: 'success' }]), false);
  assert.equal(await run([{ id: 1, sha, environment: 'auth-staging' }], [{ state: 'failure' }]), false);
  assert.equal(await run([], []), false);
});

test('metadata errors fail closed', async () => {
  await assert.rejects(hasSuccessfulStagingDeployment({
    repository: 'example/auth', sha, token: 'synthetic', fetcher: async () => new Response(null, { status: 403 }),
  }));
});
