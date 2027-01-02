// Staging-only owner DDL builder. It never connects to a database.
import {readFile} from 'node:fs/promises';
export const schema='cloudflare_standalone_proof_v1';
export const workerRole='rg_standalone_worker_v1';
export const runnerRole='rg_standalone_proof_runtime';
const names=['000_better_auth_schema','001_auth_step_up_attempts','002_identity_control_plane',
  '003_audit_lookup_purpose','004_client_operations','005_oauth_provider_fields',
  '006_central_identity_suspension','007_durable_auth_rate_limit'];
const quote=s=>`"${s.replaceAll('"','""')}"`;
export async function isolatedSchemaDdl(){
  const sql=await Promise.all(names.map(n=>readFile(new URL(`../identity/beta-evaluation/migrations/${n}.sql`,import.meta.url),'utf8')));
  const strip=s=>s.replace(/^\s*(begin|commit);\s*$/gim,'').replaceAll('current_schema()=\'cloudflare_migration_fixture\'',`current_schema()='${schema}'`);
  const noLastGrant=s=>{const i=s.lastIndexOf('do $$');if(i<0)throw Error('Missing grant block');
    const end=s.indexOf('end $$;',i);if(end<0)throw Error('Missing grant terminator');return s.slice(0,i)+s.slice(end+7);};
  const control=sql[2].split('-- Production Neon tables')[0];
  if(control===sql[2])throw Error('Unexpected control-plane migration');
  const parts=[strip(sql[0]),strip(sql[1]).replace(/^GRANT .*$/gim,''),
    strip(control),'insert into "managedIdentitySchemaMigration" (version) values (2);',
    strip(sql[3]),strip(noLastGrant(sql[4])),strip(sql[5]),
    strip(noLastGrant(sql[6])),strip(noLastGrant(sql[7]))];
  return [
    'set local lock_timeout=\'5s\';',
    `create schema ${quote(schema)};`,
    `revoke all on schema ${quote(schema)} from public;`,
    `set local search_path=${quote(schema)},pg_catalog;`,
    ...parts,
    `revoke all on all tables in schema ${quote(schema)} from public;`,
    `revoke all on all functions in schema ${quote(schema)} from public;`
  ].join('\n');
}
// Run only after independently creating the two finite restricted roles.
// No permissions are granted outside the new schema.
export function isolatedRoleGrants(){
  const s=quote(schema),w=quote(workerRole),r=quote(runnerRole);
  const reads={user:['id','email','emailVerified','banned','banReason','twoFactorEnabled'],
    managedIdentityAdmin:['userId','createdBy','createdAt'],managedIdentityAudit:['id','actorId','targetId','action','outcome','createdAt'],
    managedRealm:['id','slug','status','createdBy'],oauthClient:['clientId','disabled','subjectType','tokenEndpointAuthMethod','redirectUris','requirePKCE','scopes','grantTypes','expiresAt'],
    managedRealmClient:['realmId','clientId','createdBy'],managedRealmMembership:['realmId','userId','status','createdBy'],
    account:['userId','providerId','accountId'],session:['userId'],twoFactor:['userId'],passkey:['userId'],
    oauthAccessToken:['userId','revoked'],oauthRefreshToken:['userId','revoked']};
  const updates={user:['banned','banReason','banExpires','twoFactorEnabled','updatedAt'],
    oauthClient:['disabled','expiresAt','updatedAt'],oauthAccessToken:['revoked'],oauthRefreshToken:['revoked']};
  const columns=(kind,values)=>Object.entries(values).map(([t,c])=>`grant ${kind} (${c.map(quote).join(',')}) on ${s}.${quote(t)} to ${r};`);
  return [
    `grant usage on schema ${s} to ${w},${r};`,
    `grant select,insert,update,delete on all tables in schema ${s} to ${w};`,
    `revoke insert,update,delete on ${s}."managedIdentityAdmin",${s}."managedIdentitySchemaMigration" from ${w};`,
    `revoke update,delete on ${s}."managedIdentityAudit" from ${w};`,
    ...columns('select',reads),...columns('update',updates),
    `grant insert ("id","accountId","providerId","userId","password","updatedAt") on ${s}.account to ${r};`,
    ...['account','session','twoFactor'].map(t=>`grant delete on ${s}.${quote(t)} to ${r};`)
  ].join('\n');
}
