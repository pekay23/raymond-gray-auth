import { readFile } from 'node:fs/promises';
import { createProductionAuth } from './auth.mjs';

const text = await readFile(new URL('./.env.production.local', import.meta.url), 'utf8');
const values = Object.fromEntries(text.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
if (values.AUTH_OWNER_TEST_EMAIL !== 'owner-test@example.test' || !values.AUTH_OWNER_TEST_PASSWORD) {
  throw new Error('Synthetic Production owner-test settings are incomplete.');
}

const service = createProductionAuth({
  ...values,
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: values.AUTH_PRODUCTION_PROJECT_ID,
});
try {
  const context = await service.auth.$context;
  const existing = await context.internalAdapter.findUserByEmail(values.AUTH_OWNER_TEST_EMAIL);
  if (!existing?.user) throw new Error('Synthetic Production owner account was not found.');
  const credential = (await context.internalAdapter.findAccounts(existing.user.id)).find(account => account.providerId === 'credential');
  if (!credential?.password) throw new Error('Synthetic Production owner password credential was not found.');
  const matches = await context.password.verify({ hash: credential.password, password: values.AUTH_OWNER_TEST_PASSWORD });
  console.log(`Stored synthetic Production owner password ${matches ? 'matches' : 'does not match'} the current Neon credential.`);
} finally {
  await service.close();
}
