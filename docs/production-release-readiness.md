# Production release readiness

## Scope and approval

The release comprises the exact reviewed Auth commit, Cloudflare Worker and
static assets, the managed identity database migrations and the existing
configured mail provider. Product authorization remains owned by each product.
The database owner and identity service owner must review the migration and
rollout plan before production changes. No credential rotation or DNS change
is part of this release.

## Evidence required before promotion

- Record the immutable commit, CI run, staging Worker version and previous
  production Worker version. Confirm the protected staging deployment used
  that same commit and passed browser and runtime smoke tests.
- On an isolated staging database, apply migrations in order. Verify versions
  through 7, the audit purpose column, suspension guards, durable rate-limit
  storage and runtime grants. Verify the
  readiness endpoint returns 200 for production-mode synthetic configuration
  and 503 for missing schema in the local test.
- Exercise verified password, OAuth-only, unverified and unknown accounts
  against a private mail sink. Check identical public responses, expiry,
  single-use links, previous session revocation and MFA after reset.
- Exercise authenticator enrollment, recovery-code replacement and reuse
  rejection, passkey sign-in and removal, linked accounts, sign-out during
  a delayed request, OIDC callback and registered logout using synthetic
  clients. Confirm audit failure leaves client operations pending and
  prevents a second mutation.
- Confirm mail sender and provider binding readiness through authorized
  metadata. Actual delivery to an approved recipient requires a separate
  explicit delivery test. Do not capture reset links, secrets or tokens in
  logs or screenshots.
- Verify backup and restore readiness, runtime grants, migration lock
  timeout, monitoring, rollback owner and the previous version's compatibility
  with the additive schema. Review dependency and secret scan results.

## Current release evidence

On 2026-12-30, commit `de8e86b87bc7230294188cfa911f721ac013c7e1`
passed [CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52670046168),
[browser checks](https://github.com/pekay23/raymond-gray-auth/actions/runs/52670046153)
and [protected staging](https://github.com/pekay23/raymond-gray-auth/actions/runs/52670060549).
The [production release](https://github.com/pekay23/raymond-gray-auth/actions/runs/52670046167/attempts/2)
deployed the UI change and verified protected health and the watchdog.
The [independent monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/52670611659)
passed afterward. The deployment gate was disabled again.

The application handoff offers a keyboard-accessible pause for automatic
redirection. Synthetic OIDC browser coverage checks focus, paused navigation,
manual continuation and automatic continuation. No schema, credentials or DNS
were changed.


On 2026-12-30, CI was hardened to block high and critical vulnerability,
configuration and secret findings. Secret findings are excluded from uploaded
SARIF artifacts. The [main CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52668318918)
and [release gate](https://github.com/pekay23/raymond-gray-auth/actions/runs/52668318963)
passed for the CI-only change. The deployment gate was disabled, so the
production runtime remained on the release recorded below.

A restricted provider-managed restore rehearsal verified Auth schema and runtime
grants. Its temporary branch has an approved expiry and cleanup verification
is scheduled. The restricted operations record holds the detailed evidence.
This rehearsal did not inspect identity records or establish full recovery time.


On 2026-12-30, commit `7559fba759645f03cca622994e546d156e5515e0`
passed [CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52650028943),
[portal browser checks](https://github.com/pekay23/raymond-gray-auth/actions/runs/52650029106)
and [protected staging](https://github.com/pekay23/raymond-gray-auth/actions/runs/52650038592).
The [production release](https://github.com/pekay23/raymond-gray-auth/actions/runs/52650029012)
deployed the Worker and passed release health and watchdog verification.
The [protected monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/52651408839)
passed afterward. The deployment gate was returned to its disabled state.

Client registration now records intent before creation and completion without
recording the secret. If the completion audit fails, the one-time secret remains
available and the portal flags the operation for review. Synthetic browser
coverage verifies the warning and masked secret on desktop and mobile.


On 2026-12-29, main commit `066ade9e1a0f8c7435eb811f1b98d181b044bf3d`
passed [CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52471591517),
[protected staging](https://github.com/pekay23/raymond-gray-auth/actions/runs/52471595074)
and the [production release](https://github.com/pekay23/raymond-gray-auth/actions/runs/52471591555).
The production workflow deployed the Worker, verified protected health and
verified the watchdog schedule. The release gate is now disabled and the
schema attestation is 7. The
[protected monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/52604750278)
passed. These signals cover release and health checks, not real email
delivery or every interactive product authorization case.

The owner-approved VMMS browser check completed sign-in and central logout
back to the VMMS signed-out page. Product-side cross-realm denial and
resource authorization remain separate acceptance checks. Synthetic
browser tests cover WebAuthn, suspension and OIDC denial. Verify current
provider backup retention and restore evidence with the database owner
before claiming disaster recovery is proven.
The [backup and recovery runbook](auth-backup-recovery.md) defines the
restricted restore rehearsal and production recovery boundaries.

## Approved delivery verification

The RG mail provider reported the previously approved production password-reset
message as delivered on 2026-12-28. This is provider delivery evidence for one
message. It does not establish inbox placement, link redemption or delivery
for every recipient. No recipient, message body or reset token is recorded here.

## Reset delivery release scope

The Cloudflare reset request uses the Worker lifetime extension for the
Better Auth mail task. This reduces the response-time difference between
eligible and unknown accounts. The request-local pool stays open until the
task settles. Delivery has a ten-second provider timeout and errors never
include the reset link or recipient. The public response remains generic.

Verify the exact commit in CI and protected staging, including the held
synthetic mail task and pool cleanup tests. Promote only through the
existing protected production workflow with schema attestation 7. No
database migration, provider credential, DNS or sender change is required.
Record the previous Worker version and use the workflow rollback on failed
health checks. Actual delivery remains a separately authorized check.

## Production sequence

1. Obtain approval for the exact migration and release. Record backup evidence
   and the rollback version. Confirm no unrelated changes are in scope.
2. The database owner applies the reviewed migrations to the dedicated
   identity database. Verify migration versions and grants using restricted
   metadata queries. Preserve all existing data and pending operations.
3. After verification, the authorized operator sets the protected
   AUTH_PRODUCTION_SCHEMA_VERSION variable to 7. Enable the existing
   production deployment gate only for the approved release.
4. Promote the reviewed commit through the protected main workflow.
   Confirm CI, staging verification and browser gates succeed and the
   Worker deployment reports the expected version. Verify the readiness
   endpoint and approved synthetic smoke checks.
5. Review error rates, authentication failures and delivery telemetry.
   Record evidence and retire isolated fixtures. Actual mail delivery
   remains separately approved.

## Rollback

Stop promotion on failed checks. If the new Worker is live, restore the
recorded compatible previous version using the approved Cloudflare procedure.
Keep additive tables, migration records and audit history. Verify sign-in,
MFA, portal access and logout after rollback. Review pending client operations
with the application owner before any retry. Escalate database recovery to
the database owner using the reviewed backup procedure.

## Lost-factor recovery

Migration 006 and the central identity controls require fresh MFA from the
identity owner and a different authorized reviewer. Both independently verify
the person using the approved process. Keep proof in the restricted case
system and record only an opaque case reference in Auth. Approval removes the
factors, revokes identity sessions and stored tokens, and leaves the identity
suspended until separate reinstatement. See
[the recovery procedure](identity-disable-recovery-plan.md).

Actual mail delivery and recovery of a real identity require separate
approval. Synthetic tests do not establish either outcome.

## Staging provenance gate

After merging the reviewed release to main, an authorized operator dispatches
the Auth staging workflow on main and approves the protected staging
environment. Wait for its deployment and smoke step to succeed. The production
workflow checks the GitHub deployment status for the exact main commit in
`auth-staging`. If the production workflow started before staging completed,
rerun the failed production workflow after staging succeeds. The deployment
still requires the schema attestation and production environment approval.

## Recovery evidence

The synthetic identity restore test creates the complete schema in memory,
exports it, restores an independent database, and checks schema readiness and
record preservation. Run it with
`node --test identity/beta-evaluation/identity-restore.test.mjs`.
It is part of the unit gate and does not contact a hosted database.

This test does not establish Neon point-in-time recovery or production backup
retention. The database owner must separately verify a provider-managed
restore in an approved isolated branch. Record the restore point, schema and
runtime privilege checks, recovery time, and cleanup evidence in the restricted
operations record. Never export identity data or credentials to CI logs.
A restored branch must not be connected to a live application. Any temporary
branch and its expiry require explicit owner approval.

## December 31 operational readback

The optional MFA enrollment and sign-in layout release at
`ff645dddcf2ebe3f904ba24166204884f55bb556` passed
[CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52861644184),
[browser checks](https://github.com/pekay23/raymond-gray-auth/actions/runs/52861644148),
[protected staging](https://github.com/pekay23/raymond-gray-auth/actions/runs/52861651195)
and the [production release](https://github.com/pekay23/raymond-gray-auth/actions/runs/52861644335).
The release recorded a previous version, deployed the Worker and passed
protected health verification. The
[independent monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/52865322834)
also passed. The deployment gate was read back disabled.

Subsequent changes to the rollback selector tests and post-rollback health
verification do not change the Auth runtime. The protected workflow now
checks internal health after a successful rollback. Synthetic tests exercise
the exact rollback selector and verify the workflow ordering. A live rollback
has not been exercised.

The approved isolated restore expired and provider metadata confirmed the
branch and its compute were absent. Watchdog analytics showed successful
hourly invocations through 00:11 UTC. One approved informational Cloudflare
policy test reached the designated mailbox. This verifies the policy's email
delivery, without inducing a real watchdog incident. Restricted operational
records retain the detailed evidence.

Product-side cross-realm denial remains a separate integration acceptance
check. The Auth synthetic denial tests and protected health checks do not
establish that a particular live product account is denied.

## Adapter retirement release

Commit `0070973474752df05bfb237acef3d22e53cb979b` removed the retired
Vercel adapters and retained the Cloudflare identity boundary. The
[protected staging deployment](https://github.com/pekay23/raymond-gray-auth/actions/runs/52926980156)
passed its binding and smoke checks. The
[production release](https://github.com/pekay23/raymond-gray-auth/actions/runs/52926720454/attempts/2)
deployed that exact commit and passed protected health and watchdog checks.
The [independent monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/52927475391)
passed afterward. The production gate was disabled again.

The subsequent removal of unused hosted credential-check scripts does not
change the Worker bundle. Its
[main CI](https://github.com/pekay23/raymond-gray-auth/actions/runs/52927899642)
and [browser checks](https://github.com/pekay23/raymond-gray-auth/actions/runs/52927899625)
passed. Supported synthetic and protected Cloudflare checks remain.
