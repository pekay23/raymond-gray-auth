# Identity disablement and lost-factor recovery

Status: implementation proposal. Production enablement requires identity and
database owner review. No production accounts, factors or credentials are
changed by this document.

## Current boundary

Realm suspension denies new authorization for that realm and revokes stored
OAuth tokens. Session revocation is audited. Neither action durably disables
the central identity. Existing relying-party sessions and offline JWTs may
remain valid. An account with no remaining factor cannot use email alone to
bypass MFA.

## Proposed implementation

1. Add an additive migration for central account status keyed by immutable user
   ID, with active/suspended state, reason category, actor and timestamps.
   Keep existing users active by default. Restrict runtime grants and append
   changes to the existing immutable audit table. Require schema readiness
   and update the protected schema attestation before enabling the feature.
2. Add an owner-authorized, fresh-MFA administrative action with explicit
   confirmation, reason category and CSRF protection. Lock the target status
   row, record the change and revoke stored sessions, OAuth refresh tokens and
   access tokens. Make retries idempotent and expose partial failures to the
   operator. Prevent self-suspension without an independently approved
   emergency procedure.
3. Enforce status at session creation and on authenticated request paths,
   including social and passkey sign-in, MFA, account mutations, OIDC
   authorization and token refresh. Fail closed on unavailable status storage.
   Review concurrent issuance and suspension under the same locking contract.
   Test direct provider endpoints as well as the managed UI. Existing offline
   tokens and application sessions require relying-party enforcement and
   revocation confirmation. Document their maximum remaining lifetime.
4. Design administrator-assisted factor recovery separately. Require an
   independently verified identity, a second authorized reviewer and a
   recorded case reference. Use maintained Better Auth factor APIs where
   supported. Revoke affected sessions and tokens, invalidate compromised
   factors, require enrollment of a new factor and audit each outcome.
   Never accept an email link or a matching email as proof of identity.
   Keep the operation disabled until the proofing and recovery process is
   approved and rehearsed. Do not introduce an automatic bypass.
5. Test with synthetic identities and clients. Cover denied administrators,
   stale MFA, suspended password/social/passkey paths, existing sessions,
   refresh and authorization, concurrent issuance, audit failure, reinstatement,
   independent realm access, and partial revocation. Verify that reinstatement
   does not restore revoked sessions or tokens. Exercise recovery and factor
   replacement with a private synthetic fixture.

## Release and rollback

The database owner reviews the additive migration, grants, lock timeout,
backup and isolated restore evidence. The identity owner reviews the
authorization and recovery procedure. Apply migrations only through the
approved database-owner process. Stage the exact reviewed commit against
isolated data, run CI and browser checks, and record the previous Worker
version before protected promotion.

On failure, disable promotion and restore the recorded compatible Worker.
Retain additive schema and audit records. Reconcile any suspended accounts
and pending revocations with the identity owner before rollback, since an old
Worker may not enforce the new status. If enforcement cannot be maintained,
keep the affected service unavailable until a compatible version is restored.
No DNS, provider credential or mail configuration changes are proposed.

## Owner decisions

The requested authorization model is the identity owner plus a second
authorized reviewer after independent identity proofing. Confirm the specific
proofing authority, reviewer coverage, emergency administrator access, maximum
acceptable token lifetime and relying-party revocation responsibilities before
enabling recovery. The database owner must approve any isolated
production restore and its retention and cleanup. Record approvals and
rehearsal evidence in the restricted operations record.
