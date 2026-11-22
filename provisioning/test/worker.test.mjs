import test from 'node:test';
import assert from 'node:assert/strict';
import { InvitationWorker } from '../src/worker.mjs';
import { PermanentProviderError } from '../src/keycloak-admin.mjs';

test('delivery failure is recorded as uncertain and never automatically retried', async () => {
  const calls = [];
  const item = { id: 1, operationId: 'be62e65f-5149-4ce5-a196-7c4d99ce22df', eventType: 'create_and_invite' };
  const operation = { operationId: item.operationId, keycloakUserId: 'synthetic-user', expiresAt: new Date(Date.now() + 60_000) };
  const repository = {
    async claimNext() { return item; },
    async get() { return operation; },
    async markIdentity() { calls.push('identity'); },
    async beginDispatch() { calls.push('dispatch-started'); return { operation, remainingSeconds: 60 }; },
    async markSent() { calls.push('sent'); },
    async markUncertain() { calls.push('uncertain'); },
    async retryPreparation() { calls.push('retry'); },
    async markManualReview() { calls.push('manual-review'); },
  };
  const identityProvider = {
    async ensureIdentity() { return { kind: 'ready', userId: 'synthetic-user' }; },
    async sendEnrollmentEmail() { throw new Error('simulated timeout'); },
  };
  const worker = new InvitationWorker({ repository, identityProvider, logger: { error() {} } });
  assert.equal(await worker.runOnce(), true);
  assert.deepEqual(calls, ['dispatch-started', 'uncertain']);
});

test('permanent provider configuration failures end in a reviewable failed state', async () => {
  const calls = [];
  const item = { id: 2, operationId: 'be62e65f-5149-4ce5-a196-7c4d99ce22df', eventType: 'create_and_invite', attempts: 1 };
  const repository = {
    async claimNext() { return item; },
    async get() { return { operationId: item.operationId, expiresAt: new Date(Date.now() + 60_000), keycloakUserId: null }; },
    async markManualReview() { calls.push('manual-review'); },
    async markFailed() { calls.push('failed'); },
    async retryPreparation() { calls.push('retry'); },
  };
  const identityProvider = { async ensureIdentity() { throw new PermanentProviderError('safe internal error'); } };
  const worker = new InvitationWorker({ repository, identityProvider, logger: { error() {} } });
  await worker.runOnce();
  assert.deepEqual(calls, ['failed']);
});

test('enrollment reconciliation exposes no subject until the provider confirms completion', async () => {
  const calls = [];
  const repository = {
    async nextEnrollmentCandidate() { return { operationId: 'operation-1', keycloakUserId: 'subject-1', expiresAt: new Date(Date.now() - 1000) }; },
    async markEnrolled(id) { calls.push(['enrolled', id]); },
    async expireOperation(id) { calls.push(['expired', id]); },
  };
  const worker = new InvitationWorker({ repository, identityProvider: { async isEnrolled() { return false; } }, logger: { error() {} } });
  await worker.reconcileEnrollment();
  assert.deepEqual(calls, [['expired', 'operation-1']]);
});

test('removes enrolled identities from the provisioning group and records completion', async () => {
  const calls = [];
  const operation = { operationId: 'operation-2', keycloakUserId: 'subject-2' };
  const repository = {
    async nextProvisioningMembershipCleanup() { return operation; },
    async markProvisioningGroupRemoved(id) { calls.push(['record', id]); },
  };
  const identityProvider = { async removeFromProvisioningGroup(id) { calls.push(['remove', id]); } };
  const worker = new InvitationWorker({ repository, identityProvider, logger: { error() {} } });
  assert.equal(await worker.reconcileProvisioningMembershipCleanup(), true);
  assert.deepEqual(calls, [['remove', 'subject-2'], ['record', 'operation-2']]);
});
