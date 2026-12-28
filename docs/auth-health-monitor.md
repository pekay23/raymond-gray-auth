# Auth public health monitoring

The scheduled GitHub Actions workflow checks the public readiness endpoint,
anonymous session and OIDC discovery once per hour. It uses the same
bounded retry and response validation as the release health check. It sends
no credentials or cookies. GitHub can delay scheduled runs.

A failed check opens one incident issue per outstanding incident. An edge
challenge is inconclusive about origin health and requires investigation.
Subscribe to repository Actions and issue notifications to receive alerts.
The workflow needs permission to create issues. It does not change
Cloudflare security rules or trigger a deployment.

## Response

1. Inspect the failed workflow and distinguish a challenge, network error,
   unexpected response and application failure.
2. Inspect Cloudflare Worker logs and deployment status. Compare the active
   version with the last successful production release. Avoid copying
   credentials, cookies or tokens into an issue.
3. Use the protected release probe and rollback procedure in
   [the production rollout plan](cloudflare-production-rollout.md) when
   the application is unhealthy. Preserve additive database migrations.
4. Verify public health after recovery and close the incident issue with
   the resolution. Escalate recurring edge challenges to the Cloudflare
   owner for an independently reviewed monitoring plan.

This monitor covers public reachability and metadata. It does not exercise
interactive sign-in or replace the protected release probe.
