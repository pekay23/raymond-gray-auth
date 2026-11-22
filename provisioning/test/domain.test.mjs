import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInvitationRequest, digestInvitationRequest, remainingInvitationSeconds, invitationStatus } from '../src/domain.mjs';

const valid = {
  operationId: 'be62e65f-5149-4ce5-a196-7c4d99ce22df',
  email: '  Technician@Workshop.test ',
  displayName: '  Test   Technician  ',
};

test('normalizes synthetic staging invitation data', () => {
  assert.deepEqual(parseInvitationRequest(valid), {
    operationId: valid.operationId,
    email: 'technician@workshop.test',
    displayName: 'Test Technician',
  });
});

test('rejects non-test recipient addresses and caller-supplied role fields', () => {
  assert.throws(() => parseInvitationRequest({ ...valid, email: 'person@example.org' }));
  assert.throws(() => parseInvitationRequest({ ...valid, role: 'operator' }));
});

test('request digest is deterministic and changes when approved input changes', () => {
  const normalized = parseInvitationRequest(valid);
  assert.equal(digestInvitationRequest(normalized), digestInvitationRequest(parseInvitationRequest(valid)));
  assert.notEqual(digestInvitationRequest(normalized), digestInvitationRequest(parseInvitationRequest({ ...valid, displayName: 'Other' })));
});

test('remaining action-link lifetime never extends the original expiry', () => {
  const now = Date.parse('2026-11-15T12:00:00.000Z');
  assert.equal(remainingInvitationSeconds(new Date(now + 10_500), now), 10);
  assert.equal(remainingInvitationSeconds(new Date(now - 1000), now), 0);
});

test('returns the immutable identity subject only after enrollment', () => {
  const pending = { operationId: valid.operationId, state: 'invitation_sent', expiresAt: '2026-11-16T00:00:00.000Z', resendCount: 0, keycloakUserId: 'subject-1' };
  assert.equal('identity' in invitationStatus(pending, 'http://keycloak/realms/stage'), false);
  assert.deepEqual(invitationStatus({ ...pending, state: 'enrolled' }, 'http://keycloak/realms/stage').identity, {
    issuer: 'http://keycloak/realms/stage', subject: 'subject-1',
  });
});

test('returns only allowlisted provider failure codes', () => {
  const status = invitationStatus({ operationId: valid.operationId, state: 'failed', expiresAt: '2026-11-16T00:00:00.000Z', resendCount: 0, failureCode: 'identity-create-rejected' });
  assert.equal(status.failureCode, 'identity-create-rejected');
  assert.equal('email' in status, false);
});
