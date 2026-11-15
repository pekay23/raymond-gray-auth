# Shared Identity Service Architecture

Status: shared Keycloak service is live at `auth.raymond-gray.org`. Public OIDC discovery and the VMMS authorization redirect were checked on 14 November 2026. Full production account sign-in, callback, logout and recovery remain unverified.

## Purpose

Operate a standards-based identity provider for Raymond Gray products at `https://auth.raymond-gray.org`. Local development uses synthetic identities. A provider account can authenticate to multiple products, but each product retains its own account mapping, session and authorization data.

## Service boundary

Keycloak handles authentication credentials, Google federation, WebAuthn passkeys, central sessions and OIDC protocol endpoints. Product APIs validate the OIDC result at their own backend and resolve the immutable `(issuer, subject)` into a product-local user. Keycloak does not store or decide product staff roles, vehicle ownership, customer access, site membership, competency authority, work-order permissions or financial permissions.

## Authentication methods

- Password with identifier as a fallback method, managed only by Keycloak.
- Google OIDC broker as the primary federated option after a Google OAuth project and exact callback are configured.
- Passkeys using Keycloak WebAuthn passwordless flow, configured with user verification required and the exact environment RP ID/origin.
- No public registration or same-email auto-link. Identities are provisioned through an approved invitation/process. Email is not a stable subject identifier.
- The proposed product-facing account-provisioning flow is documented in [user provisioning plan](user-provisioning-plan.md). It remains disabled until owner review, staging verification, and a separate production readiness decision.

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

Local compose is loopback-only and uses Keycloak `start-dev` with synthetic data. Production issuer discovery and the sign-in page respond at the selected HTTPS origin. The underlying runtime, PostgreSQL persistence, backups, provider configuration and recovery have not been independently verified in this preflight. Exact infrastructure values belong in the provider control plane and secret store. See [DEPLOYMENT.md](../DEPLOYMENT.md).

Production needs encrypted backups/restore drills, persistent application runtime, fixed hostname, strict proxy-header handling, restricted administration plane, monitoring, rate/abuse controls, upgrades rehearsed on staging, and incident response ownership. Keep the admin console/API off the public login surface where feasible. Store secrets in an external secret manager, never in this repository or a product `.env`.

## Deployment

Keycloak is built from the repository Dockerfile and configured in the hosting control plane. Production realm and client settings are managed by authorized operators; local realm JSON is development-only. Public discovery and the VMMS callback allowlist were verified, but the admin console and API are for authorized operators only.

## Supported client inventory

See [OIDC client contract](oidc-client-contract.md). VMMS has a production web client whose exact sign-in redirect passed a public authorization-start check. The other product clients remain separate registrations, to be created only after each app provides exact callback and logout routes. Windows, macOS, iOS/iPadOS, Android, HarmonyOS and Linux use browsers first; native registrations are deferred to device-specific delivery decisions.

## Verification gate

Do not call the service fully production-ready until an approved account completes sign-in and sign-out, passkey and Google options are confirmed for production, credential rotation and backup/restore are verified, admin access is isolated, monitoring and outage response are exercised, and the current Keycloak upgrade is rehearsed. Public discovery and redirect allowlisting prove only the authorization-start boundary.

The disposable local identity realm's restart persistence and project-scoped cleanup are separately tested by [`npm run test:persistence`](verification/local-persistence-2026-11-15.md). This is not production backup/restore evidence.

## Evidence links

- [Keycloak OIDC flows](https://www.keycloak.org/securing-apps/oidc-layers)
- [Keycloak passkeys](https://www.keycloak.org/docs/latest/server_admin/#passkeys)
- [Keycloak production deployment](https://www.keycloak.org/server/configuration-production)
- [Keycloak hostname/proxy settings](https://www.keycloak.org/server/hostname)
- [Keycloak download/release](https://www.keycloak.org/downloads)
