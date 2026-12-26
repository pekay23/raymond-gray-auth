# Cloudflare production rollout

## Scope

Deploy the checked main commit to the existing `raymond-gray-auth` Worker using the committed production configuration. Preserve existing routes, secrets and runtime variables. This rollout does not provision users, change DNS or rotate credentials.

## Review and approval

Before enabling deployment, the service owner must review this plan and configure the GitHub `auth-production` environment with required reviewers. Restrict deployments to `main`. Set the environment variable `AUTH_PRODUCTION_DEPLOY_ENABLED` to `true` only after that review. Configure the environment's existing Cloudflare account ID variable and a narrowly scoped Cloudflare API token secret through the approved secret store.

The workflow fails closed when the approval variable or configuration is missing. GitHub environment protection must be configured by an authorized administrator. The repository cannot enforce reviewer configuration by itself.

## Gates

The production job waits for CI, the isolated staging verification and synthetic browser checks on the same commit. It validates the Worker name, mode, account and private preview settings, builds the assets, and performs a Wrangler dry run before deployment. Existing runtime secrets and variables are retained.

## Verification and rollback

Review the deployment listing and the authorized service health checks after rollout. If verification fails, use the reviewed Cloudflare rollback procedure to restore the prior Worker deployment. Investigate before retrying. Full interactive OIDC and MFA verification remains part of the service owner's production acceptance process.
