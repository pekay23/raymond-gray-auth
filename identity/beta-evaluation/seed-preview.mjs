import { createProtectedPreviewAuth } from './auth.mjs';

// This one-time tool only accepts the fixed isolated Neon database and synthetic recipients.
const email = process.env.AUTH_PREVIEW_DEMO_EMAIL || '';
const password = process.env.AUTH_PREVIEW_DEMO_PASSWORD || '';
if (!/^preview-[0-9a-f-]{36}@example\.test$/.test(email) || password.length < 24) throw new Error('Synthetic preview identity required.');
const service = createProtectedPreviewAuth({ ...process.env, VERCEL_ENV: 'preview', VERCEL_URL: 'raymond-gray-auth-synthetic.vercel.app', VERCEL_PROJECT_ID: process.env.AUTH_PREVIEW_PROJECT_ID });
try {
  const context = await service.auth.$context;
  if (await context.internalAdapter.findUserByEmail(email)) throw new Error('Synthetic preview identity already exists; inspect before retrying.');
  const user = await context.internalAdapter.createUser({ name: 'Preview user', email, emailVerified: true });
  await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash(password) });
  await service.pool.query('insert into "managedIdentityAdmin" ("userId", "createdBy") values ($1, $1) on conflict ("userId") do nothing', [user.id]);
  console.log('Synthetic preview account created.');
} catch (error) {
  console.error(error?.message === 'Synthetic preview identity already exists; inspect before retrying.' ? error.message : 'Synthetic preview account setup failed.');
  process.exitCode = 1;
} finally { await service.close(); }
