import { digestRecipient } from './domain.mjs';

function mapOperation(row) {
  if (!row) return null;
  return {
    operationId: row.operation_id,
    requestDigest: row.request_digest,
    recipientEmail: row.recipient_email,
    displayName: row.display_name,
    state: row.state,
    failureCode: row.failure_code,
    keycloakUserId: row.keycloak_user_id,
    expiresAt: row.expires_at,
    resendCount: row.resend_count,
    provisioningGroupRemovedAt: row.provisioning_group_removed_at,
  };
}

export class InvitationRepository {
  constructor(pool) { this.pool = pool; }

  async create(request, requestDigest, actorSubject, now = new Date()) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query('SELECT * FROM invitation_operations WHERE operation_id = $1 FOR UPDATE', [request.operationId]);
      if (existing.rowCount) {
        const op = mapOperation(existing.rows[0]);
        await client.query('ROLLBACK');
        return { operation: op, replay: true, conflict: op.requestDigest !== requestDigest };
      }

      const recipientKey = digestRecipient(request.email);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [recipientKey]);
      let state = 'queued';
      const collision = await client.query('SELECT operation_id FROM invitation_operations WHERE recipient_key = $1 FOR UPDATE', [recipientKey]);
      if (collision.rowCount) state = 'manual_review';
      const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const inserted = await client.query(
        `INSERT INTO invitation_operations
          (operation_id, request_digest, recipient_key, recipient_email, display_name, state, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [request.operationId, requestDigest, recipientKey, request.email, request.displayName, state, expiresAt],
      );
      if (state === 'queued') {
        await client.query(
          `INSERT INTO invitation_outbox (operation_id, event_type, state)
           VALUES ($1, 'create_and_invite', 'pending')`,
          [request.operationId],
        );
      }
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)',
        [request.operationId, actorSubject, state === 'queued' ? 'invitation.requested' : 'invitation.duplicate_recipient_review']);
      await client.query('COMMIT');
      return { operation: mapOperation(inserted.rows[0]), replay: false, conflict: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') {
        const existing = await this.get(request.operationId);
        if (existing) return { operation: existing, replay: true, conflict: existing.requestDigest !== requestDigest };
      }
      throw error;
    } finally { client.release(); }
  }

  async get(operationId) {
    const result = await this.pool.query('SELECT * FROM invitation_operations WHERE operation_id = $1', [operationId]);
    return mapOperation(result.rows[0]);
  }

  async nextEnrollmentCandidate() {
    const result = await this.pool.query(
      `UPDATE invitation_operations
       SET enrollment_checked_at = now()
       WHERE operation_id = (
         SELECT operation_id FROM invitation_operations
         WHERE state IN ('invitation_sent', 'delivery_uncertain') AND keycloak_user_id IS NOT NULL
         ORDER BY enrollment_checked_at NULLS FIRST, updated_at, operation_id
         LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
    );
    return mapOperation(result.rows[0]);
  }

  async nextProvisioningMembershipCleanup() {
    const result = await this.pool.query(
      `SELECT * FROM invitation_operations
       WHERE state IN ('enrolled', 'expired', 'failed')
         AND keycloak_user_id IS NOT NULL
         AND provisioning_group_removed_at IS NULL
       ORDER BY updated_at, operation_id
       LIMIT 1`,
    );
    return mapOperation(result.rows[0]);
  }

  async markProvisioningGroupRemoved(operationId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE invitation_operations SET provisioning_group_removed_at = now(), updated_at = now()
         WHERE operation_id = $1 AND provisioning_group_removed_at IS NULL
         RETURNING operation_id`,
        [operationId],
      );
      if (result.rowCount) {
        await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)',
          [operationId, 'provisioning-worker', 'identity.provisioning_group_access_removed']);
      }
      await client.query('COMMIT');
      return result.rowCount === 1;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async markEnrolled(operationId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE invitation_operations SET state = 'enrolled', updated_at = now()
         WHERE operation_id = $1 AND state IN ('invitation_sent','delivery_uncertain') RETURNING operation_id`,
        [operationId],
      );
      if (result.rowCount) {
        await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, 'provisioning-worker', 'identity.enrolled']);
      }
      await client.query('COMMIT');
      return result.rowCount === 1;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async requestResend(operationId, actorSubject, now = new Date()) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('SELECT * FROM invitation_operations WHERE operation_id = $1 FOR UPDATE', [operationId]);
      const op = mapOperation(result.rows[0]);
      if (!op) { await client.query('ROLLBACK'); return { kind: 'not_found' }; }
      if (new Date(op.expiresAt) <= now) {
        await client.query('UPDATE invitation_operations SET state = \'expired\', updated_at = now() WHERE operation_id = $1', [operationId]);
        await client.query('UPDATE invitation_outbox SET state = \'expired\' WHERE operation_id = $1 AND state = \'pending\'', [operationId]);
        await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, actorSubject, 'invitation.expired']);
        await client.query('COMMIT');
        return { kind: 'expired' };
      }
      if (op.resendCount !== 0 || !['invitation_sent', 'delivery_uncertain'].includes(op.state)) {
        await client.query('ROLLBACK');
        return { kind: 'not_allowed' };
      }
      await client.query('UPDATE invitation_outbox SET state = \'uncertain\', lease_until = NULL WHERE operation_id = $1 AND state = \'dispatching\'', [operationId]);
      await client.query('UPDATE invitation_operations SET resend_count = 1, updated_at = now() WHERE operation_id = $1', [operationId]);
      await client.query('INSERT INTO invitation_outbox (operation_id, event_type, state) VALUES ($1,\'resend_invite\',\'pending\')', [operationId]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, actorSubject, 'invitation.resend_requested']);
      await client.query('COMMIT');
      return { kind: 'queued' };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async claimNext() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT * FROM invitation_outbox
         WHERE (state = 'pending' AND available_at <= now())
            OR (state = 'processing' AND lease_until < now())
         ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const row = result.rows[0];
      if (!row) { await client.query('COMMIT'); return null; }
      await client.query('UPDATE invitation_outbox SET state = \'processing\', attempts = attempts + 1, lease_until = now() + interval \'60 seconds\' WHERE id = $1', [row.id]);
      await client.query('COMMIT');
      return { id: row.id, operationId: row.operation_id, eventType: row.event_type, attempts: row.attempts };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async markIdentity(operationId, userId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        'UPDATE invitation_operations SET keycloak_user_id = $2, state = \'identity_created\', updated_at = now() WHERE operation_id = $1 AND state = \'queued\' RETURNING operation_id',
        [operationId, userId],
      );
      if (result.rowCount) await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, 'provisioning-worker', 'identity.created']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async expireOutbox(item) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE invitation_operations SET state = \'expired\', updated_at = now() WHERE operation_id = $1 AND state NOT IN (\'enrolled\',\'manual_review\')', [item.operationId]);
      await client.query('UPDATE invitation_outbox SET state = \'expired\', lease_until = NULL WHERE id = $1', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, 'provisioning-worker', 'invitation.expired']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async markManualReview(item, actorSubject = 'provisioning-worker') {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE invitation_operations SET state = \'manual_review\', updated_at = now() WHERE operation_id = $1 AND state NOT IN (\'enrolled\',\'expired\')', [item.operationId]);
      await client.query('UPDATE invitation_outbox SET state = \'manual_review\', lease_until = NULL WHERE id = $1', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, actorSubject, 'invitation.manual_review']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async markFailed(item, failureCode = 'provider-request-rejected') {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE invitation_operations SET state = \'failed\', failure_code = $2, updated_at = now() WHERE operation_id = $1 AND state NOT IN (\'enrolled\',\'expired\')', [item.operationId, failureCode]);
      await client.query('UPDATE invitation_outbox SET state = \'failed\', lease_until = NULL WHERE id = $1', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, 'provisioning-worker', 'invitation.failed']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async expireOperation(operationId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('UPDATE invitation_operations SET state = \'expired\', updated_at = now() WHERE operation_id = $1 AND state IN (\'invitation_sent\',\'delivery_uncertain\') RETURNING operation_id', [operationId]);
      if (result.rowCount) await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, 'provisioning-worker', 'invitation.expired']);
      await client.query('COMMIT');
      return result.rowCount === 1;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async beginDispatch(item) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('SELECT * FROM invitation_operations WHERE operation_id = $1 FOR UPDATE', [item.operationId]);
      const op = mapOperation(result.rows[0]);
      const outbox = await client.query('SELECT state FROM invitation_outbox WHERE id = $1 FOR UPDATE', [item.id]);
      if (outbox.rows[0]?.state !== 'processing') { await client.query('ROLLBACK'); return null; }
      if (!op || new Date(op.expiresAt) <= new Date()) {
        await client.query('UPDATE invitation_operations SET state = \'expired\', updated_at = now() WHERE operation_id = $1', [item.operationId]);
        await client.query('UPDATE invitation_outbox SET state = \'expired\', lease_until = NULL WHERE id = $1', [item.id]);
        await client.query('COMMIT');
        return null;
      }
      const allowed = item.eventType === 'create_and_invite' ? ['identity_created'] : ['invitation_sent', 'delivery_uncertain'];
      if (!allowed.includes(op.state)) { await client.query('ROLLBACK'); return null; }
      const remainingSeconds = Math.floor((new Date(op.expiresAt).getTime() - Date.now()) / 1000);
      if (remainingSeconds <= 0) {
        await client.query('UPDATE invitation_operations SET state = \'expired\', updated_at = now() WHERE operation_id = $1', [item.operationId]);
        await client.query('UPDATE invitation_outbox SET state = \'expired\', lease_until = NULL WHERE id = $1', [item.id]);
        await client.query('COMMIT');
        return null;
      }
      await client.query('UPDATE invitation_operations SET state = \'delivery_uncertain\', updated_at = now() WHERE operation_id = $1', [item.operationId]);
      await client.query('UPDATE invitation_outbox SET state = \'dispatching\', lease_until = NULL WHERE id = $1', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, 'provisioning-worker', item.eventType === 'create_and_invite' ? 'invitation.dispatch_started' : 'invitation.resend_dispatch_started']);
      await client.query('COMMIT');
      return { operation: op, remainingSeconds };
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async markSent(item) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE invitation_operations SET state = \'invitation_sent\', updated_at = now() WHERE operation_id = $1 AND state = \'delivery_uncertain\'', [item.operationId]);
      await client.query('UPDATE invitation_outbox SET state = \'complete\', completed_at = now() WHERE id = $1 AND state = \'dispatching\'', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, 'provisioning-worker', 'invitation.delivery_accepted']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async markUncertain(item) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE invitation_outbox SET state = \'uncertain\', lease_until = NULL WHERE id = $1 AND state = \'dispatching\'', [item.id]);
      await client.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [item.operationId, 'provisioning-worker', 'invitation.delivery_outcome_uncertain']);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async retryPreparation(item) {
    const delaySeconds = Math.min(300, 2 ** Math.min(item.attempts ?? 1, 8));
    await this.pool.query(
      'UPDATE invitation_outbox SET state = \'pending\', lease_until = NULL, available_at = now() + ($2 * interval \'1 second\') WHERE id = $1 AND state = \'processing\'',
      [item.id, delaySeconds],
    );
  }

  async audit(operationId, actorSubject, eventType) {
    await this.pool.query('INSERT INTO provisioning_audit_events (operation_id, actor_subject, event_type) VALUES ($1,$2,$3)', [operationId, actorSubject, eventType]);
  }
}
