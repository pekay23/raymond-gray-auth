// Protected staging deployment only. Inspect metadata before changing the Worker.
import { pathToFileURL } from 'node:url';
import { uiProof, uiProofStage } from './ui-proof-stage.mjs';
import {requireUiHyperdriveAttestation} from './ui-proof-hyperdrive.mjs';

export async function guardUiDeployment(env, mode, { fetcher = fetch, verify = uiProofStage } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/codex/ui-proof-auth-bridge' ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') || env.CONFIRM_UI_SHA !== env.GITHUB_SHA ||
      !env.CLOUDFLARE_API_TOKEN || !['deploy', 'disable'].includes(mode)) throw Error('deployment scope rejected');
  const hyperdriveId=requireUiHyperdriveAttestation(env);
  const base = 'https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/raymond-gray-auth-staging';
  async function read(path) {
    const response = await fetcher(`${base}${path}`, { headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
    if (!response.ok) throw Error('staging metadata unavailable');
    const result = await response.json();
    if (!result.success) throw Error('staging metadata unavailable');
    return result.result;
  }
  const bindings = (await read('/settings'))?.bindings;
  const schedules = (await read('/schedules'))?.schedules;
  if (!Array.isArray(bindings) || !Array.isArray(schedules)) throw Error('staging metadata rejected');
  const plain = name => bindings.find(b => b.name === name && b.type === 'plain_text')?.text;
  const services = bindings.filter(b => b.type === 'service');
  if (mode === 'deploy') {
    if (schedules.length || services.length || plain('AUTH_EMPLOYEE_PILOT_ENABLED') || plain('AUTH_EMPLOYEE_PILOT_UNTIL') ||
        plain('AUTH_SCOPED_REALM_REVOCATION')) throw Error('staging is already in use');
    await verify({ ...env, CONFIRM_SCOPE: uiProof.client }, 'verify', { fetcher });
  } else {
    const scoped = JSON.parse(plain('AUTH_SCOPED_REALM_REVOCATION') || 'null');
    const until = Number(plain('AUTH_EMPLOYEE_PILOT_UNTIL'));
    if (plain('AUTH_EMPLOYEE_PILOT_ENABLED') !== 'true' || !Number.isSafeInteger(until) || until > Date.now()/1000 + 1200 ||
        plain('AUTH_EMPLOYEE_PILOT_CLIENT_ID') !== uiProof.employeeClient ||
        plain('AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID') !== uiProof.client ||
        scoped?.realmId !== uiProof.realm || scoped.clientId !== uiProof.client || scoped.serviceClientId !== uiProof.reader ||
        scoped.backchannelUri !== `${uiProof.origin}/api/v1/auth/oidc/backchannel-logout` ||
        !Number.isSafeInteger(scoped.expiresAt) || scoped.expiresAt > Date.now() / 1000 + 1800 ||
        services.length !== 1 || services[0].name !== 'VMMS_SCOPED_LOGOUT_RECEIVER' || services[0].service !== uiProof.worker ||
        schedules.length !== 1 || schedules[0].cron !== '* * * * *') throw Error('staging deployment scope rejected');
    const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/${uiProof.worker}/settings`, {
      headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    });
    const result = response.ok ? await response.json() : null;
    const ui = result?.success && result.result?.bindings;
    if (!Array.isArray(ui) || !ui.some(b => b.name === 'STAFF_UI_PROOF_ENABLED' && b.type === 'plain_text' && b.text === 'false') ||
        !ui.some(b => b.name === 'EMPLOYEE_STAGE_DB' && b.type === 'hyperdrive' && b.id === hyperdriveId)) {
      throw Error('close the isolated UI gate first');
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await guardUiDeployment(process.env, process.argv[2]); console.log('Scoped staging deployment target verified.'); }
  catch { console.error('Scoped staging deployment target rejected.'); process.exitCode = 1; }
}
