# Shared-auth provisioning staging verification

**Date:** 15 November 2026  
**Result:** The original invitation rehearsal passed with broad `manage-users` access and is not an acceptable final permission design. Hardened FGAP v2 rehearsal checks pass through API invitation delivery, but the complete run has not yet passed. Enrollment completion, VMMS caller integration and production operations remain unverified.

## Verified

- `node --check provisioning/test/real-services-stage.mjs` passed.
- `npm run test:provisioning`: 14 passed, one PostgreSQL test skipped because no test URL was configured, zero failed.
- Earlier `npm run test:provisioning:staging`: passed against isolated Keycloak 26.8.2, a dedicated PostgreSQL database, and local Mailpit. This was before the runtime/migration role split.
- `npm run test:provisioning:staging` after the role split: runtime database privilege checks pass. The FGAP v2 admin token has no realm-management roles; Keycloak allows access to the dedicated group and denies unrelated user reads, password resets, and client listing. The service created and delivered a synthetic invitation. A test assertion then tried a realm-wide user lookup, which is correctly denied; the assertion now reads only the dedicated group members. The next full run exceeded the 10-minute discovery readiness bound while Keycloak migrated a fresh database. Its exact synthetic project and volumes were removed. The complete rehearsal must be rerun.
- `npm run test:provisioning:postgres`: one PostgreSQL integration test passed with separate migration and runtime roles.
- Runtime privilege checks passed in the full staging harness.
- Keycloak Admin REST preflight returned 200 for the realm and users endpoints. The provisioning service account had only the directly assigned `query-users`, `view-users` and `manage-users` roles, explicit role scopes, `fullScopeAllowed=false`, and the default `kc-admin-api` client scope.
- The synthetic worker token had the configured issuer, `vmms-provisioning-api` audience, `identity.invite` permission, and 300-second lifetime.
- The test captured the invitation in Mailpit, confirmed the status endpoint did not expose the recipient identity, and verified fixed expiry, exactly one permitted resend, and rejection of a second resend.
- `npm audit --omit=dev --audit-level=high` previously reported zero vulnerabilities. No dependency changed in the staging fixes.
- `git diff --check` passes with Git line-ending notices only.

## Keycloak 26.8.2 finding

The first Admin REST preflight returned HTTP 401 even though the token had the expected issuer, direct management roles and the `security-admin-console`/`realm-management` audiences. The [Keycloak 26.8.2 upgrade guide](https://www.keycloak.org/docs/26.8.2/upgrading/) documents a new Admin API audience check: custom service-account clients must carry the built-in `kc-admin-api` scope as well as its API audience. Assigning that default scope fixed the isolated preflight without adding a realm-wide administrator grant. The fixture also disables deprecated Full Scope Allowed and lists only required role-scope mappings.

The staging harness now uses bounded asynchronous Docker commands, minimal allowlisted child environments, and a loopback-only API bind by default. Compose receives only synthetic run secrets and ports; it no longer relies on a generated env file. Startup bounds were extended after this host took several minutes to initialize Keycloak. Failed projects were removed by their exact generated Compose project names; no unrelated containers, real identities, production settings or messages were changed. Controlled signal cleanup still needs verification.

## Not verified

- A recipient opening the captured action link and completing email verification/password enrollment through Keycloak.
- VMMS receiving and verifying the completed issuer/subject, linking it to an approved local person, or applying site membership and role grants.
- Browser sign-in/sign-out, callback, account recovery, passkey or Google sign-in against this provisioning setup.
- Production sender, public callback, edge/network isolation, hosting, secret-manager integration, backup/restore or operational recovery.
- Production invitations, real accounts, DNS changes, deployments or production role grants.

The temporary local stage environment is torn down after every run. The test is synthetic and is not evidence of a production deployment or user acceptance.

## Remaining release gates

1. Add and verify a synthetic enrollment completion path, including one-time action-link use, email verification and password enrollment; keep any identity details local to the test.
2. Rerun full staging with the corrected group-only verification query and longer startup bound; verify cleanup.
3. Review the residual permission boundary: FGAP `manage-members` permits management of accounts in the dedicated VMMS group while they remain members. Verify role assignment and group assignment denials, and remove pending identities from this group after enrollment/expiry before production.
4. Integrate the VMMS worker and repeat staging authorization, idempotency, existing-identity manual review, account linking, callback, logout, recovery and role/site isolation checks.
5. Review the exact production service-auth, issuer/client, callback, sender, secret storage, monitoring and recovery configuration before deployment or real invitations.
6. Review the exact production account operation separately. No production change is authorized by this staging record.
