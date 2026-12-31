import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const matches = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const publicStatus = row => ({
  operationId: row.operation_id, state: row.state, expiresAt: new Date(row.expires_at).toISOString(),
  resendCount: row.resend_count,
  ...(row.state === 'enrolled' ? { identity: { issuer: row.issuer, subject: row.subject } } : {}),
});

// Not mounted in a hosted runtime. Supply a restricted isolated database pool,
// verified service actor, trusted Better Auth session and synthetic mail sink.
export class EmployeeStagingInvitations {
  constructor({ pool, issuer, deliver, now = () => new Date() }) {
    this.pool = pool;
    this.issuer = issuer;
    this.deliver = deliver;
    this.now = now;
  }
  async transaction(fn) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { db.release(); }
  }
  async audit(db, id, action, actor) {
    await db.query('INSERT INTO employee_invitation_audit(event_id,operation_id,action,actor) VALUES($1,$2,$3,$4)',
      [randomUUID(), id, action, actor]);
  }
  async locked(db, id) {
    if (!uuid.test(id)) throw failure(400, 'invalid_operation');
    const { rows } = await db.query('SELECT * FROM employee_invitation WHERE operation_id=$1 FOR UPDATE', [id]);
    if (!rows[0]) throw failure(404, 'not_found');
    return rows[0];
  }
  async expire(db, row, actor) {
    if (!['enrolled', 'cancelled', 'expired'].includes(row.state) && new Date(row.expires_at) <= this.now()) {
      await db.query('UPDATE employee_invitation SET state=\'expired\',claim_digest=NULL WHERE operation_id=$1', [row.operation_id]);
      await this.audit(db, row.operation_id, 'expired', actor);
      row.state = 'expired';
      row.claim_digest = null;
    }
    return row;
  }
  async send(id, token, email) {
    let state = 'invitation_sent';
    try { await this.deliver({ operationId: id, email, token }); }
    catch { state = 'delivery_uncertain'; }
    await this.transaction(async db => {
      const row = await this.locked(db, id);
      if (row.state !== 'queued') return;
      await db.query('UPDATE employee_invitation SET state=$2 WHERE operation_id=$1', [id, state]);
      await this.audit(db, id, state, 'delivery-worker');
    });
  }
  async create(input, actor) {
    const { operationId: id, email: rawEmail, displayName: rawName } = input ?? {};
    if (Object.keys(input ?? {}).sort().join(',') !== 'displayName,email,operationId' ||
        !uuid.test(id) || typeof rawEmail !== 'string' || typeof rawName !== 'string') throw failure(400, 'invalid_request');
    const email = rawEmail.trim().toLowerCase(), name = rawName.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!/^[^\s@]+@[^\s@]+\.test$/.test(email) || email.length > 254 || !name || name.length > 120) throw failure(400, 'synthetic_recipient_required');
    const requestDigest = digest(JSON.stringify([email, name]));
    const token = randomBytes(32).toString('base64url');
    const result = await this.transaction(async db => {
      const inserted = await db.query(`INSERT INTO employee_invitation
        (operation_id,request_digest,email,display_name,state,expires_at,claim_digest)
        VALUES($1,$2,$3,$4,'queued',$5,$6) ON CONFLICT DO NOTHING RETURNING operation_id`,
      [id, requestDigest, email, name, new Date(this.now().getTime() + 86400000), digest(token)]);
      if (!inserted.rowCount) {
        const existing = await db.query('SELECT operation_id FROM employee_invitation WHERE operation_id=$1', [id]);
        if (!existing.rowCount) throw failure(409, 'recipient_review_required');
      }
      const row = await this.locked(db, id);
      if (row.request_digest !== requestDigest) throw failure(409, 'operation_conflict');
      if (inserted.rowCount) await this.audit(db, id, 'requested', actor);
      return { fresh: Boolean(inserted.rowCount), row };
    });
    if (result.fresh) await this.send(id, token, email);
    return this.status(id, actor);
  }
  async status(id, actor) {
    return this.transaction(async db => publicStatus(await this.expire(db, await this.locked(db, id), actor)));
  }
  async action(id, action, actionId, actor) {
    if (!uuid.test(actionId) || !['resend', 'cancel'].includes(action)) throw failure(400, 'invalid_action');
    const token = randomBytes(32).toString('base64url');
    const result = await this.transaction(async db => {
      const row = await this.expire(db, await this.locked(db, id), actor);
      const prior = await db.query('SELECT * FROM employee_invitation_action WHERE action_id=$1', [actionId]);
      if (prior.rows[0]) {
        if (prior.rows[0].operation_id !== id || prior.rows[0].action !== action) throw failure(409, 'action_conflict');
        return { fresh: false };
      }
      if (!['invitation_sent', 'delivery_uncertain', 'queued'].includes(row.state)) throw failure(409, 'operation_closed');
      if (action === 'resend' && (row.resend_count || row.state === 'queued')) throw failure(409, 'resend_not_allowed');
      await db.query('INSERT INTO employee_invitation_action VALUES($1,$2,$3)', [actionId, id, action]);
      if (action === 'cancel') {
        await db.query('UPDATE employee_invitation SET state=\'cancelled\',claim_digest=NULL WHERE operation_id=$1', [id]);
      } else {
        await db.query('UPDATE employee_invitation SET state=\'queued\',resend_count=1,claim_digest=$2 WHERE operation_id=$1', [id, digest(token)]);
      }
      await this.audit(db, id, action, actor);
      return { fresh: true, email: row.email };
    });
    if (result.fresh && action === 'resend') await this.send(id, token, result.email);
    return this.status(id, actor);
  }
  async validProof(id, token, email) {
    if (!uuid.test(id) || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    const result = await this.pool.connect();
    try {
      const { rows } = await result.query('SELECT email,state,expires_at,claim_digest FROM employee_invitation WHERE operation_id=$1', [id]);
      const row = rows[0];
      return Boolean(row && ['invitation_sent', 'delivery_uncertain'].includes(row.state) &&
        new Date(row.expires_at) > this.now() && matches(row.claim_digest, digest(token)) &&
        (email === undefined || row.email === String(email).trim().toLowerCase()));
    } finally { result.release(); }
  }
  async claim(id, token, session) {
    // session must come from a verified Better Auth server session, never request JSON.
    if (typeof session?.subject !== 'string' || !session.subject || session.issuer !== this.issuer || session.emailVerified !== true ||
        typeof token !== 'string' || token.length !== 43) throw failure(403, 'claim_denied');
    return this.transaction(async db => {
      const row = await this.expire(db, await this.locked(db, id), session.subject);
      if (!['invitation_sent', 'delivery_uncertain'].includes(row.state) ||
          !matches(row.claim_digest, digest(token)) || row.email !== String(session.email).trim().toLowerCase()) {
        throw failure(403, 'claim_denied');
      }
      await db.query('UPDATE employee_invitation SET state=\'enrolled\',claim_digest=NULL,issuer=$2,subject=$3 WHERE operation_id=$1',
        [id, session.issuer, session.subject]);
      await this.audit(db, id, 'enrolled', session.subject);
      return publicStatus({ ...row, state: 'enrolled', issuer: session.issuer, subject: session.subject });
    });
  }
}

const proofCookie = '__Host-rg-employee-invite';
export function employeeInvitationProof(headers) {
  const cookie = new Headers(headers).get('cookie') || '';
  const value = cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${proofCookie}=`))?.slice(proofCookie.length + 1);
  if (!value) return null;
  const [id, token, extra] = value.split('.');
  return !extra && uuid.test(id) && /^[A-Za-z0-9_-]{43}$/.test(token || '') ? { id, token } : null;
}

// Compose ahead of the existing signup policy only in a reviewed staging integration.
// Better Auth validates OAuth state and Google identity before invoking the user hook.
export function employeeGoogleSignupBefore(invitations) {
  return async (user, context) => {
    if (!user?.emailVerified || context?.path !== '/callback/:id' || context?.params?.id !== 'google') return false;
    const proof = employeeInvitationProof(context.request?.headers || context.headers);
    if (!proof || !await invitations.validProof(proof.id, proof.token, user.email)) return false;
    return { data: user };
  };
}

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
