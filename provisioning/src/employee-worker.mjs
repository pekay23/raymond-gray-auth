import { employeeInvitationProof } from './employee-core.mjs';

const base = '/internal/v1/vmms/invitations';
const proofCookie = '__Host-rg-employee-invite';
const idPattern = '[0-9a-fA-F-]{36}';
const internal = new RegExp(`^${base}/(${idPattern})(?:/(resend|cancel|synthetic-inbox))?$`);
const browser = new RegExp(`^/employee-invitations/(${idPattern})(?:/(start|proof|claim))?$`);
const headers = {
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': 'default-src \'none\'; script-src \'self\'; style-src \'self\'; connect-src \'self\'; base-uri \'none\'; form-action \'self\'; frame-ancestors \'none\'',
};
const json = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
const deny = (status = 404) => json({ error: status === 401 ? 'unauthorized' : 'request_failed' }, status);
const cookie = (value, age) => `${proofCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;

async function body(request) {
  if (Number(request.headers.get('content-length') || 0) > 8192) throw Object.assign(Error(), { status: 413 });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > 8192) throw Object.assign(Error(), { status: 413 });
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw Object.assign(Error(), { status: 400 }); }
}

// Only mounted by the preview-only, explicit feature gate in the Worker.
export function createEmployeeWorkerHandler({ invitations, delivery, verifyService, getVerifiedSession, origin, assets }) {
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return deny();
    const path = url.pathname, method = request.method;
    try {
      if (method === 'GET' && ['/employee-invitation.js', '/employee-invitation.css'].includes(path)) {
        const asset = await assets.fetch(new Request(new URL(path, origin)));
        return new Response(asset.body, { status: asset.status, headers: { ...Object.fromEntries(asset.headers), ...headers } });
      }
      const match = internal.exec(path);
      if (path === base || match) {
        let principal;
        try { principal = await verifyService(request.headers.get('authorization')); } catch { return deny(401); }
        if (!principal?.subject) return deny(401);
        const [, id, action] = match || [];
        if (path === base && method === 'POST') {
          const input = await body(request);
          if (request.headers.get('idempotency-key') !== input?.operationId) return deny(400);
          await invitations.create(input, principal.subject);
          await delivery.drain(input.operationId, principal.subject);
          return json(await invitations.status(input.operationId, principal.subject), 202);
        }
        if (id && !action && method === 'GET') return json(await invitations.status(id, principal.subject));
        if (id && ['resend', 'cancel'].includes(action) && method === 'POST') {
          await invitations.action(id, action, request.headers.get('idempotency-key'), principal.subject);
          await delivery.drain(id, principal.subject);
          return json(await invitations.status(id, principal.subject));
        }
        if (id && action === 'synthetic-inbox' && method === 'GET') {
          const message = await delivery.inbox(id);
          return message ? json(message) : deny();
        }
        return deny();
      }
      const page = browser.exec(path);
      if (!page) return deny();
      const [, id, action] = page;
      if (!action && method === 'GET') {
        const asset = await assets.fetch(new Request(new URL('/employee-invitation.html', origin)));
        return new Response(asset.body, { status: asset.status, headers: { ...Object.fromEntries(asset.headers), ...headers } });
      }
      const proof = employeeInvitationProof(request.headers);
      if (action === 'proof' && method === 'GET') {
        return json({ available: Boolean(proof?.id === id && await invitations.validProof(id, proof.token)) });
      }
      if (method !== 'POST' || request.headers.get('origin') !== origin) return deny(403);
      const input = await body(request);
      if (action === 'start') {
        if (!await invitations.validProof(id, input?.token)) return deny(403);
        return json({ ok: true }, 200, { 'set-cookie': cookie(`${id}.${input.token}`, 600) });
      }
      if (action === 'claim' && input?.consent === true) {
        const session = await getVerifiedSession(request);
        const token = input.token || (proof?.id === id ? proof.token : undefined);
        const result = await invitations.claim(id, token, session);
        return json({ state: result.state }, 200, proof?.id === id ? { 'set-cookie': cookie('', 0) } : {});
      }
      return deny(403);
    } catch (error) {
      return deny([400, 403, 404, 409, 413].includes(error?.status) ? error.status : 503);
    }
  };
}
