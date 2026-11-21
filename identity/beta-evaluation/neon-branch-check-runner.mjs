import { readFile } from 'node:fs/promises';
import { runBranchCheck } from './branch-check.mjs';

const envText = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
const databaseLine = envText.split(/\r?\n/).find(line => line.startsWith('AUTH_PREVIEW_DATABASE_URL='));
if (!databaseLine) throw new Error('Synthetic branch configuration required.');
process.env.AUTH_PREVIEW_DATABASE_URL = databaseLine.slice(databaseLine.indexOf('=') + 1).replace(/^['"]|['"]$/g, '');
try {
  const result = await runBranchCheck(process.env.AUTH_PREVIEW_DATABASE_URL, { skipMigrations: true });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error?.message?.startsWith('Synthetic branch check failed:') ? error.message : `Synthetic Neon verification failed: ${error?.code || error?.name || 'unknown error'}`);
  process.exitCode = 1;
}
