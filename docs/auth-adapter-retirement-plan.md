# Auth adapter retirement

## Scope

Remove the retired Vercel entry point and hosted seed utilities. Cloudflare
remains the only supported hosted entry point. The shared Better Auth
configuration, dedicated database, issuer, clients and provider bindings
remain unchanged. Simplify the staging adapter to its existing restricted
Cloudflare mode.

## Verification and promotion

1. Run lint, typecheck, synthetic unit tests, browser checks and security scans.
2. Verify the exact merged commit in protected Auth staging. Check the
   restricted fixture scope, sign-in, discovery and readiness.
3. Review the staging result and production authorization before enabling the
   protected production gate. The workflow records the previous Worker
   version, deploys only the verified commit and checks protected health.
4. Disable the deployment gate after promotion. No database migration,
   credential, DNS or user changes are part of this work.

## Rollback

Revert the source change through the normal review path. If production
health fails after promotion, the release workflow restores the recorded
previous Worker version and checks its health. Keep the existing schema
and bindings unchanged.
