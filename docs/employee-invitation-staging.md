# Employee invitation staging reference

This isolated reference implements the VMMS employee invitation contract.
It is not mounted in the Cloudflare Worker and cannot send real email.
The SQL is for disposable synthetic tests only. The separate Vehicle Services
customer OIDC realm is outside this contract.

## Private API

Use a dedicated service principal and short-lived signed token with exact
issuer, audience, client ID and `employee.invitations` scope. The verifier
accepts EdDSA and RS256 tokens with a maximum lifetime of 300 seconds. Token issuance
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
  resolved OIDC subject and a fresh authenticator MFA session. The token and verified recipient must match.
  The browser requires explicit confirmation and the server requires consent=true.
  Invitation tokens arrive in the URL fragment and are removed from browser history.
  Continue with Google first exchanges the invitation token for a Secure,
  HttpOnly, SameSite=Lax host cookie with a 10-minute browser lifetime.
  Better Auth owns OAuth state and the Google callback. The user completes
  authenticator setup or verification in the account screen, then explicitly
  confirms the invitation. The cookie is cleared on successful claim.

The synthetic provider test exercises the maintained client-credentials flow
with an explicitly linked resource, 300-second token lifetime and exact scope.
The default signing algorithm is EdDSA. Only public-subject client registrations
may use the user ID as the OIDC subject; pairwise clients require the provider’s
subject resolver. No hosted client or resource is registered by this reference.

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
The isolated confirmation screen and Google callback are tested. In a reviewed
staging integration, compose `employeeGoogleSignupBefore` ahead of the existing
user-create policy. Invoke the existing policy when the employee check denies,
and retain its existing after hook. Permit Google signup only through these
fail-closed policies. Never enable implicit account linking. The callback checks
the provider, verified email, active invitation and proof cookie. A matching
email alone never creates a session, identity binding or membership.

Mount the Fastify routes behind the same canonical Auth origin and provide the
real `employeeVerifiedSession` adapter. Resolve the exact public OIDC subject
for the dedicated staff client and verify its mapping with an actual staged
OIDC exchange. Use a restricted invitation database pool separate from the
Better Auth transaction pool to avoid connection starvation during signup.
Provision the service resource and client with exact scope and 300-second
lifetime through the maintained provider. Its secret stays in the approved
secret store. Do not log cookies, tokens or invitation URLs.

## Release plan

1. Identity and database owners review the schema, retention, restricted grants,
   backup and rollback plan. The included SQL is synthetic-only and is not a
   production migration. Create a separately reviewed additive migration.
2. In isolated staging, register only the dedicated staff service principal and
   resource. Mount the routes and signup policy with a synthetic mail sink and
   .test recipients. Verify Google signup, existing linked accounts, denied
   unlinked accounts, MFA, expiry, cancellation, replay and cross-realm denial.
3. Verify VMMS's Operator-only site activation, separate MFA-protected Head
   placement, revocation and audit. Test lost responses and idempotent retries.
   Require durable delivery and reconciliation before enabling real delivery.
4. Obtain separate approval for production schema, credentials, sender,
   recipient policy and protected release. Release disabled by default, then
   enable for a synthetic approved pilot only after all checks pass.
5. Roll back by disabling invitation routes and service issuance, revoking the
   service client, and retaining audit and invitation records for reconciliation.
   Roll back application code without dropping data. VMMS retains ownership of
   membership and role revocation.

The reference intentionally accepts only .test addresses. Durable delivery
outbox, reconciliation, provider revocation, hosted wiring and operational
review remain outstanding. No real invitations or production changes are made.

## Verification

Run `bun run test:unit` and `bun run test:employee-browser` with Chromium installed.
The browser test uses a synthetic session and loopback-only service. The provider
test separately exercises Better Auth signing, credential grant and MFA.
The Google signup test uses a loopback-only provider fixture with signed
synthetic ID tokens and real OAuth state validation. No test proves hosted
Google signup or external delivery.
