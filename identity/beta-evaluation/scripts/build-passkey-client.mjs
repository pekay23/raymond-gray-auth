import './build-ui.mjs';
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await build({
  entryPoints: [resolve(projectRoot, 'web/passkey-client.entry.mjs')],
  outfile: resolve(projectRoot, 'public/assets/passkey-client.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
});
await build({
  entryPoints: [resolve(projectRoot, 'web/totp-qr.entry.mjs')],
  outfile: resolve(projectRoot, 'public/assets/totp-qr.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
});
console.log('Built the Better Auth passkey and local TOTP QR browser clients.');
