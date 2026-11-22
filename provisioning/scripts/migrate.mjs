import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const connectionString = process.env.PROVISIONING_MIGRATION_DATABASE_URL;
if (!connectionString) throw new Error('Missing required configuration: PROVISIONING_MIGRATION_DATABASE_URL');

const pool = new pg.Pool({ connectionString, max: 1, application_name: 'rg-auth-provisioning-migrations' });
try {
  const schemaUrl = new URL('../schema.sql', import.meta.url);
  const schema = await readFile(fileURLToPath(schemaUrl), 'utf8');
  await pool.query(schema);
  process.stdout.write('Provisioning schema applied.\n');
} finally {
  await pool.end();
}
