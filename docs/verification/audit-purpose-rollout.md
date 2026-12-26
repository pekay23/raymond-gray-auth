# Audit lookup migration rollout

The subject lookup writes its required purpose to `managedIdentityAudit.purpose`. Installations that applied the original migration 002 before that column was introduced need migration 003.

## Production review and execution

1. Have the identity database owner review `identity/beta-evaluation/migrations/003_audit_lookup_purpose.sql` and confirm the target is the dedicated managed identity database.
2. Verify the audit table exists and check whether the `purpose` column and migration marker 3 already exist. If the column has a different definition, stop for review.
3. Using the authorized database owner connection, apply migration 003 once. It adds the column with a default for existing records and records marker 3 in one transaction. The five-second lock timeout aborts the transaction if the table is busy.
4. Verify marker 3, the column definition and the runtime role's existing insert-only audit privileges. Test an authorized fresh-MFA admin lookup with a real purpose and confirm the audit entry.
5. If deployment fails, investigate before retrying. The migration is idempotent. Leave the additive column in place if application rollback is needed to preserve audit records.

Production application of this migration requires an authorized database owner and reviewed rollout. No production database connection is made by the local tests.
