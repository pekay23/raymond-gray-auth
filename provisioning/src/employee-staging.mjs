import { readFile } from 'node:fs/promises';
import { employeeInvitationProof } from './employee-core.mjs';
export { EmployeeStagingInvitations, employeeInvitationProof, employeeGoogleSignupBefore } from './employee-core.mjs';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const proofCookie = '__Host-rg-employee-invite';

export async function createEmployeeStagingApp({ invitations, verifyService, getVerifiedSession, origin }) {
  const { default: Fastify } = await import('fastify');
  const app = Fastify({ logger: false, bodyLimit: 8192 });
  const base = '/internal/v1/vmms/invitations';
  app.setErrorHandler((error, _request, reply) => reply.code(error.status || 500).send({
    error: error.status ? error.code : 'request_failed',
  }));
  const actor = async request => {
    try {
      const principal = await verifyService(request.headers.authorization);
      if (!principal?.subject) throw Error();
      return principal.subject;
    } catch { throw failure(401, 'unauthorized'); }
  };
  app.post(base, async (request, reply) => {
    const principal = await actor(request);
    if (request.headers['idempotency-key'] !== request.body?.operationId) throw failure(400, 'idempotency_key_mismatch');
    return reply.code(202).send(await invitations.create(request.body, principal));
  });
  app.get(`${base  }/:id`, async request => invitations.status(request.params.id, await actor(request)));
  for (const action of ['resend', 'cancel']) {
    app.post(`${base  }/:id/${  action}`, async request =>
      invitations.action(request.params.id, action, request.headers['idempotency-key'], await actor(request)));
  }
  const securityHeaders = {
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'content-security-policy': 'default-src \'none\'; script-src \'self\'; style-src \'self\'; connect-src \'self\'; base-uri \'none\'; form-action \'self\'; frame-ancestors \'none\'',
    'x-content-type-options': 'nosniff',
  };
  for (const [route, file, type] of [
    ['/employee-invitations/:id', 'employee-invitation.html', 'text/html; charset=utf-8'],
    ['/employee-invitation.js', 'employee-invitation.js', 'text/javascript; charset=utf-8'],
    ['/employee-invitation.css', 'employee-invitation.css', 'text/css; charset=utf-8'],
  ]) {
    app.get(route, async (request, reply) => {
      if (request.params?.id && !uuid.test(request.params.id)) throw failure(404, 'not_found');
      return reply.headers(securityHeaders).type(type).send(await readFile(new URL(`../web/${  file}`, import.meta.url)));
    });
  }
  app.post('/employee-invitations/:id/start', async (request, reply) => {
    if (request.headers.origin !== origin || !await invitations.validProof(request.params.id, request.body?.token)) throw failure(403, 'claim_denied');
    const value = `${request.params.id}.${request.body.token}`;
    return reply.header('set-cookie', `${proofCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`)
      .header('cache-control', 'no-store').send({ ok: true });
  });
  app.get('/employee-invitations/:id/proof', async (request, reply) => {
    const proof = employeeInvitationProof(request.headers);
    return reply.header('cache-control', 'no-store').send({ available: Boolean(proof && proof.id === request.params.id &&
      await invitations.validProof(proof.id, proof.token)) });
  });
  app.post('/employee-invitations/:id/claim', async (request, reply) => {
    if (request.headers.origin !== origin || request.body?.consent !== true) throw failure(403, 'claim_denied');
    const session = await getVerifiedSession(request);
    const proof = employeeInvitationProof(request.headers);
    const token = request.body?.token || (proof?.id === request.params.id ? proof.token : undefined);
    const result = await invitations.claim(request.params.id, token, session);
    if (proof?.id === request.params.id) reply.header('set-cookie', `${proofCookie}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    return { state: result.state };
  });
  return app;
}
