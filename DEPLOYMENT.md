# Raymond Gray Auth deployment guide

The current Auth service runs Better Auth on Cloudflare Workers with a dedicated
Neon identity database. The issuer is `https://auth.raymond-gray.org/api/auth`.
Use the protected GitHub release workflow and the [production rollout plan](docs/cloudflare-production-rollout.md).

The VMMS production client is the managed registration configured by the VMMS
service. Its exact callback is `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`
and its logout callback is `https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback`.
Do not add wildcard callbacks. See the [OIDC contract](docs/oidc-client-contract.md)
for verification limits and separate registrations for each environment.

## Local development

The local compose stack binds to loopback and imports only the synthetic `raymond-gray-dev` realm. It is not a production deployment or a source for production client settings.

```bash
python scripts/init-local-env.py
docker compose up -d
python scripts/verify-local-realm.py
python scripts/register-local-vmms-client.py
python scripts/provision-local-vmms-test-user.py
```

Never forward the local ports or place the local stack behind a public proxy. Use only synthetic identities in this stack.

## Upgrades and release

The production Dockerfile is pinned to Keycloak 26.8.2 to match the current local verification image. Before deploying an upgrade, take and verify a restorable database backup, review the [official Keycloak upgrade guide](https://www.keycloak.org/docs/26.8.2/upgrading/), test the realm, Google broker, passkeys, client redirects, logout and recovery in an isolated environment, and prepare rollback. The production database must not be upgraded by an unreviewed push.

Set database, bootstrap-admin, proxy, hostname and client-secret values in the hosting provider's secret store. Do not commit provider exports, local environment files, SQL debugging scripts, screenshots containing account data or secrets. Restrict the admin console and admin API to authorized operators; app clients must never receive admin credentials.

## Credential hygiene

Several local one-off scripts were reported to contain a production database password. They are excluded from releases and must not be run or committed. Treat the credential as exposed: rotate it through the hosting/database control plane, update Keycloak's secret store, verify service health and login, then remove or secure the local scripts. Do not put the replacement value in this repository. Rotation and a production backup/restore drill remain unverified.

## Verification record

See [production OIDC preflight](docs/verification/production-oidc-preflight-2026-11-14.md) for the public discovery and redirect checks, their scope and remaining account-level checks. Local passkey, theme and persistence checks are recorded under `docs/verification/` and do not prove production authentication or recovery.
