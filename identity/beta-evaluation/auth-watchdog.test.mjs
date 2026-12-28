import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAuthWatchdog } from './auth-watchdog.mjs';
import worker from './auth-watchdog-worker.mjs';
import { checkWatchdogSchedule } from '../../scripts/check-auth-watchdog-schedule.mjs';

const cron = '11 * * * *';

test('watchdog has no public route and only the intended service binding', async () => {
  const config = JSON.parse(await readFile(new URL('../../wrangler.auth-watchdog.json', import.meta.url), 'utf8'));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  assert.deepEqual(config.services, [{ binding: 'AUTH', service: 'raymond-gray-auth' }]);
  assert.deepEqual(config.triggers.crons, [cron]);
  assert.equal(config.observability.issues.enabled, true);
  assert.equal(config.observability.logs.enabled, false);
  assert.equal(worker.fetch, undefined);
});

test('scheduled health checks use only anonymous fixed Auth endpoints', async () => {
  const paths = [];
  const env = { AUTH: { fetch: async request => {
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.has('authorization'), false);
    assert.equal(request.headers.has('cookie'), false);
    const path = new URL(request.url).pathname;
    paths.push(path);
    if (path.endsWith('/readiness')) return new Response(null);
    if (path.endsWith('/get-session')) return Response.json(null);
    return Response.json({ issuer: 'https://auth.raymond-gray.org/api/auth', authorization_endpoint: 'https://auth.raymond-gray.org/authorize', token_endpoint: 'https://auth.raymond-gray.org/token' });
  } } };
  await worker.scheduled({ cron }, env);
  assert.deepEqual(paths, ['/api/auth/managed/readiness', '/api/auth/get-session', '/api/auth/.well-known/openid-configuration']);
  await assert.rejects(worker.scheduled({ cron: 'unexpected' }, env), /Unexpected Auth watchdog schedule/);
  assert.equal(paths.length, 3);
});

test('failure exposes only a fixed error to Cloudflare Issues', async () => {
  const watchdog = createAuthWatchdog({ health: async () => { throw new Error('private upstream data'); } });
  await assert.rejects(watchdog.scheduled({ cron }, {}), { message: 'Protected Auth watchdog health check failed.' });
});


test('schedule readback rejects missing or unexpected triggers', async () => {
  const config = { accountId: 'a'.repeat(32), token: 'synthetic' };
  const response = schedules => Response.json({ success: true, result: { schedules } });
  await checkWatchdogSchedule({ ...config, fetcher: async () => response([{ cron }]) });
  await assert.rejects(checkWatchdogSchedule({ ...config, fetcher: async () => response([]) }));
  await assert.rejects(checkWatchdogSchedule({ ...config, fetcher: async () => response([{ cron }, { cron: 'other' }]) }));
  await assert.rejects(checkWatchdogSchedule({ ...config, fetcher: async () => new Response(null, { status: 403 }) }));
});
