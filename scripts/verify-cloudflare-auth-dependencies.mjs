import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';

const workspace = resolve('identity/beta-evaluation');
const manifest = JSON.parse(readFileSync(resolve(workspace, 'package.json'), 'utf8'));
const requireFromAuth = createRequire(resolve(workspace, 'auth.mjs'));
for (const name of ['better-auth', '@better-auth/oauth-provider', '@better-auth/passkey']) {
  const resolved = requireFromAuth.resolve(name);
  const installed = JSON.parse(readFileSync(resolve(dirname(resolved), '../package.json'), 'utf8'));
  assert.equal(installed.version, manifest.dependencies[name], `${name} resolved to an unexpected version`);
  console.log(`${name}: ${installed.version}`);
}
