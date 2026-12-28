# Central identity suspension and lost-factor recovery

## Scope and authorization

The identity owner may suspend or reinstate a central identity after fresh
MFA. Suspension revokes stored OAuth tokens and identity sessions. It does
not revoke independent application sessions or already-issued offline JWTs.
Application owners must enforce their own revocation and expiry policies.

Lost-all-factor recovery requires the identity owner and a different
authorized identity administrator, each with fresh MFA. Both must independently
verify the person using approved personnel records and live identity
verification. Keep evidence in the restricted case system. Enter only an opaque
CASE reference in Auth. Never upload identity documents, passwords or factors.

The owner requests recovery in Admin → Accounts. A different reviewer opens
the pending request and attests to independent verification. Approval removes
TOTP and passkeys, revokes sessions and stored tokens, and leaves the identity
suspended. The owner must review the completed case and reinstate separately.
The person then signs in with an existing trusted login method and enrolls a
new factor. If the login method is also compromised, retain suspension and
escalate to the identity owner. Recovery does not reset passwords or unlink
external providers. Recovery of the owner account itself requires the
independently reviewed emergency process.

## Release procedure

This change requires migration 006. The identity and database owners must
review the exact commit, SQL, grants, rollback and recovery procedure before
any hosted change. No credentials, DNS, sender or product settings change.

1. Verify backup and an approved isolated restore, record the current Worker
   version and confirm the restricted runtime role. Review the five-second
   migration lock timeout and schedule a maintenance window if needed.
2. The database owner applies 006 only to the isolated
   `identity_preview_runtime` / `cloudflare_migration_fixture` schema first,
   with its search path restricted to that schema. The migration checks scope
   and grants the selected runtime role only the required privileges. Verify
   readiness, schema version 6, enabled triggers and restricted grants.
3. Deploy the exact reviewed staging commit through the protected workflow.
   Exercise synthetic suspension, token and session revocation, two distinct
   fresh-MFA reviewers, audit failure rollback, reinstatement, factor
   reenrollment, OIDC and sign-out. Check that no private case evidence or
   credentials appear in logs.
4. After owner approval, the database owner applies the same additive migration
   to the dedicated `raymond_gray_auth_managed` public schema. Verify schema
   and grants using restricted metadata. Only then attest schema version 6 in
   the protected production environment and enable the existing release gate
   for the exact staged commit.
5. Verify protected production health and watchdog checks, then disable the
   release gate. Exercise real account recovery only with separately approved
   case participants. Retain the restricted review and rollback records.

## Rollback

Stop promotion on any failed check. Restore the recorded compatible Worker
through the protected workflow. Retain migration 006, audit records, revoked
tokens and suspension state. Before rolling back, verify that session and
token issuance guards remain enabled. If the previous Worker cannot safely
honor the suspension boundary, keep affected authentication unavailable and
escalate to the identity owner. Never restore deleted factors automatically.
