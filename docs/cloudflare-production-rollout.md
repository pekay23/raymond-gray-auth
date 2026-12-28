# Cloudflare production rollout

## Scope

Deploy the checked main commit to the existing `raymond-gray-auth` Worker using the committed production configuration. Preserve existing routes, secrets and runtime variables. This rollout does not provision users, change DNS or rotate credentials.

## Review and approval

Before enabling deployment, the service owner must review this plan and record approval in the change review. Restrict deployments to `main` where supported. Set the environment variable `AUTH_PRODUCTION_DEPLOY_ENABLED` to `true` only after that review. Configure the Cloudflare account ID variable and a narrowly scoped Cloudflare API token secret through the approved secret store.

Required environment reviewers for private repositories require GitHub Enterprise. On plans without this feature, the approval flag is an administrative release control. Protect changes to the workflow and rollout plan through repository access and pull-request review where available. The flag authorizes subsequent successful main builds until it is disabled. It does not provide per-deployment approval.

The workflow fails closed when the approval variable or configuration is missing. Review and flag changes must be performed by an authorized administrator.

## Gates

The production job waits for CI, the isolated staging verification and synthetic browser checks on the same commit. It validates the Worker name, mode, account and private preview settings, builds the assets, and performs a Wrangler dry run before deployment. Existing runtime secrets and variables are retained.

## Verification and rollback

Review the deployment listing and the authorized service health checks after rollout. If verification fails, use the reviewed Cloudflare rollback procedure to restore the prior Worker deployment. Investigate before retrying. Full interactive OIDC and MFA verification remains part of the service owner's production acceptance process.

## Disabled release gate

The production workflow still runs CI, browser and staging-artifact checks
on main. The protected `AUTH_PRODUCTION_DEPLOY_ENABLED` value must be exactly
`true` or `false`. When false, the job records that deployment was skipped
and does not access Cloudflare deployment credentials. An absent or invalid
value fails the job.

When true, the existing exact-commit protected staging check, schema
attestation, bundle validation, rollback capture and post-deployment health
verification remain mandatory. Enable the gate only for an approved release
and disable it after verification.
