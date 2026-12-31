// Generate nonsecret, temporary Wrangler configuration for the isolated pilot.
import { readFile } from 'node:fs/promises';
import { scopedStageConfig } from './scoped-realm-stage.mjs';
const mode = process.argv[2];
if (!['enabled','disabled'].includes(mode)) throw Error('invalid mode');
const config = JSON.parse(await readFile(new URL('../wrangler.auth-staging.json', import.meta.url),'utf8'));
if (config.name !== 'raymond-gray-auth-staging' || config.vars.RG_AUTH_MODE !== 'preview' ||
    config.vars.AUTH_CLOUDFLARE_FIXTURE_SCHEMA !== 'cloudflare_migration_fixture') throw Error('invalid staging target');
config.triggers = { crons: mode === 'enabled' ? ['* * * * *'] : [] };
if (mode === 'enabled') {
  config.services = [{ binding:'VMMS_SCOPED_LOGOUT_RECEIVER', service:'raymond-gray-vmms-employee-stage' }];
  config.vars.AUTH_SCOPED_REALM_REVOCATION = JSON.stringify({ ...scopedStageConfig, expiresAt:Math.floor(Date.now()/1000)+1800 });
}
process.stdout.write(`${JSON.stringify(config,null,2)}\n`);
