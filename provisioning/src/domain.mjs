import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

export class InputError extends Error {
  constructor(message) { super(message); this.name = 'InputError'; }
}

export function parseInvitationRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('Invalid request');
  const keys = Object.keys(input).sort();
  if (keys.join(',') !== 'displayName,email,operationId') throw new InputError('Unexpected or missing request fields');
  if (typeof input.operationId !== 'string' || !UUID.test(input.operationId)) throw new InputError('Invalid operation ID');
  if (typeof input.email !== 'string' || input.email.length > 320) throw new InputError('Invalid email');
  if (typeof input.displayName !== 'string' || input.displayName.length > 120) throw new InputError('Invalid display name');

  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!EMAIL.test(email) || email.endsWith('.test') === false) throw new InputError('Staging invitations require a .test address');
  if (!displayName) throw new InputError('Display name is required');
  return { operationId: input.operationId.toLowerCase(), email, displayName };
}

export function digestInvitationRequest(request) {
  return createHash('sha256').update(`${request.email}\n${request.displayName}`).digest('hex');
}

export function digestRecipient(email) {
  return createHash('sha256').update(email).digest('hex');
}

export function invitationStatus(operation, issuer) {
  const status = {
    operationId: operation.operationId,
    state: operation.state,
    expiresAt: operation.expiresAt,
    resendCount: operation.resendCount,
  };
  if (operation.state === 'enrolled' && operation.keycloakUserId) {
    status.identity = { issuer, subject: operation.keycloakUserId };
  }
  if (operation.state === 'failed' && operation.failureCode) status.failureCode = operation.failureCode;
  return status;
}

export function remainingInvitationSeconds(expiresAt, now = Date.now()) {
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000));
}
