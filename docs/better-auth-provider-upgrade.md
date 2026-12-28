# Better Auth provider upgrade

This candidate upgrades the Auth Worker and browser passkey client from
1.8.0-beta.10 to 1.8.0-beta.13. The pinned version is a prerelease.
The generated schema adds two nullable fields. Migration 005 adds them to
existing databases without changing existing registrations or credentials.

## Review and staging

1. Review the exact commit, generated schema difference and migration 005.
2. On the isolated Auth staging database, record a restore point and apply
   005 as the migration owner. Verify versions 2–5, the two column types and
   runtime access to both provider tables. Do not grant broader privileges.
3. Deploy that exact commit to protected staging after CI passes. Verify
   readiness, OIDC discovery, synthetic code/PKCE and logout, MFA, recovery
   and passkey flows. Retire synthetic fixtures after testing.

## Production and rollback

1. Obtain explicit identity and database owner approval for this exact
   migration and commit. Record the backup/restore point and previous
   Worker version. Check the existing runtime table privileges.
2. The database owner applies only 005 with its five-second lock timeout.
   Verify version 5 and both nullable text columns. Stop if verification fails.
3. Set the protected schema attestation to 5 and enable the production gate
   only for the approved release. Promote only after exact-commit staging
   and CI pass. Verify the release probe and public sign-in, session and
   discovery endpoints. Disable the deployment gate afterward.
4. On failure restore the recorded Worker version. Keep the additive
   columns and migration history. Verify health and review telemetry.
   Escalate database recovery to the database owner if necessary.
