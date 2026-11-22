import Fastify from 'fastify';
import { parseInvitationRequest, digestInvitationRequest, invitationStatus } from './domain.mjs';

const uuidSchema = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' };

export function createApp({ repository, tokenVerifier, worker, issuer, logger = false }) {
  const app = Fastify({ logger, bodyLimit: 8 * 1024, ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler((error, request, reply) => {
    if (error.validation) return reply.code(400).send({ error: 'invalid_request' });
    request.log.error({ statusCode: error.statusCode ?? 500 }, 'Provisioning request failed');
    return reply.code(error.statusCode && error.statusCode < 500 ? error.statusCode : 500).send({ error: 'request_failed' });
  });
  app.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/internal/v1/vmms/invitations')) return;
    try { request.provisioningActor = await tokenVerifier.verify(request.headers.authorization); }
    catch { return reply.code(401).send({ error: 'unauthorized' }); }
  });

  app.post('/internal/v1/vmms/invitations', {
    schema: { body: { type: 'object', required: ['operationId', 'email', 'displayName'], additionalProperties: false,
      properties: { operationId: uuidSchema, email: { type: 'string', maxLength: 320 }, displayName: { type: 'string', maxLength: 120 } } } },
  }, async (request, reply) => {
    let normalized;
    try { normalized = parseInvitationRequest(request.body); }
    catch { return reply.code(400).send({ error: 'invalid_request' }); }
    if (request.headers['idempotency-key'] !== normalized.operationId) return reply.code(400).send({ error: 'idempotency_key_mismatch' });
    const result = await repository.create(normalized, digestInvitationRequest(normalized), request.provisioningActor.subject);
    if (result.conflict) return reply.code(409).send({ error: 'operation_conflict' });
    return reply.code(result.replay ? 200 : 202).send(invitationStatus(await repository.get(normalized.operationId), issuer));
  });

  app.get('/internal/v1/vmms/invitations/:operationId', {
    schema: { params: { type: 'object', required: ['operationId'], properties: { operationId: uuidSchema }, additionalProperties: false } },
  }, async (request, reply) => {
    const operation = await repository.get(request.params.operationId);
    if (!operation) return reply.code(404).send({ error: 'not_found' });
    await repository.audit(operation.operationId, request.provisioningActor.subject, 'invitation.status_read');
    return reply.send(invitationStatus(operation, issuer));
  });

  app.post('/internal/v1/vmms/invitations/:operationId/resend', {
    schema: { params: { type: 'object', required: ['operationId'], properties: { operationId: uuidSchema }, additionalProperties: false } },
  }, async (request, reply) => {
    const result = await repository.requestResend(request.params.operationId, request.provisioningActor.subject);
    if (result.kind === 'not_found') return reply.code(404).send({ error: 'not_found' });
    if (result.kind === 'expired') return reply.code(410).send({ error: 'invitation_expired' });
    if (result.kind !== 'queued') return reply.code(409).send({ error: 'resend_not_allowed' });
    return reply.code(202).send(invitationStatus(await repository.get(request.params.operationId)));
  });

  app.get('/health/ready', async (_request, reply) => {
    try { await repository.pool.query('SELECT 1'); return reply.send({ state: 'ready' }); }
    catch { return reply.code(503).send({ state: 'unavailable' }); }
  });
  return app;
}
