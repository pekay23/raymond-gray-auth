# Client operation rollout

Migration 004 adds a durable record of client rotations and edits. The application records intent before calling the identity provider. A failed or interrupted provider call leaves the operation pending. Successful changes return their result once, including the new secret when applicable. If the audit write fails, the pending record blocks further changes until an administrator independently verifies the provider state and resolves it in Settings. Never store a secret in the resolution reason.

## Staging verification

1. Review the migration and permissions with the database owner. Apply it to an isolated staging database with a backup and verify the runtime role has select, insert and update on the new table.
2. Deploy the matching immutable build to protected staging. Verify a synthetic client edit and rotation, audit entries, and the new secret's one-time display. Synchronize the synthetic relying party.
3. Simulate an audit failure and interrupted provider response. Verify pending operations block retries and resolution requires fresh administrator MFA and an explicit reason.
4. Check login, MFA, recovery, portal navigation and logout. Retire synthetic fixtures and record results.

## Production and rollback

Production requires a reviewed database change plan, backup and explicit approval before applying the additive migration. Verify the schema and grants before deploying the matching build. Keep the previous Worker version available for rollback. The previous build can run with the additional table present. Preserve pending records and audit history during rollback. Never rotate a production client as a smoke test. Reconcile any pending operations with the application owner before retrying.

The production workflow requires the protected environment variable
`AUTH_PRODUCTION_SCHEMA_VERSION` to equal `4` after the database owner verifies
the migration and runtime grants. This is an operator attestation. The deployed
readiness endpoint independently checks migration versions, the audit column
and runtime table privileges. The endpoint returns only an HTTP status.
On a failed post-deployment check, stop rollout and use the previous Worker
version under the reviewed rollback procedure.
