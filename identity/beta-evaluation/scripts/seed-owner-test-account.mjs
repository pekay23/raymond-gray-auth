import { createProductionAuth } from '../auth.mjs';

const email = process.env.AUTH_OWNER_TEST_EMAIL;
const password = process.env.AUTH_OWNER_TEST_PASSWORD;
const origin = process.env.AUTH_PUBLIC_URL;
if (origin !== 'https://raymond-gray-auth.vercel.app' || email !== 'owner-test@example.test' || !password || password.length < 32) {
  throw new Error('The synthetic owner test account may only be seeded on the protected Vercel project domain.');
}

const service = createProductionAuth({
  ...process.env,
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: process.env.AUTH_PRODUCTION_PROJECT_ID,
});
try {
  const context = await service.auth.$context;
  const existing = await context.internalAdapter.findUserByEmail(email);
  if (existing?.user) throw new Error('The owner evaluation account already exists; no data was changed.');
  const user = await context.internalAdapter.createUser({ name: 'Owner evaluation account', email, emailVerified: true });
  await context.internalAdapter.createAccount({
    userId: user.id,
    providerId: 'credential',
    accountId: user.id,
    password: await context.password.hash(password),
  });
  console.log('Synthetic owner test account created.');
} finally {
  await service.close();
}
