import { writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { getMigrations } from '../node_modules/better-auth/dist/db/get-migration.mjs';
import { createEvaluationAuth } from '../auth.mjs';

const db = await PGlite.create();
const postgres = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55439 });
let service;
try {
  await postgres.start();
  service = createEvaluationAuth({
    IDENTITY_EVALUATION_ORIGIN: 'http://127.0.0.1:4300',
    IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55439/identity_evaluation',
  }, { requireMfa: true, includeOAuth: true });
  const migration = await getMigrations(service.auth.options);
  const sql = await migration.compileMigrations();
  await writeFile(new URL('../migrations/000_better_auth_schema.sql', import.meta.url), `${sql.trim()}\n`, 'utf8');
  console.log('Generated Better Auth schema migration from the pinned auth configuration.');
} finally {
  await service?.close();
  await postgres.stop();
  await db.close();
}
