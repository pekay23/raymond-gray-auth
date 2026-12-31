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

## Protected Worker pilot

The Worker implementation is disabled by default. Production rejects all
pilot bindings. The preview ingress token remains mandatory for every route,
including the token endpoint and browser assets. Automated browser requests
must attach the gate only to the exact staging origin. Do not send it to Google
or any other origin.

The pilot uses the existing Auth preview endpoint in Neon project
`broad-hill-03193529`, branch `br-late-boat-bdmon37g`, database
`identity_preview_runtime`. It creates no compute or branch. The separate
`cloudflare_employee_pilot` schema and grants require approval before use.
Apply `provisioning/employee-pilot.sql` only with that schema on the search
path, in a transaction as the database owner. Grant schema USAGE to
`identity_eval_runtime`, SELECT/INSERT/UPDATE on `employee_invitation` and
`employee_synthetic_delivery`, SELECT/INSERT on `employee_invitation_action`,
and INSERT on `employee_invitation_audit`. Do not alter existing grants or
other schemas. Check the role is non-superuser and non-BYPASSRLS.

Register a distinct confidential service client in the existing staging
provider using client_credentials only, client_secret_post, exact scope
`employee.invitations`, and the exact linked resource
`https://raymond-gray-auth-staging.mazisiparkes.workers.dev/internal/v1/vmms/invitations`.
The provider enforces a 300-second resource TTL. Retain the secret only in
approved protected custody and transfer it directly to the private VMMS
Worker binding without logging. Use a separate staff OIDC client with
`subjectType=public`; verify its client-to-realm assignment and approved
callback independently. The Worker checks the service grant and subject type.
The existing staging gate and digest secrets remain in protected custody.

After independent approval of capacity, schema, registration and custody,
use the staging workflow's manual dispatch on `auth-staging-candidate` with
the pilot flag and the two distinct nonsecret client IDs. No production
workflow is invoked. Ordinary pushes deploy with the pilot off. The
workflow's GitHub environment alone does not currently enforce a human
reviewer. Require the owner's reviewed change record before dispatch.

The synthetic inbox stores authenticated AES-GCM ciphertext under a
purpose-separated key derived from the existing preview digest key. The
outbox is inserted atomically with the invitation. An authenticated retry
drains queued delivery, and cancelled or superseded entries cannot be read.
The inbox endpoint is available only in the gated pilot and accepts only
`.test` recipients. No external email provider is called.

Verify the private VMMS Worker and Auth with synthetic records. Check
unauthenticated access, wrong issuer/audience/scope, duplicate and replay,
expiry, resend, cancellation, verified Google subject and fresh MFA.
The hosted preview Google provider currently disables signup. Local signed
Google fixture tests prove the callback path, but hosted new-Google signup
requires a separately approved synthetic provider fixture. Do not use real
Google credentials or claim this as hosted proof. Existing authorized Auth
admins must separately grant and revoke the dedicated realm after VMMS
Operator site approval. Head appointment remains a separate MFA-protected
VMMS action. Verify denial before both approvals and after revocation.

Rollback by deploying the same staging artifact with the pilot flag off,
revoking the scoped service client, and preserving audit records for review.
Retire synthetic identities and inbox ciphertext under the approved cleanup
plan. Do not drop shared schemas or change production.

Local checks include `bun run test:employee-workerd` for actual local Workerd
routing and encryption, `bun run test:employee-browser`, and
`bun run test:unit` for the SQL lifecycle and provider tests.

### Protected bootstrap

The approved pilot uses the existing Auth staging Worker and the private
no-route `raymond-gray-vmms-employee-stage` Worker. The public staff client
`rg-vmms-employee-pilot-oidc-v1` is registered with S256 and only
`https://localhost:18443/api/v1/auth/oidc/callback` and
`https://localhost:18443/api/v1/auth/oidc/logout/callback`. Its dedicated
realm is `rg-vmms-employee-pilot`. The banned synthetic bootstrap actor has
no login credentials or memberships.

After the private VMMS Worker exists in its disabled state, manually dispatch
the Auth staging workflow on `auth-staging-candidate` with
`bootstrap_employee_pilot=true`, `employee_pilot=false` and confirmation
`rg-vmms-employee-pilot-v1`. The bootstrap generates a 24-hour scoped
service secret inside the protected runner, stores its hash in the exact
preview database, and writes the secret and existing staging gate directly to
the fixed private VMMS Worker through Cloudflare's write-only secret API.
No secret is returned to the operator. The client stays disabled until both
bindings succeed. A collision or partial failure stops the bootstrap; review
the disabled client and binding metadata before any recovery. Do not rerun
blindly or rotate unrelated credentials. The runner needs the existing
`NEON_API_KEY`, `CLOUDFLARE_API_TOKEN` and staging gate secret. Restrict
workflow dispatch and repository write access to the approved release owners.

Then manually dispatch the same staging workflow with `employee_pilot=true`,
service ID `rg-vmms-employee-pilot-v1` and staff ID
`rg-vmms-employee-pilot-oidc-v1`. Leave bootstrap false. Run the separate
synthetic VMMS proof and obtain the authorized Auth administrator's explicit
realm grant/revoke. Neither workflow promotes production.

### Temporary administrator proof

The separately approved synthetic administrator proof runs only on the isolated
feature branch through the protected `auth-staging` environment. The Auth
staging pilot and private VMMS worker must both be disabled first. Dispatch
`prove_employee_admin=true` with confirmation
`da248254-cc80-53e0-858b-f824b79177fe`; leave other operations off.

The runner creates one temporary synthetic identity and waits at most three
minutes for the database owner to assign its explicit administrator record.
The owner must verify the exact synthetic identity, record the grant, and
remove that administrator record after the run. No existing identity is used.
The runner enrolls MFA through Better Auth, grants the dedicated realm through
the protected administrator API, exercises signed public PKCE OIDC over a
loopback HTTPS callback, then revokes through the same API. It retires the
synthetic credentials and sessions in an always-run cleanup step. Review
cleanup and audit results even if the job fails. The OIDC callback harness is
a protocol proof, with VMMS application behavior covered by its separate tests.
