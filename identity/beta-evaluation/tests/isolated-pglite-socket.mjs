import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

// PostgreSQL clients interpret an absolute host as a Unix socket directory.
// Keep the URL hostname loopback for the evaluation configuration guard.
export function createIsolatedPgliteSocket(db, { maxConnections } = {}) {
  const directory = mkdtempSync('/tmp/rg-pg-');
  const server = new PGLiteSocketServer({ db, path: join(directory, '.s.PGSQL.5432'), ...(maxConnections === undefined ? {} : { maxConnections }) });
  const url = new URL('postgresql://synthetic:synthetic@127.0.0.1/identity_evaluation');
  url.searchParams.set('host', directory);
  return {
    connectionString: url.href,
    async start() {
      try { await server.start(); }
      catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
    },
    async stop() {
      try { await server.stop(); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    },
  };
}
