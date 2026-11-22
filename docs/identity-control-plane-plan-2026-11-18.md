# Identity control plane and realm administration

**Status:** the owner-selected shared identity model and control-plane implementation are deployed. The Production schema and dashboard are live; no realms, OIDC clients, invitations or new identities have been created. Google/MFA owner login, VMMS Production integration, and any invitation email delivery remain to be verified or configured.

## Goal

Use `https://auth.raymond-gray.org` as the central identity control plane for Raymond Gray applications. An authorized identity administrator can register app realms, connect exact OIDC clients to them, create verified invitations, and grant existing central users access to selected realms. Users authenticate once with a central identity and can sign in only to apps whose realm membership is active.

## Realm model

For this system, a **realm** is a logical product/access namespace under the one issuer `https://auth.raymond-gray.org/api/auth`. It contains one or more OIDC clients, each with exact redirect and logout URIs. It does not create a separate issuer, key set, credential store or user namespace. A user has one central identity (`sub`) and may have explicit memberships in several realms.

This uses one identity issuer while keeping access separate by realm. A user invited to VMMS may be a client, sales user, technician/engineer, service advisor, Head of Aftersales, administrator, finance user, or another product-defined role. Their VMMS realm membership permits sign-in only to VMMS clients. It gives them no access to Raymond Gray portal/services or another realm; each additional realm requires its own explicit invitation or membership grant. Creating an identity or granting realm access does not assign a product role. VMMS and every other relying party own local account mapping, organisation/site memberships, role placements, workflow permissions, audit history and session enforcement. No global role/group claim may be used as a shortcut for those decisions.

If the owner later requires isolated user pools, separate issuer URLs, realm-specific keys or non-shared subjects, that is a different identity architecture and must be planned before adopting the current schema in production.

## Dashboard

The owner console is served at `/admin` on the canonical auth host and uses the existing approved visual baseline.

- **Overview:** realm, client, user and pending-invitation counts; recent administrative events.
- **Realms:** create, rename, suspend and inspect a realm; show its issuer and associated OIDC clients.
- **Applications:** register and list OIDC clients under a realm; accept exact HTTPS callback, post-logout and back-channel logout URLs; use the approved OIDC scopes and PKCE; allow audited disable/enable. Show a confidential client secret only once after creation. Secret rotation is a separate follow-up operation.
- **Users:** search by email/name, inspect sign-in methods and central account state, assign/remove explicit realm memberships, suspend/revoke a central account, and review the audit history. Never display password hashes, OAuth tokens, TOTP seeds, passkey private material or raw invitation tokens.
- **Invitations:** create a named, individually addressed invitation for selected realms; show lifecycle state and bounded resend/expiry controls. Enrollment creates the account only after the recipient completes the invitation.

The initial control plane is global-owner-only. Realm-scoped administrators are deferred until the owner approves their scope and recovery rules. The owner bootstrap is the existing exact, verified OAuth-client administrator identity; privileged actions require a recent MFA session and same-origin request. Adding administrators is an audited, separate action and cannot be self-service.

## Account and invitation lifecycle

1. The administrator creates an invitation for a normalized email, display name and one or more active realm IDs. This is not an account and grants no active sign-in access.
2. The invitation has a fixed seven-day expiry and is bound to the exact normalized email and realm IDs. It stores no password or login token. The dashboard displays the sign-in URL; the administrator shares it through an approved channel. A later email integration may deliver that same notification.
3. The recipient signs in through Google. The Google verified email must exactly match an active invitation before Better Auth can create a central account. Public email/password signup remains disabled, and no implicit account linking by same-email is enabled. After the verified account enrolls MFA, the owner can add a credential password in account settings; the password is set only for the signed-in user after a fresh MFA check.
4. The auth service atomically consumes the pending invitation and creates its explicit realm memberships after the verified central identity is created. If that operation fails, no OIDC client can authorize the user because no active membership exists.
5. New users enroll TOTP before OIDC authorization is released. They may then add a password and enroll passkeys as additional sign-in methods. Existing central accounts are found in Users and receive direct explicit membership grants by user ID; email is never the membership key.
6. Invitation pending, account created, realm membership active and product-local account active are separate states. The auth dashboard never claims a VMMS staff record, site membership or role was created.

No email is sent by the initial implementation. A unique pending normalized email constraint prevents duplicate active invitations; expired invitations are closed before an administrator can issue a replacement. Audit events record actor, action, target IDs, outcome and timestamps; they exclude passwords and raw tokens. A verified sender can be added later without changing the invitation authorization rule.

## Data model

The isolated Neon auth database owns these additional records:

- `managed_realm`: immutable ID, unique slug, display name, active/suspended state, creator and timestamps.
- `managed_realm_client`: realm ID and Better Auth `oauthClient.clientId`, with a unique client mapping and audit timestamps. A client belongs to one realm; all registered clients must be assigned before authorization is allowed.
- `managed_realm_membership`: `(realm_id, user_id)` unique pair, active/suspended state, actor and timestamps. User IDs reference the central Better Auth user table; email is never a relationship key.
- `managedIdentityInvitation` and `managedInvitationRealm`: normalized recipient, display name, state, fixed expiry, actor and lifecycle timestamps. No raw token, password or email body is retained.
- `managed_identity_admin`: stable user ID, approved admin class, actor and timestamps; the initial owner may be bootstrapped from the existing exact verified admin email until the first explicit admin record is installed.
- `managed_identity_audit`: append-only actor/action/target/outcome metadata. Administrative mutation and audit insert commit atomically.

Constraints enforce unique realm slugs, one realm per client, one membership per user/realm, one active invite per normalized email/operation, and valid state transitions. Foreign keys use restrict or audited soft-state changes; routine offboarding never deletes central identity history.

## Authorization and OIDC enforcement

- `/admin` and every `/api/auth/managed/admin/*` endpoint require a valid authenticated identity administrator, verified email, same-origin mutation, and fresh MFA. Page hiding is not authorization.
- User and invitation list queries are server-owned and return only safe fields. Every mutation validates the referenced realm/user/client on the server and checks current version/state.
- OAuth client registration uses the maintained Better Auth OAuth Provider; redirects are exact HTTPS URIs with no wildcard host, no broad callback or arbitrary issuer. Client secrets are revealed once and remain server-side for confidential apps.
- OIDC authorization is fail-closed: resolve the exact `client_id` to one active realm, then require an active central user and active membership in that realm before issuing a code. Unknown, disabled or unassigned clients and missing/suspended memberships are denied. Consent, PKCE, state, nonce, exact issuer/audience and MFA assurance remain mandatory.
- Only central authentication facts are in OIDC claims. Realm membership is checked by the identity service and is not emitted as an application role. A relying party still resolves `(iss, sub)` locally and performs its own authorization on every protected action.
- Suspending a realm, disabling an OIDC client, or revoking membership blocks new authorization and revokes relevant OAuth grants. Membership revocation also ends the user's central sessions; the maintained OAuth Provider sends standard back-channel logout to registered relying parties, which forces reauthentication across apps. Each product still owns its local user records, role grants and handling of logout delivery failure.

## Phased implementation

1. **Model and review:** shared issuer with explicit per-realm membership selected by the owner. VMMS roles, sites and business grants remain VMMS-owned. Automatic invitation delivery remains deferred until sender and recovery details are settled.
2. **Synthetic control plane:** add migrations, repository/service boundaries, admin authorization, realm/client/user pages, audit events and fail-closed OIDC client/membership checks. Use synthetic PostgreSQL/PGlite data only.
3. **Invite lifecycle:** enforce invitation-only creation through verified Google sign-in, exact-email matching, invitation expiry/revocation, idempotent acceptance, MFA-before-OIDC access, audit redaction and a non-delivery outbox path. Do not add password signup or implicit same-email linking. Add race, replay, expiry and denial checks.
4. **Production preflight:** completed for the existing Vercel and Neon projects; the additive migration, owner bootstrap, least-privilege grants, and rollback path are recorded in [the rollout review](verification/production-rollout-review-2026-11-19.md).
5. **Owner deployment:** the dashboard and migration are deployed. Local browser verification covers MFA enrollment and return to `/admin`; production Google/MFA owner login remains an owner-only interactive check. No production realm/client, invitation, or new identity has been created yet. Email delivery remains disabled.
6. **VMMS integration:** local OIDC callback and explicit VMMS membership are verified. Production callback/client registration, VMMS secret configuration, invitation acceptance, and live product-local staff mapping still need completion. VMMS site access and Operator/Head roles remain VMMS-owned; the private provisioning worker contract is separate work.

## Required verification

- Unauthenticated, unverified, stale-MFA, non-admin, wrong-origin and cross-realm mutations are denied server-side.
- No realm membership, disabled realm/client, suspended user, unknown client, wildcard redirect, state replay, PKCE mismatch, wrong issuer/audience or missing MFA can issue an OIDC code.
- Same user may access two explicitly assigned realms; assignment to one realm grants nothing in another. Realm membership never adds a VMMS role/site/grant.
- Invitation expiry/revocation, wrong verified email, duplicate identity, concurrent acceptance and same-email linking fail safely and create no duplicate active account.
- Membership removal, client/realm disablement, OAuth token revocation, central-session revocation and relying-party logout delivery have evidence against PostgreSQL and the hosted browser flow.
- Responsive, keyboard and screen-reader states cover loading, empty, validation, denied, conflict, pending-delivery and failure cases.

## Inputs needed before email delivery

The dashboard can create invitations without email and show the sign-in URL for sharing through an approved channel. To send invitations directly, provide one of:

- **Resend (preferred for Vercel):** API key stored only as an encrypted Vercel Production variable; verified sender address/domain; approved sender display name and message; publish the exact SPF/DKIM records Resend supplies.
- **cPanel SMTP:** SMTP hostname, port, TLS mode, dedicated sender mailbox, username and app password stored only as encrypted Vercel Production variables; verified SPF/DKIM/DMARC sender policy.

No credentials belong in chat or the repository. Invitation delivery remains disabled until the chosen sender is verified and support/recovery ownership is set.

## First relying-party integration: VMMS

Register one confidential web client under the VMMS realm using Authorization Code + PKCE S256 and `openid profile email`. Configure exact URLs after confirming the deployed VMMS origin:

- Authorization callback: `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`
- Post-logout callback: `https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback`
- Back-channel logout URI: `https://vmms.raymond-gray.org/api/v1/auth/oidc/backchannel-logout`, with session identifiers required.

The VMMS server configuration uses issuer `https://auth.raymond-gray.org/api/auth`, the client ID and one-time secret shown at registration, the exact callbacks above, and `OIDC_REQUIRE_MFA_ASSURANCE=true`. Store the secret only in the VMMS hosting secret store. The central invitation provisions an auth identity and VMMS realm membership; it does not create a VMMS staff row, site membership, job role, qualification or authority grant. VMMS's approved Operator/Head account workflow remains responsible for those local records and permissions. Verify `(iss, sub)` mapping, MFA assurance, PKCE, exact callback/logout behavior, back-channel logout and denied unassigned users end to end before calling this integration complete.

## Production rollout and rollback

1. Confirm the existing Vercel auth project and canonical domain still point to the intended Production project. This code change adds no auth-service environment variable; the existing owner admin email must match the verified Google account and the Neon URL must remain the dedicated auth database.
2. Review and apply migration `identity/beta-evaluation/migrations/002_identity_control_plane.sql` as one transaction using the existing Production database owner. Production tables are owned by `neondb_owner`; the migration creates new control-plane tables under that owner and grants the minimum required privileges to `raymond_auth_managed_runtime`. Audit rows are runtime append-only. The migration is additive and version-marked; it does not alter Better Auth user/account/session rows. The production runtime role and its existing table grants were checked read-only on 2026-11-19.
3. Deploy the reviewed code to the existing Vercel Production project and check `/admin`, its API authorization boundary, OIDC discovery and JWKS before creating clients or invitations.
4. Create the VMMS realm and confidential client only after confirming the production callbacks. Copy the one-time client secret directly into the VMMS Production secret store, then configure the issuer/client/callback/MFA settings listed above.
5. Verify an invited VMMS user with an existing approved local staff mapping; separately verify a newly invited central identity cannot enter VMMS until its product-local staff account and role have been approved through the VMMS workflow.

If deployment fails, restore the prior Vercel Production deployment. Leave the additive tables and migration marker in place; the prior app ignores them. Disable any newly registered client before rollback if its callback or secret configuration was not verified. Do not drop migration tables during rollback because they may contain reviewed identity and audit records.

## Production review boundary

The owner has requested the control plane and authorized local implementation. This plan does not authorize production deployment, invitation delivery, new identity-admin grants, production DB migration, first realm/client creation, or VMMS user activation until the exact rollout package has been reviewed. The concrete production package, migration hash, project/database identities, current owner account readiness, narrow runtime grants, and rollback/recovery steps are recorded in `docs/verification/production-rollout-review-2026-11-19.md` for owner review before those external mutations.
