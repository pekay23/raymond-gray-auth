# Employee invitation staging reference

This isolated reference implements the VMMS employee invitation contract.
It is not mounted in the Cloudflare Worker and cannot send real email.
The SQL is for disposable synthetic tests only. The separate Vehicle Services
customer OIDC realm is outside this contract.

## Private API

Use a dedicated service principal and short-lived signed token with exact
issuer, audience, client ID and `employee.invitations` scope. The verifier
accepts RS256 tokens with a maximum lifetime of 300 seconds. Token issuance
must use the maintained provider's supported client-credentials flow after
review; the reference does not configure an issuer or register a client.

- POST /internal/v1/vmms/invitations accepts operationId, email and
  displayName. Idempotency-Key must equal operationId.
- GET /internal/v1/vmms/invitations/{operationId} returns state, expiry
  and resend count. Only enrolled operations return issuer and subject.
- POST to the same operation with /resend or /cancel uses a new UUID
  Idempotency-Key. Replays return the current result. A resend rotates the
  claim token, is limited to one, and preserves the original 24-hour expiry.
- POST /employee-invitations/{operationId}/claim requires an exact Origin,
  the one-time token and a trusted server-validated Better Auth session.
  The session must have a verified linked Google account and an explicitly
  resolved OIDC subject. The token and verified recipient must match.
  The caller must obtain explicit user confirmation before submitting.

The database stores only token digests. Delivery receives the token in memory
and must not log it. A crash after queuing or an uncertain delivery requires
review; it does not trigger automatic resend. The reference accepts only
synthetic .test addresses. Duplicate active recipients require manual review.

## Product boundary

VMMS binds the returned issuer and subject to its reviewed request. Enrollment
does not activate membership or grant roles. An authorized Operator activates
only the approved site membership. Head placement and protected authority
require separate review. Revoking membership must invalidate product sessions
and request central revocation where appropriate.

## Before hosted staging or production

Connect a restricted durable store, maintained service-token issuance, real
Better Auth session and subject resolution, and a reviewed delivery adapter.
Implement and verify the explicit confirmation screen, durable delivery outbox,
reconciliation and provider revocation. Review lifecycle retention, sender,
secret custody, rotation, runtime grants and bootstrap. Exercise the synthetic
Head flow and negative cases in isolated staging. Production requires separate
owner approval and protected release gates.
