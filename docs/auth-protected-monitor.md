# Protected Auth health monitoring

## Scope

The proposed hourly GitHub Actions monitor calls the existing Cloudflare
release probe using a short-lived GitHub OIDC token. It checks schema
readiness, an anonymous session and OIDC discovery through the existing
service binding. The probe returns only a health boolean and never forwards
caller cookies, paths or credentials. It does not test interactive sign-in.

The additional trust is limited to this repository's main branch, the exact
`auth-health-monitor.yml` workflow, the `auth-monitoring` environment and
schedule or manual-dispatch events. The existing release workflow remains
authorized. No new shared secret or database access is required.

A failed check opens one GitHub issue per outstanding incident. This repository
is public, so the issue title, failure notice and workflow link are public.
No tokens, response bodies, account identifiers or private logs are included.
Subscribe to repository issue notifications and assign an operational owner
before enabling it. GitHub schedules may be delayed. Investigate the workflow run
and Worker logs, then close the issue after recovery.

## Approval and rollout

1. Review the exact commit, probe trust claims, workflow permissions and
   issue audience. Keep `AUTH_MONITOR_ENABLED` unset or false.
2. Record the current Auth and release-probe Worker versions. Verify the
   existing production schema attestation and restore point.
3. Approve the normal exact-commit staging and production release plan.
   Merge, deploy exact-main to protected staging and verify all checks.
4. Enable the production release gate only for that approved commit.
   Deploy through the existing workflow and verify the release probe.
   Disable the production gate afterward.
5. Review the dedicated `auth-monitoring` environment. Enable
   `AUTH_MONITOR_ENABLED` only after the new probe is active. Run the
   monitor manually from main and confirm the protected check succeeds.
   Verify the first scheduled run and the incident notification ownership.

## Rollback

Disable `AUTH_MONITOR_ENABLED` first. Restore the recorded probe and Auth
Worker versions if required, using the approved Cloudflare rollback
procedure. Keep existing database migrations. Confirm the release probe
still works and review any open incident before re-enabling monitoring.
