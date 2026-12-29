import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { createCloudflareWorker } from './cloudflare-worker.mjs';

test('managed limits isolate clients across Worker instances without throttling unrelated OIDC traffic', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55467 });
  let pool, started = false;
  try {
    await db.exec('create table "managedIdentitySchemaMigration" (version integer primary key); insert into "managedIdentitySchemaMigration" values (6)');
    await db.exec(await readFile(new URL('./migrations/007_durable_auth_rate_limit.sql', import.meta.url), 'utf8'));
    await socket.start(); started = true;
    pool = new pg.Pool({ connectionString: 'postgresql://synthetic:synthetic@127.0.0.1:55467/identity_evaluation', max: 1 });
    const origin = 'https://auth.raymond-gray.org';
    const make = () => createCloudflareWorker({ createService: () => ({
      origin, pool, digestKey: 'synthetic-digest-key-0123456789012345678901234567890123456789',
      auth: { handler: async () => new Response('provider') }, close: async () => {},
    }) });
    const workers = [make(), make()];
    const env = { RG_AUTH_MODE: 'production', AUTH_PUBLIC_URL: origin };
    const request = (path, ip, cookie = '') => new Request(`${origin}${path}`, {
      headers: { ...(ip ? { 'cf-connecting-ip': ip } : {}), cookie },
    });
    for (let i = 0; i < 65; i++) {
      assert.equal((await workers[i % 2].fetch(request('/api/auth/get-session'), env)).status, 200);
    }
    const managed = '/api/auth/managed/capabilities';
    for (let i = 0; i < 60; i++) {
      assert.equal((await workers[i % 2].fetch(request(managed, '192.0.2.1'), env)).status, 200);
    }
    assert.equal((await workers[0].fetch(request(managed, '192.0.2.1', 'csrf_token=attacker-selected'), env)).status, 429);
    assert.equal((await workers[1].fetch(request(managed, '192.0.2.2'), env)).status, 200);
    assert.equal((await workers[0].fetch(request(managed), env)).status, 503);
    const { rows } = await db.query('select key from "managedAuthRateLimit"');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.key)));
  } finally {
    if (pool) await pool.end();
    if (started) await socket.stop();
    await db.close();
  }
});
