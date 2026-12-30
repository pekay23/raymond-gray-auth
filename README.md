# Raymond Gray Auth

Shared identity provider for Raymond Gray products. The production service runs on Cloudflare Workers with Neon PostgreSQL at [auth.raymond-gray.org](https://auth.raymond-gray.org).

## Start here

- [Identity architecture](docs/architecture.md) defines the service boundary.
- [OIDC client contract](docs/oidc-client-contract.md) defines integration requirements.
- [Production readiness](docs/production-release-readiness.md) records release evidence and gates.
- [Cloudflare rollout](docs/cloudflare-production-rollout.md) describes protected deployment and rollback.
- [Backup and recovery](docs/auth-backup-recovery.md) describes restricted restore rehearsals.

Product roles, site access, vehicle ownership and financial permissions belong to each product. Auth owns central identity, authentication and explicit realm membership.

## Local development

Install the versions of Bun and Node specified in the repository. Use synthetic configuration and isolated local resources only. Do not connect local code to production databases or a live identity provider.

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run test:unit
bun run test:ui
```

Run the synthetic Auth admin locally with `bun run start:admin` and open `http://localhost:4300/admin`. The server binds to loopback and uses an ignored local synthetic database. The retired admin Compose stack is no longer supported.

The historical Keycloak compose and provisioning rehearsal are loopback-only reference environments. See [local persistence verification](docs/verification/local-persistence-2026-11-15.md) for their scope. Never expose the development stack publicly or reuse its credentials in hosted environments.

## Releases

GitHub Actions checks the exact commit, protected staging and schema attestation before an authorized production deployment. The production deployment gate is disabled between releases. Preserve existing secrets and routes, record a rollback version and verify the protected health probe and watchdog. Follow the [release checklist](docs/production-release-readiness.md) for owner approvals, synthetic browser checks and separately approved live delivery checks.

Never commit credentials, connection strings, identity records or recovery links. Use the approved provider secret store for hosted configuration.
