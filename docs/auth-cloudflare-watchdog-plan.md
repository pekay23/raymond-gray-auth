# Cloudflare Auth watchdog rollout plan

## Purpose and limits

GitHub's protected monitor passed manual checks, but no scheduled runs appeared
across multiple hourly windows, including after a cron refresh. Add an independent
hourly Cloudflare Cron Trigger on a dedicated Worker. Keep the GitHub monitor
and its existing issue alerts enabled.

The new Worker has no public route, workers.dev endpoint or preview URL. Its
only binding is the existing Auth Worker. It checks anonymous schema readiness,
session and OIDC discovery using the existing release-health validator. It does
not read credentials, write identity records, send email or test interactive
sign-in. Failures throw a fixed message for Cloudflare Issues. Request bodies
and response contents are never logged. Worker logs and traces remain disabled.

Cloudflare Issues provides a dashboard record. No Issues automation destination
is currently configured in this account, so this plan does not promise an
outbound notification for a Cloudflare-only failure. Adding a destination
requires separate approval of its audience and diagnostic data.

## Approval and rollout

1. Review the exact PR and its CI, security, browser and staging results.
   Record the current Auth and release-probe deployment versions. Confirm
   that the watchdog name is unused and the production schema attestation is 5.
2. Merge the reviewed PR and deploy the exact main commit to protected staging.
   The watchdog is only bundled in staging. Its production binding and cron
   must never be deployed as part of the staging job.
3. Obtain explicit approval for creating `raymond-gray-auth-watchdog` in the
   existing Cloudflare account. Enable the protected production release gate
   for that exact commit only and run the normal production workflow after
   staging succeeds. The workflow deploys the existing Auth and probe bundles,
   verifies Auth health, creates the watchdog and reads back its cron schedule.
4. Disable the production release gate immediately afterward. Verify the
   watchdog deployment has no public routes or URL, the binding is correct,
   and the first actual Cron Event succeeds. Cloudflare can take up to
   15 minutes to propagate trigger changes. Record the event outcome.
5. Separately approve an incident notification destination and its data
   handling before configuring an Issues automation. Verify delivery using
   an approved synthetic incident. Until then, monitor the Issues dashboard
   and retain the GitHub issue-alert path.

## Rollback

Disable the watchdog by deploying the reviewed configuration with
`triggers.crons` set to an empty array through the protected release path.
Removing code or rolling back a Worker alone does not establish that the
trigger was removed. Verify the schedule API returns no triggers. Restore
recorded Auth/probe versions if their deployment failed health verification.
Keep identity data and migrations unchanged. Review any Cloudflare Issues
before re-enabling the watchdog.

## References

- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Cloudflare Workers Issues](https://developers.cloudflare.com/workers/observability/issues/)
- [Issues automations](https://developers.cloudflare.com/workers/observability/issues/automations/)
