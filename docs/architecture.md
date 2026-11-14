# Shared Identity Service Architecture

Status: accepted local implementation baseline; 8 November 2026. Production environment and operator are not selected.

## Purpose

Operate a standards-based identity provider for the Raymond Gray product family at the future canonical origin `https://auth.raymond-gray.org`. Start with a local-only service and synthetic identities. One provider account can authenticate to multiple products, but each product retains its own account mapping, session and authorization data.

## Service boundary

Keycloak handles authentication credentials, Google federation, WebAuthn passkeys, central sessions and OIDC protocol endpoints. Product APIs validate the OIDC result at their own backend and resolve the immutable `(issuer, subject)` into a product-local user. Keycloak does not store or decide product staff roles, vehicle ownership, customer access, site membership, competency authority, work-order permissions or financial permissions.

## Authentication methods

- Password with identifier as a fallback method, managed only by Keycloak.
- Google OIDC broker as the primary federated option after a Google OAuth project and exact callback are configured.
- Passkeys using Keycloak WebAuthn passwordless flow, configured with user verification required and the exact environment RP ID/origin.
- No public registration or same-email auto-link. Identities are provisioned through an approved invitation/process. Email is not a stable subject identifier.

## Login theme

The local realm uses the Raymond Gray `keycloak.v2` login theme, which inherits Keycloak's authentication templates and adds a project-owned stylesheet and existing approved brand/workshop assets. Password, WebAuthn/passkey and configured provider flows remain owned by Keycloak; never replace them with custom credential or challenge code. Google appears only when its identity provider is configured. The 11-profile local browser check and its limits are recorded in [login-theme verification](verification/login-theme-2026-11-11.md); rerun it on theme or Keycloak upgrades.

## OIDC client model

- Web apps use confidential server-side clients and Authorization Code + PKCE S256. The callback handler keeps tokens server-side and creates a host-only app session.
- Native apps use system-browser Authorization Code + PKCE and distinct public client registrations. Store credentials only in the operating system's secure storage.
- Register exact redirect and logout URIs separately for each product and environment. No wildcard origins, shared secrets or implicit/password grant.
- Scope is limited to `openid`, `profile`, `email` unless a separately reviewed requirement needs more.
- Apps validate issuer, audience, signature, expiration, state, nonce, PKCE and redirect URI using a maintained OIDC library. They never read this service's database.

## Failure and revocation

Product endpoints deny access if identity cannot be validated or the product account/grant is missing, suspended, stale or revoked. Central sign-out ends the central provider session; every product also clears its own session. Account disablement and passkey loss need a documented revocation route and product session invalidation. No local-only bypass is enabled. An emergency break-glass path, if needed, requires its own approval, audit and drill.

## Operations

Local compose is loopback-only and uses Keycloak `start-dev` with synthetic data. Production is deployed on Railway from the repository `Dockerfile`, running Keycloak `start --optimized` against a managed Railway PostgreSQL database, with public HTTPS terminating at Cloudflare. See [DEPLOYMENT.md](../DEPLOYMENT.md).

Production needs encrypted backups/restore drills, persistent application runtime, fixed hostname, strict proxy-header handling, restricted administration plane, monitoring, rate/abuse controls, upgrades rehearsed on staging, and incident response ownership. Keep the admin console/API off the public login surface where feasible. Store secrets in an external secret manager, never in this repository or a product `.env`.

## Deployment

Railway is the active deployment target. Keycloak runs as a Railway service from the
repository `Dockerfile` (`start --optimized --http-enabled=true --import-realm`)
against Railway PostgreSQL. Cloudflare DNS already points `auth.raymond-gray.org` at
the Railway service with Full (strict) TLS. See [DEPLOYMENT.md](../DEPLOYMENT.md).

The admin console is reachable at `https://auth.raymond-gray.org/admin`. Realm and
client configuration for production is performed through the admin console or the
admin REST API, not by editing JSON on disk; the local
`realm-import/raymond-gray-dev-realm.json` is the development baseline only.

## Supported client inventory

See [OIDC client contract](oidc-client-contract.md). First client is VMMS web. Additional products join after their protected routes and authorization model are inspected. Windows, macOS, iOS/iPadOS, Android, HarmonyOS and Linux use browsers first; native registrations are deferred to device-specific delivery decisions.

## Verification gate

Do not call the service production-ready until CI and staging prove the configured Keycloak release, PostgreSQL migration/restore, OIDC security failures, Google broker, invitation policy, passkey user verification, session revocation, admin isolation, monitoring/alerts, upgrades and outage response. A local container's health endpoint proves only local process readiness.

The disposable local identity realm's restart persistence and project-scoped cleanup are separately tested by [`npm run test:persistence`](verification/local-persistence-2026-11-11.md). This is not production backup/restore evidence.

## Evidence links

- [Keycloak OIDC flows](https://www.keycloak.org/securing-apps/oidc-layers)
- [Keycloak passkeys](https://www.keycloak.org/docs/latest/server_admin/#passkeys)
- [Keycloak production deployment](https://www.keycloak.org/server/configuration-production)
- [Keycloak hostname/proxy settings](https://www.keycloak.org/server/hostname)
- [Keycloak download/release](https://www.keycloak.org/downloads)
