# Shared auth managed-services redesign plan

Date: 16 November 2026; auth evaluation updates: 17–18 November 2026. Status: an isolated Vercel preview is deployed and synthetic login, MFA, recovery-code, consent, OIDC and explicit-link initiation checks pass; production migration remains incomplete. The owner rejects Railway and user-managed containers and reaffirmed explicit identity linking. Self-managed Better Auth on Vercel with Neon PostgreSQL remains the candidate because Neon Managed Auth does not meet the required MFA capability. This is not a production selection or cutover authorization. This plan covers the auth repository and its VMMS integration; it does not authorize DNS, real user changes, paid services or retirement actions.

The [VMMS execution plan](../../raymond-gray-vmms/docs/delivery/managed-services-redesign-plan-2026-11-16.md) owns shared task status. The [dated comparison](../../raymond-gray-vmms/docs/discovery/managed-auth-and-storage-2026-11-16.md) records official sources, candidates and current provider limitations. Existing Keycloak documents describe historical/current implementation until replacement is verified; they are not the target for new hosting work.

An isolated, Vercel-authenticated synthetic preview is now deployed. Its exact resources, account handling, verification and failed initial API deployment are recorded in [protected auth preview verification](verification/protected-auth-preview-2026-11-17.md). This does not complete provider selection, real-user migration, operational security checks, VMMS integration or production cutover.

The 18 November preview update is recorded in [current preview verification](verification/protected-auth-preview-2026-11-18.md). It adds a linked-account page, explicit Google link initiation, closed Google sign-up, one-time recovery-code handling and non-readable Vercel secrets for Preview. The Google client is configured in Vercel Preview, but its exact callback still needs to be added to the existing Google OAuth client before the live provider round-trip can pass. The owner test identity remains synthetic; the hosted check confirms an MFA prompt but does not infer whether that account is enrolled.

The 18 November implementation checkpoint adds a production configuration guard, isolated Neon database target, managed route names and a production step-up migration. The refreshed Preview is live and its hosted password/MFA/link-initiation checks pass; current details and launch blockers are in [managed auth Preview implementation check](verification/managed-auth-preview-2026-11-18.md). This does not authorize or complete the Railway DNS cutover.

## Caller journey and service boundary

A user opens VMMS, which starts a maintained confidential OpenID Connect authorization-code flow with S256 PKCE, nonce and one-use browser-bound state. The Vercel-hosted Better Auth authorization server at auth.raymond-gray.org provides the login and consent interface, preserving the approved Raymond Gray branding and workshop imagery. Maintained Better Auth plugins own credential verification, OAuth/OIDC issuance, TOTP and WebAuthn; no custom credential, token or WebAuthn protocol is proposed. Pin the package version and prove this exact combination before selection.

After verified authentication and consent for an allowlisted product client, the Better Auth OAuth Provider returns a code to that product's exact callback. VMMS validates the result with openid-client, maps exact issuer/subject to an explicitly approved local identity, and creates its own opaque host-only Secure HttpOnly session. Staff and vehicle-owner audiences remain separate. Product tokens and site/financial/technical grants do not move into browser storage or global provider roles.

The central auth website needs a first-party server-held session to keep provider refresh tokens away from browser JavaScript. Encrypt provider tokens at rest, hash opaque session handles, serialize refresh attempts and rotate sessions on successful authentication. Use maintained provider APIs and a per-request client. Prove that the supported password, social, passkey and consent flows fit this design; browser-oriented documentation is not evidence that they do. If a supported flow needs another custody model, document it for review before changing the contract.

## Hosting and data ownership

| Component | Proposed service | Owns |
| --- | --- | --- |
| Auth UI and server handlers | Vercel, Node runtime | Login/consent, enrollment/recovery UI, opaque central sessions, provider integration |
| Identity authority | Self-managed Better Auth on Vercel | Credentials, TOTP/passkey factors, identity subjects, OAuth/OIDC tokens; backed by isolated Neon PostgreSQL |
| Private central-session/provisioning data | Existing Neon project `broad-hill-03193529`, separate database `raymond_gray_auth` | Encrypted provider tokens, lifecycle ledger, explicit mappings, revocation outbox; dedicated `raymond_auth_runtime` role |
| Bounded delivery and reconciliation | Cloudflare scheduled Worker and Queues invoking narrow server handlers | Wakeups, retries, dead-letter alerts and reconciliation; no public privileged admin API |
| Product business data | Product-owned VMMS schema/database | Membership, vehicle relationships, signed authority, safety gates and finance |
| Production mail | Deferred | Real invitation and recovery delivery stay disabled until a sender and content are reviewed |

The existing Neon project contains separate `neondb` and `raymond_gray_auth` databases with dedicated non-superuser, non-BYPASSRLS runtime roles. The ordinary auth runtime must not possess the VMMS database role. Migration credentials remain separate. Supabase's existing project is used by `raymond-gray-platform`; it is not selected for identity and its Auth settings/admin key must remain untouched. Business tables remain outside browser Data API access.

No replacement runtime, developer setup, integration fixture or rollback depends on Docker, Keycloak or Railway. Local Node applications can use synthetic protocol fixtures, while provider behavior is checked in isolated managed nonproduction projects. Historical container tests remain historical and need not be rerun to prove the new design.

## Login and issuer hostnames

Keep auth.raymond-gray.org as both the Vercel-hosted login/consent origin and the issuer origin only if the Better Auth OAuth Provider's actual discovery and callback behavior prove that contract. The product validates the issuer returned by discovery; UI branding does not rename it. Register exact confidential client redirects and keep client credentials server-side.

Google's provider callback remains distinct from the product-facing OIDC callback and must be registered exactly in the provider console. Do not add a custom proxy to rewrite protocol endpoints or issuer metadata.

Preserve the existing required passkey RP ID auth.raymond-gray.org, exact HTTPS origin and user verification. Supported provider settings and real browser results must establish that this is possible while issuer/API endpoints use another hostname. The same RP ID does not import old passkey public-key records automatically.

## Selection gates before a production commitment

- Preserve explicit account linking. Current upstream documentation describes `account.accountLinking.disableImplicitLinking`, but an inspection of the completed 1.7.25 packages on 17 November found no such option in the installed implementation or types. Do not assume that the documentation describes this stable release. Evaluate a release that implements it, including races and verified/unverified Google identities, and document any beta-release risk. Do not add a provider allowlist that overrides the explicit-link rule.
- Prove the [OAuth Provider](https://better-auth.com/docs/plugins/oauth-provider) on the exact pinned release: confidential authorization code clients, S256 PKCE, nonce/state, exact redirect matching, consent, discovery, signatures/issuer/audience, logout and two-product sign-in through the existing `openid-client` integration. Dynamic registration stays off unless separately reviewed.
- Prove [passkeys](https://better-auth.com/docs/plugins/passkey) with RP ID `auth.raymond-gray.org`, exact HTTPS origin, required user verification, enrollment, removal, recovery and browser/device behavior. Keep cryptographic operations in the maintained SimpleWebAuthn-backed plugin.
- Prove [TOTP MFA](https://better-auth.com/docs/plugins/2fa) is mandatory for designated staff and that assurance/freshness is conveyed to the relying product as trusted evidence. Better Auth documents that its built-in challenge covers credential sign-in, but does not automatically gate social OAuth or passkey sign-in; a supported server-side continuation must hold OIDC authorization until TOTP is verified. If that cannot be implemented and evidenced without bypass paths, reject this candidate. A user-optional enrollment UI or frontend claim does not meet this requirement.
- Prove closed registration, approved recipient enrollment, recovery that cannot inherit another user's access, and email-or-username fallback compatibility if aliases are in use.
- Prove server-only token custody, refresh races, central logout and revocation barriers. Product-local sessions remain authoritative when provider or queue revocation is delayed.

Neon Managed Auth is not the selected implementation: its managed feature matrix does not currently provide MFA. The recommended candidate is self-managed Better Auth in Vercel Functions, using the existing Neon PostgreSQL database and supported upstream plugins. This preserves control of explicit linking while keeping the database managed, but OAuth/passkey MFA enforcement needs a verified server-side continuation and OIDC authentication-context integration. Reassess only if a managed service later meets the same verified gates.

If no evaluated provider meets these gates, keep the target no-container and record the exact unsupported requirements for another managed-provider comparison. Do not silently restore Keycloak or lower the contract to produce a green check.

## Provisioning and revocation contracts

Choose /internal/v1/vmms/account-provisioning-operations as the one private versioned provisioning endpoint. Migrate the VMMS caller and auth service together, removing the conflicting /invitations path in the same unit. Keep the existing request digest, operation UUID, replay/conflict behavior, client scope and operation-state projection. The API authenticates a dedicated machine caller through a maintained provider/platform mechanism; a VMMS interactive session is insufficient.

The VMMS account command commits its mutation, event, receipt and outbox together. Bounded delivery calls the auth handler, which persists its own ledger, invokes the Better Auth server-side administration adapter and records remote outcome. Retry convergence handles crashes after remote creation. An existing identity or ambiguous remote outcome goes to reconciliation/manual review, never email-based linking or a second automatic user.

Preserve the original 24-hour invitation expiry and at most one resend without extending expiry. Provider invitation behavior must actually enforce recipient proof, expiration and one-time completion; otherwise do not activate the new adapter. Delivery, recipient enrollment, explicit product mapping and site activation are separate transitions. Operators request lifecycle operations, Heads assign product-local profiles, and neither receives technical/inspection/financial grants from account creation. Real invitation links, passwords and admin keys stay out of VMMS responses, queues and logs.

Local logout revokes the product session immediately. Central logout revokes central BFF/provider refresh sessions, commits a durable revocation event, and invalidates participating product sessions with authenticated replay-safe delivery. Product callback-vs-logout barriers must prevent a late code exchange from recreating a revoked session. Provider account disablement and user-initiated/provider-console factor changes require a documented event/reconciliation route too.

Before launch, prove a fail-closed product check against authoritative session revocation so a delayed queue cannot silently extend central access. A revocation feed is not a promise of immediate invalidation by itself. Test provider outage, stale event sequence, both staff/owner audiences and unrelated-session isolation. Use supported provider events or a reviewed authenticated session-status operation; do not assume Keycloak backchannel/end-session metadata exists.

## Implementation boundaries

Proposed additions are a Vercel app with login/consent/enrollment/recovery and Node routes, Better Auth plus its OAuth Provider/TOTP/passkey plugins, the existing private Neon auth database, and a bounded provisioning/revocation handler beside the existing ledger. Select a maintained app framework after checking its current Vercel and Better Auth integration. Preserve the product-facing ledger contract rather than a Keycloak-specific method signature.

Replace provisioning/src/keycloak-admin.mjs after the managed adapter passes the same relevant lifecycle/denial tests. Do not maintain two production writers indefinitely. Keep provider-neutral operation validation/digest/state logic, replacing container startup and provider fixtures with managed synthetic tests. Remove Dockerfiles, realm imports used for deployment, Railway configuration/dependencies and obsolete setup commands only in the verified retirement unit. Historical realm exports/reports, if retained, belong under reviewed secure retention and cannot carry active credentials.

## Migration, verification and retirement

1. Inventory actual current identities, clients, factors, sessions and deployment state through approved read-only access. Do not run ad hoc production scripts or print credentials. The repository documents Railway but public discovery alone does not prove all live state.
2. Build an isolated managed capability spike with synthetic identities and captured/non-delivery mail. Resolve every selection gate; review provider risk, region, plans, SMTP and admin isolation before paid or public configuration.
3. Build the branded site and bounded handlers. Verify CSRF, return URL allowlists, token redaction, consent client/scope validation, concurrency, invitation expiry/resend and account collisions.
4. Integrate VMMS first and a second synthetic relying party. Test staff/owner login, no approved product account, wrong issuer/audience, stale/replayed callback, passkey/MFA/recovery, local and central logout, disablement and callback race barriers. Other products need an independent client/access audit before migration.
5. Prepare explicit old issuer/subject → local UUID → new issuer/subject mappings. Do not merge by email. Prefer reviewed re-enrollment/reset unless exact credential/factor portability has been proven. Preserve local grants and historical actor IDs.
6. Rehearse backups, restore, managed-release rollback or maintenance/closed access, then present exact DNS/client/sender/resource/secret-name changes for authorization. Change one issuer per environment, expire old sessions and require fresh sign-in. No concurrent credential or business-data migration by guesswork.
7. Retire Railway and Keycloak only after authorized cutover, accepted recovery and a reviewed retention/export decision. Rollback does not require them. Revoke obsolete credentials and delete old paid resources only as exact separately authorized changes.

Tracker ownership stays in VMMS: PLAN-MANAGED-001; BUILD/CHECK-MANAGED-IDP-001; BUILD/CHECK-MANAGED-AUTH-001; CHECK-MANAGED-CUTOVER-001. Historical Keycloak verification does not satisfy these tasks. Architecture, provisioning and OIDC client documents need coordinated updates during implementation; this plan's cross-links prevent two separate task queues.

## Costs and review inputs

The leading candidate uses existing Neon PostgreSQL and the existing Vercel auth project/domain when the deployable app is prepared; confirm current plan entitlements and usage before launch. Vercel Functions, Neon compute/storage, OAuth provider credentials, mail, Cloudflare usage and backups may have separate limits or costs. No plan or subscription was changed. Do not activate real mail as part of this evaluation.

REV-058 records feature maturity/linking/assurance and account policy. REV-059 records plans, region, hostnames, budgets, project isolation, recovery and the exact release. REV-060 records evidence processor/storage decisions in VMMS. No confirmation is needed to retain the owner's no-Railway/no-container direction. Production changes wait for their concrete authorized release; this document is the reviewable plan.
