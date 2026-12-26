# Shared Identity Service Architecture

18 November 2026 replacement direction: follow the [managed-services redesign plan](managed-services-redesign-plan-2026-11-16.md). The owner excludes Railway and user-managed containers and requires explicit account linking. Self-managed Better Auth on Vercel with Neon PostgreSQL is deployed to the existing Vercel project and dedicated Neon database. The canonical hostname `auth.raymond-gray.org` routes directly to Vercel, and the live issuer is `https://auth.raymond-gray.org/api/auth`. Password/MFA sign-in, account management, OIDC discovery, JWKS, passkey enrollment and locally generated TOTP QR setup respond on the canonical host. The owner later reported HTTP 403 on the Google callback and could not reach `/admin`; the full owner browser journey is therefore not verified. Current callback probes show the route reaches the app, and the owner account, linked Google provider, enrolled TOTP and Production/Preview Google client ID configuration are present, but no valid interactive OAuth exchange has been independently observed. See [the current callback-route check](verification/production-google-callback-route-2026-11-19.md). The VMMS relying party, production user provisioning and recovery email remain incomplete. Existing Keycloak behavior and tests below are historical-provider evidence.

Historical status before the managed cutover: the shared Keycloak service used `auth.raymond-gray.org`; public OIDC discovery and the VMMS authorization redirect were checked on 14 November 2026. The old Railway DNS target has been removed. Full production Google callback, VMMS sign-in, logout and recovery remain unverified.

Managed replacement checkpoint (18 November 2026): the existing Production service is Vercel with Neon project `raymond-gray-auth` (project slug `broad-hill-03193529`). The canonical host previously returned HTTP 200 for sign-in, managed capabilities, OIDC discovery and JWKS; discovery advertises `https://auth.raymond-gray.org/api/auth`, and capabilities report Google and passkeys. A production synthetic owner account previously completed password plus recovery-code MFA sign-in, account-page access and sign-out. The owner reports completing Google/MFA/passkey setup on the production Google-only account. The owner-requested control-plane code and additive schema are now implemented locally and pass isolated PGlite/API checks; they have not been deployed or applied to Production. A current production client inventory and VMMS end-to-end sign-in have not been verified in this turn. See [control-plane verification](verification/identity-control-plane-local-2026-11-18.md) and [the implementation/review plan](identity-control-plane-plan-2026-11-18.md).

## Purpose

Operate a standards-based identity provider for Raymond Gray products at `https://auth.raymond-gray.org`. Local development uses synthetic identities. A provider account can authenticate to multiple products, but each product retains its own account mapping, session and authorization data.

## Identity control plane direction

The owner confirmed on 19 November 2026 that app realms are explicit access namespaces under one shared issuer and central identity store. A user receives access only to realms where they have explicit membership. VMMS membership does not grant access to the Raymond Gray platform portal/services; those require a separate account invitation or realm membership. VMMS owns its local account mapping, role placements (including client, sales, technician/engineer, service advisor, Head of Aftersales, administrator and finance), site access and every business permission. Roles listed here are examples, not an exhaustive or centrally assigned catalogue. The identity provider neither creates VMMS staff records nor grants technical, safety, financial or governance authority.

The control-plane dashboard, schema and membership checks are deployed to the existing Production service. No VMMS realm/client, test realm/client, or new user invitation has been created. Production VMMS login and the hosted cross-realm denial case remain unverified. See the [identity control-plane plan](identity-control-plane-plan-2026-11-18.md) and [Production rollout review](verification/production-rollout-review-2026-11-19.md).

## Service boundary

The replacement service uses Better Auth on Vercel with Neon PostgreSQL for authentication credentials, Google federation, WebAuthn passkeys, central sessions and OIDC protocol endpoints. The requested realm registry groups OIDC clients and explicit central-user memberships. One issuer is shared; membership is separate per realm. Product APIs validate OIDC at their own backend and resolve immutable `(issuer, subject)` into a product-local user. This service does not store or decide product staff roles, vehicle ownership, customer access, site membership, competency authority, work-order permissions or financial permissions.

## Authentication methods

- Email/password sign-in is enabled while public signup stays disabled. A verified account that already authenticated through Google can add a credential password in its account settings after a fresh MFA check. This keeps invitation-only identity creation and explicit linking; new invitees still need Google for initial verified enrollment until an email-verification sender and password enrollment flow are configured.
- Google OIDC broker as the primary federated option after a Google OAuth project and exact callback are configured.
- Passkeys using Keycloak WebAuthn passwordless flow, configured with user verification required and the exact environment RP ID/origin.
- Public registration and same-email implicit linking are disabled. New central accounts can be created only when their exact Google-verified email has an active administrator-created invitation; invited users receive only selected realm memberships. The initial verified Google owner account has been created. The one-time owner bootstrap setting was removed from Production; this invite-only flow is local code and not active in Production. Email is not a stable subject identifier.
- The product-facing VMMS provisioning flow is approved for isolated staging implementation only and is documented in [user provisioning plan](user-provisioning-plan.md). A local Node API, separate PostgreSQL ledger/outbox, Keycloak adapter and staging harness now exist in `provisioning/`. Component and isolated PostgreSQL tests pass. The updated FGAP v2 rehearsal has proven the expected unrelated-user and unrelated-admin denials, runtime database privilege boundaries, and synthetic invitation delivery, but a corrected group-only test assertion and a complete successful rerun are still required. The code rejects non-local issuer/database endpoints and all non-`.test` recipients. No production provisioning or invitation delivery is enabled. See the [staging verification record](verification/provisioning-staging-2026-11-15.md).

## Login theme

The current service uses project-owned sign-in and account pages. Password, Google federation, MFA and passkey ceremonies remain in Better Auth and its maintained plugins; do not implement custom credential or challenge protocols. Google appears only when configured. Keycloak theme work below is historical reference, not the active deployment.

## OIDC client model

- Web apps use confidential server-side clients and Authorization Code + PKCE S256. The callback handler keeps tokens server-side and creates a host-only app session.
- Native apps use system-browser Authorization Code + PKCE and distinct public client registrations. Store credentials only in the operating system's secure storage.
- Register exact redirect and logout URIs separately for each product and environment. No wildcard origins, shared secrets or implicit/password grant.
- Scope is limited to `openid`, `profile`, `email` unless a separately reviewed requirement needs more.
- Apps validate issuer, audience, signature, expiration, state, nonce, PKCE and redirect URI using a maintained OIDC library. They never read this service's database.

## Failure and revocation

Product endpoints deny access if identity cannot be validated or the product account/grant is missing, suspended, stale or revoked. Central sign-out ends the central provider session; every product also clears its own session. Account disablement and passkey loss need a documented revocation route and product session invalidation. No local-only bypass is enabled. An emergency break-glass path, if needed, requires its own approval, audit and drill.

## Operations

The existing local auth compose is loopback-only and uses Keycloak `start-dev` with synthetic data. The provisioning rehearsal in `provisioning/compose.staging.yaml` is a separate loopback-only stack with synthetic data, an isolated ledger database, a separate Keycloak database and a local Mailpit capture. The updated FGAP v2 configuration scopes the service account to a dedicated VMMS identity group; explicit denials for unrelated users, password resets, and clients pass. The complete rehearsal still needs a successful rerun after correcting one test query and extending the slow-start bound. The service-account client uses the `kc-admin-api` scope required by Keycloak 26.8.2 and has no assigned realm-management roles in the updated fixture. The FGAP group grant can manage members of that dedicated group; production must remove enrolled or expired users from the group and prove role/group assignment boundaries. Action-link enrollment, VMMS integration, production hosting, backups and recovery remain unverified. Production issuer discovery and the sign-in page respond at the selected HTTPS origin, but that does not prove an approved user can authenticate. Exact infrastructure values belong in the provider control plane and secret store. See [staging verification](verification/provisioning-staging-2026-11-15.md) and [DEPLOYMENT.md](../DEPLOYMENT.md).

Production needs encrypted backups/restore drills, persistent application runtime, fixed hostname, strict proxy-header handling, restricted administration plane, monitoring, rate/abuse controls, upgrades rehearsed on staging, and incident response ownership. Keep the admin console/API off the public login surface where feasible. Store secrets in an external secret manager, never in this repository or a product `.env`.

## Deployment

The managed replacement runs on Vercel and Neon without Railway or user-managed containers. Production hostname and issuer are documented above. The realm administration schema and dashboard are being implemented locally; do not treat them as live until the additive migration and reviewed deployment are complete. Historical Keycloak deployment and local realm files are reference material only.

## Supported client inventory

See [OIDC client contract](oidc-client-contract.md). VMMS has a production web client whose exact sign-in redirect passed a public authorization-start check. The other product clients remain separate registrations, to be created only after each app provides exact callback and logout routes. Windows, macOS, iOS/iPadOS, Android, HarmonyOS and Linux use browsers first; native registrations are deferred to device-specific delivery decisions.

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
