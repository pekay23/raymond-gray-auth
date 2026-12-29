# Auth backup and recovery

## Recovery boundaries

The identity database shares a Neon project with other databases. A branch
restore can copy all databases on the branch. Restrict access to the restored
branch and never connect it to a live application. Keep identity records,
connection strings and recovery links out of logs and repository evidence.

Point-in-time recovery is limited to the configured history window. A manual
snapshot is a separate restore point. Verify both the current window and
snapshot age in the provider console before each release. Scheduled snapshots
may require a paid plan. Review cost and the effect on other databases with
the project owner before changing retention or schedules.

## Restore rehearsal

1. Have the database and identity owners approve the exact restore point,
   isolated branch, access scope, expiry and cleanup owner. Record the
   expected recovery time and acceptable data loss.
2. Restore into a new isolated branch without finalizing or changing the
   production branch. Restrict access and set the approved expiry.
3. Using the approved restricted operator, check schema versions, required
   tables, runtime grants and suspension triggers in the Auth database only.
   Do not select identity records. Run the synthetic restore and authentication
   tests locally with generated data for behavioral coverage.
4. Record only the restore point, metadata check results, elapsed time and
   cleanup confirmation in the restricted operations record.
5. Have the approved owner retire the isolated branch. Do not delete
   existing snapshots or branches as part of this rehearsal.

## Incident response

Stop release promotion and record the current Worker version. Preserve the
production branch and audit history. The database owner must review any
proposed recovery and reconcile writes since the restore point before a
production cutover. Roll back the Worker only to a version compatible with
the retained additive schema. Verify protected health, sign-in, MFA and
logout after recovery. Review product sessions and revocation separately.

See [Neon branching](https://neon.com/docs/introduction/branching) and
[instant restore](https://neon.com/docs/postgres/backup-restore/branch-restore).
