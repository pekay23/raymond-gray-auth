import { readFile } from 'node:fs/promises';

const text = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
for (const line of text.split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const index = line.indexOf('=');
  if (index < 0) continue;
  const key = line.slice(0, index);
  if (!['AUTH_PREVIEW_SECRET', 'AUTH_PREVIEW_DIGEST_KEY', 'AUTH_PREVIEW_DATABASE_URL', 'AUTH_PREVIEW_PROJECT_ID', 'AUTH_GOOGLE_CLIENT_ID', 'AUTH_GOOGLE_CLIENT_SECRET', 'AUTH_PREVIEW_TEST_EMAIL', 'AUTH_PREVIEW_TEST_PASSWORD'].includes(key)) continue;
  const value = line.slice(index + 1).replace(/^['"]|['"]$/g, '');
  const target = key === 'AUTH_PREVIEW_TEST_EMAIL' ? 'AUTH_PREVIEW_DEMO_EMAIL' : key === 'AUTH_PREVIEW_TEST_PASSWORD' ? 'AUTH_PREVIEW_DEMO_PASSWORD' : key;
  process.env[target] = value;
}
await import('./seed-preview.mjs');
