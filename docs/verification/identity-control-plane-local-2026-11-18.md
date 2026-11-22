# Identity control plane local implementation

**Status:** deployed to the existing Vercel Production project; see the Production rollout record below. A protected Preview remains available for synthetic testing.

## Implemented locally

- A shared-issuer realm registry with exact OIDC client association and active/suspended realm membership rows.
- MFA-protected admin API and dashboard for realm creation, verified account lookup, explicit membership grant/revocation, client association, and invitation creation/revocation.
- Invitation-only Google account creation. The verified Google email must match a pending invitation. The invitee receives only the realms selected by the administrator; no role/group claims are issued. Existing accounts are granted by central user ID.
- Realm authorization checks on OIDC authorize, continue and consent paths. Unknown/unmapped clients, missing memberships, suspended realms/memberships and disabled clients fail closed.
- Audit rows for administrative mutations and invitation acceptance.
- Client inventory, exact HTTPS callback/logout/back-channel configuration, audited realm/client disablement, OAuth token revocation and central-session revocation. Better Auth's maintained OAuth Provider uses session deletion hooks to deliver its standard logout token to connected relying parties.
- Additive PostgreSQL migration `identity/beta-evaluation/migrations/002_identity_control_plane.sql`.
- Dashboard copy explains that no email is sent. The administrator shares the sign-in URL through an approved channel; the existing Google provider verifies the exact invited email.

## Local checks performed

- `node --check` passed for the auth, handler, API entry and control-plane modules and the dashboard script.
- `npm run test:control-plane` passed 4 synthetic test cases against PGlite: migration reapplication, same-origin/fresh-MFA admin checks, invite-email verification gating, invitation replay/expiry behavior, client mapping, per-realm OIDC authorization denial, membership token/session revocation, client/realm disablement, HTTPS redirect rejection, and local loopback callback restrictions.
- `npm run build:web` completed successfully.
- `git diff --check` completed without whitespace errors.
- The synthetic local server now applies migration 002 to its isolated PGlite database, seeds one clearly synthetic administrator, and serves the `/admin` page and script. HTTP checks returned `200` for `/admin` and `/assets/admin.js`; an unauthenticated request to `/api/auth/managed/admin/overview` returned `403`.

The initial local tests exercised API/service boundaries and migration SQL. The local HTTP check confirmed the admin document/assets are served and the admin API rejects unauthenticated access. The later VMMS integration check below completes a synthetic MFA/OIDC callback against a local identity issuer and an isolated Neon branch. The production preflight below used read-only metadata, counts and role grants; it did not read user records or modify production state.

## Protected Preview deployment

- Deployed the reviewed runtime allowlist to the existing `raymond-gray-auth` Vercel project as Preview `https://raymond-gray-auth-mu1lxlnz7-pekay23s-projects.vercel.app` (`dpl_G7UScbwgsSz8YvNdtF2uJiwHmma7`). Vercel reported `READY`, `vercel_authentication` protection, and no Production target or alias. The deploy excluded `.npmrc`, environment files and local test code.
- Used the existing Neon project `broad-hill-03193529`, branch `auth-evaluation-2026-11-17`, database `identity_preview_runtime`. Before migration it contained one synthetic user and one OAuth client, no realm registry tables, and no product database content. Applied migration 002 transactionally as `identity_eval_runtime`, the role that owns the Better Auth tables, and granted that synthetic user the Preview-only control-plane administrator record. The marker and counts verify one migration row, one preview admin, one synthetic user and zero realms. Production branch and database were not accessed.
- Hosted protected-fetch checks returned `200` for `/admin`, `/assets/admin.js`, OIDC discovery and provider capabilities (`google`); unauthenticated `/api/auth/managed/admin/overview` returned `403` with the expected fresh-MFA requirement.
- Local control-plane tests passed 2 cases; Preview privilege tests passed 2 cases; the local browser OIDC flow passed MFA enrollment, realm-authorized consent, PKCE redemption and ID-token issuer/audience/nonce/MFA assurance checks. Hosted administration is covered separately below. VMMS production client registration, callback, logout and local staff mapping remain unverified.

## Hosted synthetic administration check (2026-11-19)

- The earlier protected deployment returned a bare Vercel 404 when the dashboard posted client registration to Better Auth's server-only OAuth endpoint. The request now dispatches through `auth.api.adminCreateOAuthClient` only after the same-origin, verified-admin and fresh-MFA checks. Added a focused handler test for that boundary.
- Updated the existing Preview deployment project `raymond-gray-auth` as protected Preview `https://raymond-gray-auth-cr8o4zuxr-pekay23s-projects.vercel.app` (`dpl_DqF7R1oMDmnnhmuMXvACZjvCehY7`). Vercel reported `READY`, `vercel_authentication` protection and no Production target/alias. No environment files or secrets were uploaded.
- The hosted Playwright check passed with a synthetic Preview identity: MFA challenge, `/admin`, persisted realm selection, confidential OIDC client registration and assignment, and a pending invitation with exactly one selected realm. The invitation UI states that no email was sent and that VMMS realm membership does not grant Raymond Gray platform access or assign product roles.
- Read-only counts on the isolated Preview database after the run: 8 synthetic realms, 3 synthetic OIDC clients, 0 memberships, 1 pending invitation, 1 invitation-to-realm assignment and 12 audit events. The realm/client totals include earlier retries of the synthetic browser check; no production or product database was used.
- Revoked the temporary Preview share bypass after the browser run. Access now requires the Vercel project account.
- `node --test control-plane.test.mjs preview-guard.test.mjs` passed 5 cases; JavaScript syntax checks and `git diff --check` passed.

The hosted check does not complete Google sign-in for the invited identity, prove email delivery (disabled), or verify the actual VMMS callback, logout, back-channel logout, or VMMS-local account/role mapping. Production remains unchanged, and the remaining owner review/approval gate still applies.

Open the Preview with the Vercel account that owns the project, sign in using the synthetic credentials in the ignored `identity/beta-evaluation/.env.preview.synthetic` file, and complete/verify MFA. Do not use a real staff account or business data. The new dashboard is not available at `auth.raymond-gray.org` yet.

## Required before production

1. Review the exact SQL migration, Better Auth signup hook and admin interface.
2. Apply the migration only after the review and confirm the owner's exact email and fresh MFA.
3. Deploy to the existing auth Vercel project and verify the admin dashboard and direct API denials.
4. Create the first realm, register and map the VMMS OIDC client using exact callbacks, then assign only the users who should enter VMMS.
5. Verify an invited Google user can enroll MFA and reach the VMMS client, while an uninvited user and a user assigned only to a different realm are denied.
6. Verify current-account assignment, invitation expiry/revocation, client disablement, standard back-channel logout delivery, and VMMS local session invalidation.

Email delivery is optional for initial manual invitations. To add automatic email later, choose Resend or cPanel SMTP and configure its credentials only in Vercel's encrypted environment variables.

## Current integration and rollout preflight (2026-11-19)

- The current source includes a focused rule that accepts HTTP loopback callbacks only for the local evaluation issuer and only for a native client. Production and protected Preview continue to require exact HTTPS redirects. `npm run test:control-plane` passes all 4 tests, including the regression case for web clients attempting loopback HTTP.
- The updated source was prepared using `npm run prepare:vercel` and deployed as protected Preview `https://raymond-gray-auth-9ulrjnz36-pekay23s-projects.vercel.app` (`dpl_8Qt5pXEhUbbqdTkdPzysKFZTXmNu`). The deployment is `READY`, Preview-only, and still uses Vercel Authentication protection. Vercel CLI requests confirmed `/admin` and `/assets/admin.js` are served; unauthenticated `/api/auth/managed/admin/overview` returns the expected administrator-MFA denial; OIDC discovery responds. No share bypass is active for this deployment.
- The identity-control-plane migration now grants only required runtime DML to `raymond_auth_managed_runtime`; audit events are append-only for the runtime role. The grant rule selects `identity_eval_runtime` on the synthetic Preview branch. Applying the updated migration there as its owning role was idempotent. PGlite verifies the runtime can append but cannot update or delete audit events.
- `node identity/beta-evaluation/scripts/verify-local-vmms-oidc.mjs` completed a local browser flow through VMMS's real OIDC start and callback endpoints. Synthetic sign-in, TOTP MFA assurance, explicit VMMS realm authorization, issuer/state/nonce/PKCE validation, exact central subject mapping, and the resulting read-only `service-advisor` VMMS site session all passed against the isolated integration branch.
- Read-only Production preflight identified the existing Vercel project and `auth.raymond-gray.org` alias, the existing Neon production branch/database, two central accounts, zero registered OAuth clients and no managed-realm tables. The configured owner account exists, has a verified email and MFA enabled. Production Better Auth tables are owned by `neondb_owner`; `raymond_auth_managed_runtime` exists and has its existing user/step-up grants. The additive migration has not been applied and no Production files or records have changed.
- Exact production migration, deployment, live endpoint checks, and remaining owner test are in `docs/verification/production-rollout-review-2026-11-19.md`.

## Production update (2026-11-19)

- Applied the additive identity control-plane migration to the existing Production Neon database and deployed to the existing Vercel project. No realms, OIDC clients, invitations, or identities were created.
- Production deployment `dpl_9eo34cDBd4z6mLtVNj8b39BVwxWp` is Ready and aliased to `https://auth.raymond-gray.org`. `/admin`, sign-in assets, OIDC discovery, and JWKS returned 200; unauthenticated admin overview returned the expected 403.
- The sign-in fix now keeps `returnTo=/admin` separate from OIDC authorization parameters. Synthetic browser verification passed first-time MFA enrollment and subsequent MFA sign-in into the dashboard.
- The owner still needs to complete Google sign-in plus MFA in Production. VMMS Production client setup and live callback remain outstanding; invitation email is disabled.

## Live and local revalidation (2026-11-19)

- `npm run test:control-plane` passed all 4 tests for realm membership isolation, MFA-gated client creation, exact HTTPS redirects and local-only loopback rules.
- `npm run test:admin-entry` passed the local synthetic flow from direct `/admin` navigation through MFA enrollment and a later MFA sign-in back to the dashboard.
- Current live fetches confirm `https://auth.raymond-gray.org/admin` serves the dashboard, the unauthenticated managed-admin overview returns HTTP 403 (`administrator MFA required`), and OIDC discovery remains HTTP 200. These checks do not establish an authenticated Production administrator session.
- No Production VMMS realm, OIDC client, membership or invitation has been created. The VMMS Preview still uses an unregistered placeholder client until an authenticated administrator creates the app registration.
