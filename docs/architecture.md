# Shared Identity Service Architecture

The current implementation uses Better Auth with a dedicated identity database. This repository also contains historical Keycloak material. See the [dated architecture checkpoints](verification/architecture-history-2026-11.md) for deployment history and the [managed-services plan](managed-services-redesign-plan-2026-11-16.md) for the replacement direction.

Production readiness depends on the verification gate below. Historical checks do not establish the current live state.

## Purpose

Operate a standards-based identity provider for Raymond Gray products at `https://auth.raymond-gray.org`. Local development uses synthetic identities. A provider account can authenticate to multiple products, but each product retains its own account mapping, session and authorization data.

## Identity control plane

One shared issuer serves explicit application realms. Central realm membership grants access only to that realm. Each product maps the immutable issuer and subject to its own account and enforces its own business roles, site access, customer relationships and financial permissions. Auth does not create product staff records or grant business authority.

## Service boundary

The active implementation uses Better Auth, its OIDC provider and WebAuthn plugins, Cloudflare Workers and the dedicated Auth database in Neon PostgreSQL. Historical Keycloak, Railway and Vercel material is retained for reference. See the [release checklist](production-release-readiness.md) for current verification evidence.

## Authentication methods

- Password sign-in, authenticator MFA and recovery codes are handled by Better Auth.
- Google federation is available when configured. Account linking and invitation policy are controlled centrally.
- Passkeys use the maintained WebAuthn plugin with user verification required and the configured origin.
- Password reset uses the configured mail provider when available. Public responses do not disclose account eligibility. Reset and recovery revoke central sessions according to the respective flows.
- Lost-all-factor recovery requires independent identity proofing and approval by the identity owner and a different authorized reviewer. The identity remains suspended until separately reinstated. See the [recovery procedure](identity-disable-recovery-plan.md).

## Sign-in experience

The sign-in page identifies the requesting application and validated return host. After an authorization decision, the handoff page offers an automatic redirect and a manual link to the validated destination. Authentication ceremonies remain in the maintained provider plugins.

## OIDC client model

- Web apps use confidential server-side clients and Authorization Code + PKCE S256. The callback handler keeps tokens server-side and creates a host-only app session.
- Native apps use system-browser Authorization Code + PKCE and distinct public client registrations. Store credentials only in the operating system's secure storage.
- Register exact redirect and logout URIs separately for each product and environment. No wildcard origins, shared secrets or implicit/password grant.
- Scope is limited to `openid`, `profile`, `email` unless a separately reviewed requirement needs more.
- Apps validate issuer, audience, signature, expiration, state, nonce, PKCE and redirect URI using a maintained OIDC library. They never read this service's database.

## Failure and revocation

Product endpoints deny access if identity cannot be validated or the product account/grant is missing, suspended, stale or revoked. Central sign-out ends the central provider session; every product also clears its own session. Account disablement and passkey loss need a documented revocation route and product session invalidation. No local-only bypass is enabled. An emergency break-glass path, if needed, requires its own approval, audit and drill.

## Operations

The historical Keycloak compose and provisioning rehearsal are loopback-only
and use synthetic data. They do not represent the current production runtime.
Use the isolated synthetic Better Auth tests and protected staging workflow
for current release verification. Never connect local development to a product
database or live identity provider.

The protected release workflow checks CI, browser tests, exact-commit staging
and schema attestation before deploying. It verifies internal readiness,
anonymous session and OIDC discovery through the restricted probe. See the
[protected monitoring plan](auth-protected-monitor.md) and
[production readiness checklist](production-release-readiness.md).
Keep secrets in the provider's secret store and retain a reviewed rollback
and database recovery plan.

## Design principles

Keep one shared issuer and explicit application realm memberships. The
identity service owns authentication, sessions, factors, client registration
and realm admission. Each product owns its account mapping and business
permissions. A realm grant never grants access to product resources.

Established identity providers illustrate the same separation of concerns.
[Keycloak](https://www.keycloak.org/docs/latest/server_admin/index.html)
organizes clients and session management within realms.
[ZITADEL](https://zitadel.com/docs/guides/manage/console/projects-overview)
groups application clients by project. Their authorization models differ
from RG Auth, so neither model is copied wholesale.

Use the maintained [Better Auth OAuth provider](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/oauth-provider/index.mdx)
for protocol handling. Keep the RG-specific layer limited to admission,
administration and audit. Production runs on Cloudflare, with a dedicated
identity database. Local evaluation uses loopback services and synthetic data.
Retire obsolete hosted evaluation runners instead of maintaining a second
path to a database.

## Deployment

The production service runs on Cloudflare Workers with Neon PostgreSQL.
The canonical hostname is `auth.raymond-gray.org`. The protected GitHub
production workflow is the release path. The production gate is disabled
between approved releases. Historical Vercel, Railway and Keycloak material
is retained for reference.

## Supported client inventory

See [OIDC client contract](oidc-client-contract.md) for the recorded client inventory and its verification limits. Register each product and environment separately after the app provides exact callback and logout routes. Native registrations require device-specific delivery decisions.

## Verification gate

The [production readiness checklist](production-release-readiness.md) records the release evidence and its limits. Verify exact-commit staging, browser and security checks, schema attestation, protected health and rollback before promotion. Live delivery and product-specific authorization require their own approved verification. A schema-only restore rehearsal does not establish recovery time or validate identity records.

## Evidence links

- [Keycloak OIDC flows](https://www.keycloak.org/securing-apps/oidc-layers)
- [Keycloak passkeys](https://www.keycloak.org/docs/latest/server_admin/#passkeys)
- [Keycloak production deployment](https://www.keycloak.org/server/configuration-production)
- [Keycloak hostname/proxy settings](https://www.keycloak.org/server/hostname)
- [Keycloak download/release](https://www.keycloak.org/downloads)

## Vehicle operations

See the [vehicle operations identity handoff](vehicle-operations-identity.md) for the account lifecycle, limitations and VMMS ownership boundary.
