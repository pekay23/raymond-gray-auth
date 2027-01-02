// This gate is deliberately specific to one reviewed staging artifact.
export const candidate = '19552bd4a3d273602f260a8b797a48cf20ad1a1a';
export const branch = 'refs/heads/codex/standalone-login-stage-proof-v5';
export const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export const worker = 'raymond-gray-auth-staging';
export const callback = 'https://localhost:18443/api/v1/auth/oidc/callback';
export const clientId = 'rg-standalone-login-proof-v1';
export const subject = 'rg-standalone-login-proof-user-v1';
export const email = 'standalone-login-proof@example.test';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function authorize({ref, repository, event, requested, approvedSha, workflowSha, nonce, approvedNonce, expires, actor, triggeringActor, approvedActor, minRemainingMs = 0, now = Date.now()}) {
  if (ref !== branch || repository !== 'pekay23/raymond-gray-auth' || event !== 'workflow_dispatch'
    || requested !== candidate || !/^[0-9a-f]{40}$/.test(workflowSha || '') || approvedSha !== workflowSha
    || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(approvedActor || '')
    || actor !== approvedActor || triggeringActor !== approvedActor
    || !/^[a-f0-9]{32,64}$/.test(nonce || '') || nonce !== approvedNonce
    || !Number.isFinite(Date.parse(expires)) || Date.parse(expires) <= now + minRemainingMs || Date.parse(expires) > now + 60 * 60_000) {
    throw Error('Standalone staging authorization rejected');
  }
}
export function deploymentVersion(deployments) {
  if (!Array.isArray(deployments) || !deployments.length) throw Error('Deployment metadata unavailable');
  const ordered = [...deployments].sort((a,b) => Date.parse(a.created_on) - Date.parse(b.created_on));
  const versions = ordered.at(-1)?.versions;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0].percentage !== 100
    || !uuid.test(versions[0].version_id)) throw Error('Expected one active staging version');
  return versions[0].version_id;
}
export function validateBindings(bindings) {
  if (!Array.isArray(bindings)) throw Error('Staging bindings unavailable');
  const expected={ASSETS:'assets',AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'plain_text',
    AUTH_CLOUDFLARE_PREVIEW_ORIGIN:'plain_text',AUTH_PREVIEW_DATABASE_URL:'secret_text',
    AUTH_PREVIEW_DIGEST_KEY:'secret_text',AUTH_PREVIEW_SECRET:'secret_text',RG_AUTH_MODE:'plain_text',STAGING_ACCESS_TOKEN:'secret_text'};
  if(bindings.length!==Object.keys(expected).length || new Set(bindings.map(b=>b.name)).size!==bindings.length
    || bindings.some(b=>!Object.hasOwn(expected,b.name) || expected[b.name]!==b.type))
    throw Error('Unexpected staging bindings');
}
export function validateProofBindings(bindings, expires, now=Date.now()) {
  if(!Array.isArray(bindings)) throw Error('Staging bindings unavailable');
  const extra={AUTH_STANDALONE_PROOF_DATABASE_URL:'secret_text',STANDALONE_PROOF_GATE:'secret_text',STANDALONE_PROOF_FROM:'plain_text',STANDALONE_PROOF_UNTIL:'plain_text'};
  for(const [name,type] of Object.entries(extra)) {
    const matches=bindings.filter(b=>b.name===name);
    if(matches.length!==1 || matches[0].type!==type) throw Error('Unexpected proof bindings');
  }
  validateBindings(bindings.filter(b=>!Object.hasOwn(extra,b.name)));
  const values=Object.fromEntries(bindings.map(b=>[b.name,b.text]));
  const from=Date.parse(values.STANDALONE_PROOF_FROM), until=Date.parse(values.STANDALONE_PROOF_UNTIL);
  if(!Number.isFinite(from) || !Number.isFinite(until) || from>now || until<=now
    || until-from>3600000 || until!==Date.parse(expires)) throw Error('Unexpected proof window');
}
export function rollbackAction(current, previous, uploaded) {
  if (![current,previous,uploaded].every(v => uuid.test(v || '')) || previous === uploaded) throw Error('Invalid rollback metadata');
  if (current === previous) return 'none';
  if (current === uploaded) return 'rollback';
  throw Error('Staging deployment changed independently; owner recovery required');
}

export function firstDispatch(pages, runId, attempt, nonce) {
  if (String(attempt)!=='1' || !Array.isArray(pages) || !pages.length || !/^[a-f0-9]{32,64}$/.test(nonce || ''))
    throw Error('Approval replay rejected');
  const total=pages[0]?.total_count;
  const runs=pages.flatMap(p=>p.workflow_runs || []);
  if (!Number.isInteger(total) || total>1000 || runs.length!==total) throw Error('Incomplete dispatch history');
  const matching=runs.filter(r=>r.display_title===`standalone-proof-${nonce}` && r.event==='workflow_dispatch');
  if (!matching.length || matching.some(r=>!Number.isSafeInteger(r.id))) throw Error('Approval not found');
  if (String(Math.min(...matching.map(r=>r.id)))!==String(runId)) throw Error('Approval replay rejected');
}
