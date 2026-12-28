# Auth release probe hosting plan

## Reason

GitHub-hosted release runners can receive Cloudflare edge challenges on the public Auth domain. The public health check then cannot establish application health. The release workflow restores the previous Worker when this happens.

## Scope

Create the Cloudflare Worker `raymond-gray-auth-release-probe` in the existing Auth account. Its only binding to production is the `AUTH` service binding to `raymond-gray-auth`. The workers.dev endpoint accepts only POST /verify, verifies GitHub OIDC signatures and requires this repository, its immutable repository ID, the main branch, the production environment, a push event and the exact production workflow. No shared credential or production secret is added.

The probe makes three fixed anonymous GET requests through the service binding. It verifies schema readiness, a null anonymous session and the expected OIDC issuer and endpoint metadata. It returns only a health boolean. It never forwards authorization headers, cookies, caller paths or request bodies to Auth. Public Auth routing and security rules remain unchanged. Request logging is disabled for the probe.

## Rollout

1. Review the probe code, trust claims, service binding and this hosting plan with the identity service owner. Confirm the existing Cloudflare deployment token can manage the named Worker.
2. Run synthetic JWT and health tests, lint, typecheck, security scans, browser tests and protected staging for the exact release commit.
3. After owner approval, enable the production deployment gate. The workflow validates and deploys the probe before recording the current production version and deploying Auth.
4. Verify the internal health check and independently check public sign-in, session and discovery from an authorized network. Review deployment and error telemetry.

## Rollback

The workflow restores the recorded Auth version if post-deployment health fails. Disable the production deployment flag to stop further promotions. The probe has no access to user data through its interface. If its hosting is no longer required, the account owner can remove the named Worker after reviewing its bindings. The additive database migration remains in place.
