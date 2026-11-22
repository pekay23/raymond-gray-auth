# Auth control-plane Production rollout review

Date: 19 November 2026

## Selected access model

One central issuer remains at `https://auth.raymond-gray.org/api/auth`. Realms are product access namespaces under that issuer. A central identity receives access only to realms where an administrator grants explicit membership. That membership grants no product role, site access or financial/safety authority. VMMS continues to resolve `(issuer, subject)` to an existing local staff account and applies its own site membership and role policy.

## Exact change package

- Existing Vercel project: `raymond-gray-auth`, project ID `prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M`, team ID `team_xtlPeu6qXAdmKjbOmUWWY35o`.
- Existing Production deployment before this change: `dpl_F1qQzxXkEuQe4ETgTvUNqvVjRXtH`, based on source commit `f7187cff4d66e7a1c48df3221e9128fc1e647791`. Its aliases include `auth.raymond-gray.org`. Its file tree does not include the managed control-plane handler, dashboard page, dashboard script or migration. A live request to `https://auth.raymond-gray.org/admin` returned Vercel 404 on 2026-11-19.
- Ready protected Preview for the current upload package: `dpl_8Qt5pXEhUbbqdTkdPzysKFZTXmNu`, URL `https://raymond-gray-auth-9ulrjnz36-pekay23s-projects.vercel.app`. Vercel reports Preview protection. `/admin` and `/assets/admin.js` are served; unauthenticated `/api/auth/managed/admin/overview` returns `administrator MFA required`; OIDC discovery responds. It is not a Production deployment or alias.
- The production web package is prepared by `npm run prepare:vercel` in `identity/beta-evaluation`. It includes the managed handler, `/admin` page and dashboard assets in the existing Vercel project upload allowlist. The prepared allowlist contains 23 files; its sorted path-and-file-hash manifest has SHA-256 `23df8ceaa76f047c97a7a64d61406c9e00e264cdabf388dac773871b5268fb4f`. The prepared handler and control-plane files match the current reviewed source. It excludes local test credentials and `.env` files. No new Production Vercel variable is needed.
- Migration applied: [`002_identity_control_plane.sql`](../../identity/beta-evaluation/migrations/002_identity_control_plane.sql), current SHA-256 `1667F6C09349D3AD3BB480FE80E787F81996F37DC9C93DBE6E77EE9B44B152AE`. It creates seven control-plane tables and one migration marker in one transaction. It does not alter Better Auth user, account, session, OAuth or MFA rows. It adds narrow runtime grants and retains the migration version marker.

## Current Production preflight (read-only)

- Existing Neon project: `raymond-gray-auth`, ID `broad-hill-03193529`; production branch `br-sparkling-credit-bdw0h6pb`; managed auth database `raymond_gray_auth_managed`.
- Existing base Better Auth tables are owned by `neondb_owner`. The application role `raymond_auth_managed_runtime` exists and has existing access to the user and MFA step-up tables. Read-only inspection found two central users, zero registered OAuth clients and zero managed-realm tables.
- A boolean-only lookup confirmed the owner account configured for the control plane exists, has a verified email and has MFA enabled. The Production allowlist variable `AUTH_OAUTH_CLIENT_ADMIN_EMAIL` already identifies `floowdis@gmail.com`. No additional admin record or administrator account is needed for the owner bootstrap; the dashboard still requires a current session and fresh MFA.
- No production row values, password hashes, OAuth credentials, MFA seeds or database connection strings were read. No production writes were made.

## Migration execution and least privilege

Run the SQL migration transaction as the existing Neon database owner `neondb_owner`. This role owns the referenced Better Auth tables, including `"user"` and `"oauthClient"`. The migration grants `raymond_auth_managed_runtime`:

- `SELECT`, `INSERT`, `UPDATE` on `managedRealm`;
- `SELECT`, `INSERT` on `managedRealmClient` and `managedInvitationRealm`;
- `SELECT`, `INSERT`, `UPDATE` on `managedRealmMembership` and `managedIdentityInvitation`;
- `SELECT` on `managedIdentityAdmin`;
- `SELECT`, `INSERT` on `managedIdentityAudit` (no runtime `UPDATE` or `DELETE`).

The migration revokes default `PUBLIC` access on the new tables. It is idempotent for the existing identity Preview branch. PGlite verifies migration reapplication and the runtime grant boundary; the source was also applied idempotently to the isolated synthetic Preview branch. Production must not be migrated until this exact package has been reviewed.

## Deployment sequence after review

1. Apply the reviewed migration to the existing Production database as `neondb_owner` in one transaction. Confirm version 2 is recorded and that `raymond_auth_managed_runtime` can read/write the expected tables while unable to update or delete audit rows.
2. Deploy the prepared package to the existing Vercel project's Production target. Do not create a new Vercel or Neon project, change DNS, alter secrets, enable email, or route through Railway.
3. Confirm `https://auth.raymond-gray.org/admin` serves the dashboard, unauthenticated admin APIs deny access, the existing production OIDC issuer/JWKS/discovery remain healthy, and the existing verified owner can use Google sign-in plus fresh MFA.
4. Create a test realm and client only after confirming the relying-party Production callback set. No first-party client is part of the migration or deployment package. Use exact HTTPS callbacks and store the one-time client secret only in the relying party's Vercel Production secret store.
5. Create invitations without email delivery; the UI shows a sign-in URL for the administrator to share. Verify invitation acceptance and explicit realm membership, and prove a user with membership in one realm is denied in another.
6. For VMMS, separately verify its production callback and existing local staff mapping. A VMMS realm membership does not create a local VMMS staff row, site membership, role placement or grant.

## Rollback and recovery

- If the Vercel release fails, restore Production to the current deployment `dpl_F1qQzxXkEuQe4ETgTvUNqvVjRXtH`. No DNS change is involved.
- Leave the additive schema in place after an application rollback; the existing runtime ignores it. Do not drop tables or delete audit rows.
- If the owner session fails, the existing Production deployment and Google login remain available after rollback. Keep the account's existing MFA methods and do not reset factors as part of rollout.
- Disable any newly created test client before restoring the old deployment if callback or secret setup is incomplete.

## Remaining owner review

The rollout package was executed under the owner's prior request to build and deploy the control plane:

- The additive migration was applied transactionally to the existing `broad-hill-03193529` Production database. Reapplication after tightening Neon default ACL handling completed successfully. `raymond_auth_managed_runtime` can use the required control-plane tables; it can append and read audit rows but cannot update/delete them and cannot read the owner-only migration marker.
- The current migration SHA-256 is `1667F6C09349D3AD3BB480FE80E787F81996F37DC9C93DBE6E77EE9B44B152AE`.
- Production deployment `dpl_9eo34cDBd4z6mLtVNj8b39BVwxWp` is `READY` and aliased to `https://auth.raymond-gray.org`.
- Live checks returned 200 for `/admin`, `/sign-in?returnTo=%2Fadmin`, the dashboard/sign-in assets, OIDC discovery, and JWKS. The unauthenticated admin overview returned 403 (`administrator MFA required`).
- The local synthetic browser flow passed first-factor sign-in, authenticator enrollment, and later MFA sign-in into `/admin`. The production Google/MFA owner session has not been exercised by this operator, so the owner should confirm that interactive handoff at `https://auth.raymond-gray.org/admin`.
- No Production realms, clients, invitations, or new identities were created. Invitation email remains disabled pending a verified sender and approved delivery setup. VMMS production client configuration and its full live callback remain outstanding; the local VMMS OIDC integration is separately recorded in the VMMS verification report.
