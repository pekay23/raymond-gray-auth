# Shared Identity Service Architecture

The current implementation uses Better Auth with a dedicated identity database. This repository also contains historical Keycloak material. See the [dated architecture checkpoints](verification/architecture-history-2026-11.md) for deployment history and the [managed-services plan](managed-services-redesign-plan-2026-11-16.md) for the replacement direction.

Production readiness depends on the verification gate below. Historical checks do not establish the current live state.

## Purpose

Operate a standards-based identity provider for Raymond Gray products at `https://auth.raymond-gray.org`. Local development uses synthetic identities. A provider account can authenticate to multiple products, but each product retains its own account mapping, session and authorization data.

## Identity control plane direction

The owner confirmed on 19 November 2026 that app realms are explicit access namespaces under one shared issuer and central identity store. A user receives access only to realms where they have explicit membership. VMMS membership does not grant access to the Raymond Gray platform portal/services; those require a separate account invitation or realm membership. VMMS owns its local account mapping, role placements (including client, sales, technician/engineer, service advisor, Head of Aftersales, administrator and finance), site access and every business permission. Roles listed here are examples, not an exhaustive or centrally assigned catalogue. The identity provider neither creates VMMS staff records nor grants technical, safety, financial or governance authority.

The control-plane dashboard, schema and membership checks are implemented in the Cloudflare Worker. Registration and membership are managed explicitly. Verify current registrations and product callback behavior through the authorized release process. The [identity control-plane plan](identity-control-plane-plan-2026-11-18.md) and [dated rollout review](verification/production-rollout-review-2026-11-19.md) record the original decisions.

## Service boundary

The service uses Better Auth on Cloudflare Workers with a dedicated Neon PostgreSQL identity database for authentication credentials, Google federation, WebAuthn passkeys, central sessions and OIDC protocol endpoints. The requested realm registry groups OIDC clients and explicit central-user memberships. One issuer is shared; membership is separate per realm. Product APIs validate OIDC at their own backend and resolve immutable `(issuer, subject)` into a product-local user. This service does not store or decide product staff roles, vehicle ownership, customer access, site membership, competency authority, work-order permissions or financial permissions.

## Authentication methods

- Email/password sign-in is enabled while public signup stays disabled. A verified account that already authenticated through Google can add a credential password in its account settings after a fresh MFA check. This keeps invitation-only identity creation and explicit linking; new invitees still need Google for initial verified enrollment until an email-verification sender and password enrollment flow are configured.
- Google federation uses the configured Google OAuth client and exact callback. Availability is exposed by the provider capabilities endpoint.
- Better Auth WebAuthn passkeys require user verification and the exact environment RP ID and origin. The Keycloak flow is historical.
- Public registration and same-email implicit linking are disabled. The managed invitation flow grants only selected realm memberships after verified enrollment. Email is not a stable subject identifier. Password reset is available when the mail sender is configured, and revokes existing sessions on reset.
- The product-facing VMMS provisioning flow is approved for isolated staging implementation only and is documented in [user provisioning plan](user-provisioning-plan.md). A local Node API, separate PostgreSQL ledger/outbox, Keycloak adapter and staging harness now exist in `provisioning/`. Component and isolated PostgreSQL tests pass. The updated FGAP v2 rehearsal has proven the expected unrelated-user and unrelated-admin denials, runtime database privilege boundaries, and synthetic invitation delivery, but a corrected group-only test assertion and a complete successful rerun are still required. The code rejects non-local issuer/database endpoints and all non-`.test` recipients. No production provisioning or invitation delivery is enabled. See the [staging verification record](verification/provisioning-staging-2026-11-15.md).

## Login theme

The current service uses project-owned sign-in and account pages. Verified OIDC requests display the requesting application and return host. After the provider approves or declines a request, the handoff offers a manual link and an automatic redirect to the validated callback. Password, Google federation, MFA and passkey ceremonies remain in Better Auth and its maintained plugins; do not implement custom credential or challenge protocols. Google appears only when configured. Keycloak theme work below is historical reference, not the active deployment.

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

## Deployment

The production service runs on Cloudflare Workers with Neon PostgreSQL.
The canonical hostname is `auth.raymond-gray.org`. The protected GitHub
production workflow is the release path. The production gate is disabled
between approved releases. Historical Vercel, Railway and Keycloak material
is retained for reference.

## Supported client inventory

See [OIDC client contract](oidc-client-contract.md) for the recorded client inventory and its verification limits. Register each product and environment separately after the app provides exact callback and logout routes. Native registrations require device-specific delivery decisions.

## Verification gate

Do not call the service fully production-ready until an approved account completes sign-in and sign-out, passkey and Google options are confirmed, realm assignment and denial paths pass, credential rotation and backup/restore are verified, admin access is isolated, monitoring and outage response are exercised, and invitation lifecycle/recovery is rehearsed. Public discovery and redirect allowlisting prove only the authorization-start boundary.

The disposable local identity realm's restart persistence and project-scoped cleanup are separately tested by [`bun run test:persistence`](verification/local-persistence-2026-11-15.md). This is not production backup/restore evidence.

## Evidence links

- [Keycloak OIDC flows](https://www.keycloak.org/securing-apps/oidc-layers)
- [Keycloak passkeys](https://www.keycloak.org/docs/latest/server_admin/#passkeys)
- [Keycloak production deployment](https://www.keycloak.org/server/configuration-production)
- [Keycloak hostname/proxy settings](https://www.keycloak.org/server/hostname)
- [Keycloak download/release](https://www.keycloak.org/downloads)

## Vehicle operations

See the [vehicle operations identity handoff](vehicle-operations-identity.md) for the account lifecycle, limitations and VMMS ownership boundary.
