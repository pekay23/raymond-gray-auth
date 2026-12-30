# Optional MFA enrollment release

## Scope

Remove mandatory authenticator enrollment from ordinary OIDC sign-in.
Better Auth continues to challenge enrolled users after password sign-in.
Passkeys complete a single user-verified WebAuthn ceremony. Protected
administration retains fresh MFA checks. Present passkeys before email/password
and Google sign-in.

## Review and verification

This change affects the Auth Worker and its static assets only. It requires
no schema migration, DNS change, credential rotation, user provisioning,
or product authorization changes. Verify the exact commit through CI, browser
checks and protected Auth staging. Exercise unenrolled password login,
enrolled password challenge, single-step passkey login, OIDC consent,
PKCE, realm denial and session revocation.

## Promotion and rollback

Use the existing auth-production environment and production release workflow.
Require the successful staging deployment for the exact commit and the
explicit production deployment gate. Record the previous Worker version
before deployment. Verify protected release health and the watchdog after
deployment. The release workflow restores the previous Worker version if
post-deployment verification fails. If sign-in regressions appear, restore
the recorded version using the approved rollback procedure.

Production promotion requires the identity service owner's review of this
plan and the protected environment authorization. Keep the deployment gate
disabled after the release.
