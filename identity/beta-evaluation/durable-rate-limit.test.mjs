import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { betterAuth } from 'better-auth';
import pg from 'pg';
import { createDurableRateLimitStorage } from './durable-rate-limit.mjs';

test('separate Auth instances share atomic, private rate-limit buckets', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  let directory, socket, pool, started = false;
  try {
    directory = await mkdtemp('/tmp/rg-pg-');
    socket = new PGLiteSocketServer({ db, path: join(directory, '.s.PGSQL.5432') });
    await db.exec(await readFile(new URL('./migrations/000_better_auth_schema.sql', import.meta.url), 'utf8'));
    await db.exec('create table "managedIdentitySchemaMigration" (version integer primary key); insert into "managedIdentitySchemaMigration" values (6)');
    const migration = await readFile(new URL('./migrations/007_durable_auth_rate_limit.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    await socket.start(); started = true;
    pool = new pg.Pool({ host: directory, port: 5432, user: 'synthetic', password: 'synthetic', database: 'identity_evaluation', max: 1 });
    const key = 'synthetic-rate-limit-key-0123456789012345678901234567890123456789';
    const make = () => betterAuth({
      baseURL: 'http://127.0.0.1:4300', secret: 'synthetic-auth-key-0123456789012345678901234567890123456789',
      database: pool, session: { additionalFields: { twoFactorVerified: { type: 'boolean', defaultValue: false, input: false }, twoFactorVerifiedAt: { type: 'date', required: false, input: false } } }, advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
      rateLimit: { enabled: true, customStorage: createDurableRateLimitStorage(pool, key),
        customRules: { '/get-session': { window: 60, max: 3 } } },
    });
    const instances = [make(), make()];
    const get = (index, ip) => instances[index].handler(new Request('http://127.0.0.1:4300/api/auth/get-session', {
      headers: { 'cf-connecting-ip': ip },
    }));
    const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => get(i % 2, '192.0.2.1')));
    assert.equal(responses.filter(r => r.status === 200).length, 3);
    assert.equal(responses.filter(r => r.status === 429).length, 5);
    assert.equal((await get(1, '192.0.2.2')).status, 200);
    const { rows } = await db.query('select key,count from "managedAuthRateLimit"');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.key)));
    await db.exec('update "managedAuthRateLimit" set "expiresAt"=now()-interval \'1 second\'');
    assert.equal((await get(0, '192.0.2.1')).status, 200);
    assert.equal((await db.query('select count(*)::int as n from "managedAuthRateLimit"')).rows[0].n, 1);

    const signIn = () => instances[0].handler(new Request('http://127.0.0.1:4300/api/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4300', 'cf-connecting-ip': '192.0.2.4' },
      body: '{}',
    }));
    for (let i = 0; i < 3; i++) assert.notEqual((await signIn()).status, 429);
    assert.equal((await signIn()).status, 429);
    const storage = createDurableRateLimitStorage(pool, key);
    for (const [path, shortRule, longMax] of [
      ['/sign-in/email', { window: 10, max: 3 }, 30],
      ['/request-password-reset', { window: 60, max: 3 }, 5],
    ]) {
      const bucket = `192.0.2.5|${path}`;
      const digest = createHmac('sha256', key).update('auth-rate-limit-v1:').update(`short:${bucket}`).digest('hex');
      for (let i = 0; i < longMax; i++) {
        assert.equal((await storage.consume(bucket, shortRule)).allowed, true);
        await db.query('update "managedAuthRateLimit" set "expiresAt"=now()-make_interval(secs => 1) where key=$1', [digest]);
      }
      assert.deepEqual(await storage.consume(bucket, shortRule), { allowed: false, retryAfter: 900 });
    }

  } finally {
    try {
      if (pool) await pool.end();
    } finally {
      try {
        if (started) await socket.stop();
      } finally {
        try { await db.close(); }
        finally { if (directory) await rm(directory, { recursive: true, force: true }); }
      }
    }
  }
});

test('rate-limit storage fails closed on invalid configuration and database errors', async () => {
  assert.throws(() => createDurableRateLimitStorage({}, 'short'));
  const storage = createDurableRateLimitStorage({ query: async () => { throw new Error('database unavailable'); } }, 'x'.repeat(48));
  await assert.rejects(storage.consume('synthetic', { window: 60, max: 3 }), /database unavailable/);
  await assert.rejects(storage.consume('synthetic', { window: 0, max: 3 }), /Invalid rate-limit rule/);
});

test('rate-limit migration rejects unrelated schemas and missing prerequisites', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const migration = await readFile(new URL('./migrations/007_durable_auth_rate_limit.sql', import.meta.url), 'utf8');
  try {
    await db.exec('create schema unrelated; set search_path=unrelated');
    await assert.rejects(db.exec(migration), /Unexpected identity migration scope/);
    await db.exec('rollback; set search_path=public; create table "managedIdentitySchemaMigration" (version integer primary key)');
    await assert.rejects(db.exec(migration), /Identity migration 6 is required/);
    await db.exec('rollback');
    assert.equal((await db.query('select to_regclass(\'public."managedAuthRateLimit"\') as table_name')).rows[0].table_name, null);
  } finally { await db.close(); }
});
