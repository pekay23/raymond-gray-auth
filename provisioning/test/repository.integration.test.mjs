import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { InvitationRepository } from '../src/repository.mjs';
import { digestInvitationRequest, parseInvitationRequest } from '../src/domain.mjs';

const connectionString = process.env.PROVISIONING_TEST_DATABASE_URL;
test('PostgreSQL invitation operations, outbox and audit invariants', { skip: !connectionString }, async (t) => {
  const pool = new pg.Pool({ connectionString, max: 8 });
  t.after(() => pool.end());
  const repository = new InvitationRepository(pool);
  await pool.query('SELECT 1');
  const auditOwner = await pool.query('SELECT tableowner FROM pg_tables WHERE schemaname = \'public\' AND tablename = \'provisioning_audit_events\'');
  assert.equal(auditOwner.rows[0]?.tableowner, 'provisioning_migrator');
  await assert.rejects(pool.query('CREATE TABLE runtime_must_not_create (id integer)'));
  await assert.rejects(pool.query('ALTER TABLE provisioning_audit_events ADD COLUMN runtime_must_not_add integer'));
  const suffix = crypto.randomUUID();
  const request = parseInvitationRequest({ operationId: crypto.randomUUID(), email: `user-${suffix}@workshop.test`, displayName: 'Synthetic User' });
  const digest = digestInvitationRequest(request);
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => repository.create(request, digest, 'synthetic-worker')));
  assert.equal(outcomes.filter((result) => !result.replay).length, 1);
  assert.equal(outcomes.every((result) => !result.conflict), true);
  assert.equal((await repository.create(request, digest, 'synthetic-worker')).replay, true);
  const changedDigest = `${digest.slice(0, -1)}${digest.endsWith('0') ? '1' : '0'}`;
  assert.equal((await repository.create(request, changedDigest, 'synthetic-worker')).conflict, true);

  const duplicateRecipient = parseInvitationRequest({ operationId: crypto.randomUUID(), email: request.email, displayName: 'Other Synthetic User' });
  const duplicate = await repository.create(duplicateRecipient, digestInvitationRequest(duplicateRecipient), 'synthetic-worker');
  assert.equal(duplicate.operation.state, 'manual_review');
  const initialOutbox = await repository.claimNext();
  assert.equal(initialOutbox !== null, true);

  await pool.query('UPDATE invitation_operations SET state = \'invitation_sent\' WHERE operation_id = $1', [request.operationId]);
  await pool.query('UPDATE invitation_outbox SET state = \'dispatching\' WHERE id = $1', [initialOutbox.id]);
  const resend = await repository.requestResend(request.operationId, 'synthetic-worker');
  assert.equal(resend.kind, 'queued');
  assert.equal((await repository.requestResend(request.operationId, 'synthetic-worker')).kind, 'not_allowed');
  assert.equal((await repository.get(request.operationId)).resendCount, 1);
  const staleDispatch = await pool.query('SELECT state FROM invitation_outbox WHERE id = $1', [initialOutbox.id]);
  assert.equal(staleDispatch.rows[0].state, 'uncertain');

  const expiredRequest = parseInvitationRequest({ operationId: crypto.randomUUID(), email: `expired-${suffix}@workshop.test`, displayName: 'Expired Synthetic User' });
  const expired = await repository.create(expiredRequest, digestInvitationRequest(expiredRequest), 'synthetic-worker', new Date(Date.now() - 25 * 60 * 60 * 1000));
  assert.equal((await repository.requestResend(expired.operation.operationId, 'synthetic-worker')).kind, 'expired');

  const auditBefore = await pool.query('SELECT count(*)::int AS count FROM provisioning_audit_events WHERE operation_id = $1', [request.operationId]);
  await assert.rejects(pool.query('UPDATE provisioning_audit_events SET event_type = $1 WHERE operation_id = $2', ['changed', request.operationId]));
  const auditAfter = await pool.query('SELECT count(*)::int AS count FROM provisioning_audit_events WHERE operation_id = $1', [request.operationId]);
  assert.equal(auditAfter.rows[0].count, auditBefore.rows[0].count);
  await assert.rejects(pool.query('TRUNCATE TABLE provisioning_audit_events'));

  const enrollmentRequest = parseInvitationRequest({ operationId: crypto.randomUUID(), email: `enrolled-${suffix}@workshop.test`, displayName: 'Enrolled Synthetic User' });
  const enrollment = await repository.create(enrollmentRequest, digestInvitationRequest(enrollmentRequest), 'synthetic-worker');
  await pool.query('UPDATE invitation_operations SET state = \'invitation_sent\', keycloak_user_id = \'synthetic-subject\' WHERE operation_id = $1', [enrollment.operation.operationId]);
  const candidate = await repository.nextEnrollmentCandidate();
  assert.equal(candidate.operationId, enrollment.operation.operationId);
  assert.equal(await repository.markEnrolled(candidate.operationId), true);
  assert.equal((await repository.get(candidate.operationId)).state, 'enrolled');
  assert.equal(await repository.nextEnrollmentCandidate(), null);
  const membershipCleanup = await repository.nextProvisioningMembershipCleanup();
  assert.equal(membershipCleanup.operationId, candidate.operationId);
  assert.equal(await repository.markProvisioningGroupRemoved(candidate.operationId), true);
  assert.ok((await repository.get(candidate.operationId)).provisioningGroupRemovedAt);
  assert.equal(await repository.markProvisioningGroupRemoved(candidate.operationId), false);

  const expiredEnrollmentRequest = parseInvitationRequest({ operationId: crypto.randomUUID(), email: `expired-enrollment-${suffix}@workshop.test`, displayName: 'Expired Enrollment' });
  const expiredEnrollment = await repository.create(expiredEnrollmentRequest, digestInvitationRequest(expiredEnrollmentRequest), 'synthetic-worker', new Date(Date.now() - 25 * 60 * 60 * 1000));
  await pool.query('UPDATE invitation_operations SET state = \'invitation_sent\', keycloak_user_id = \'expired-synthetic-subject\' WHERE operation_id = $1', [expiredEnrollment.operation.operationId]);
  const expiredCandidate = await repository.nextEnrollmentCandidate();
  assert.equal(await repository.expireOperation(expiredCandidate.operationId), true);
  assert.equal((await repository.get(expiredCandidate.operationId)).state, 'expired');
  assert.equal((await repository.nextProvisioningMembershipCleanup()).operationId, expiredCandidate.operationId);

});
