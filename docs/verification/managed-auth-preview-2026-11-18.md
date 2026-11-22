# Managed auth preview implementation check

Date: 18 November 2026. Status: an updated, protected Vercel Preview is live for owner testing. This is not a production cutover.

## Deployment

- Existing Vercel project: `raymond-gray-auth` (`prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M`). No duplicate project was created.
- Deployment: `dpl_E5CdH4YD8mAaH4Mnmm8nhevQDFUA`, `READY`, Preview target.
- Preview URL: `https://raymond-gray-auth-8o02shrn0-pekay23s-projects.vercel.app`.
- Owner access URL is available from the current Vercel deployment's temporary share link. The share link expires on 19 November 2026 at 06:06 UTC.
- The preview uses the existing synthetic Neon runtime database and existing Preview-only Vercel environment variables. No production environment variables, database, DNS, or identity records were changed.

## Implemented in this checkpoint

- Added a fail-closed production auth configuration for the existing Vercel project and canonical issuer `https://auth.raymond-gray.org`.
- Pinned that production configuration to a distinct Neon database name, `raymond_gray_auth_managed`, so it cannot use the pre-existing `raymond_gray_auth` database by mistake.
- Added production-only `/api/auth/managed/capabilities` and `/api/auth/managed/step-up` routes. The production handler rejects `/evaluation/*`; the protected Preview and local fixture retain those evaluation routes.
- Kept public signup disabled, implicit linking disabled, different-email explicit linking enabled, MFA required, and social sign-up disabled.
- Added the production MFA step-up attempts migration. It has not been applied because no production database has been provisioned.
- Changed the account and MFA pages to use the managed route names.

## Verification

- `node --test account.test.mjs mfa-assurance.test.mjs preview-guard.test.mjs production-guard.test.mjs`: 7 passed.
- `node --test mfa.test.mjs`: password MFA challenge passed.
- Hosted password sign-in on the refreshed Preview reached the account's current MFA prompt.
- Hosted MFA and explicit Google-link initiation on the refreshed Preview passed. The test confirmed a Google authorization URL with the exact callback for this deployment; it did not complete Google's external consent/callback round trip.
- Refreshed Preview `/sign-in`, `/assets/sign-in.js`, and `/api/auth/managed/capabilities` returned HTTP 200. The capability route disclosed only the configured provider name.
- An initial full `node --test` run was interrupted after unrelated fixture failures, including a browser test whose local server was not running. The focused tests above were rerun after correcting the stale Preview database name in the guard fixtures. The full suite remains unverified.

## Remaining launch gates

- `auth.raymond-gray.org` remains on a proxied Cloudflare CNAME to `fwyui92h.up.railway.app`. Vercel reports the attached domain as misconfigured and recommends `e2c7596422b42a48.vercel-dns-017.com`. DNS was intentionally left unchanged.
- Vercel Production has no auth runtime environment variables. The production Neon branch currently has only `neondb` and `raymond_gray_auth`; the dedicated `raymond_gray_auth_managed` database and its restricted runtime role do not exist. Better Auth schema and the step-up migration have not been applied there.
- The Google OAuth client still needs the exact production callback `https://auth.raymond-gray.org/api/auth/callback/google`. Google rejected the earlier Preview callback with `redirect_uri_mismatch`; the refreshed Preview has a new callback at `https://raymond-gray-auth-8o02shrn0-pekay23s-projects.vercel.app/api/auth/callback/google`. Google linking is tested only through authorization initiation until the callback is allowlisted.
- The Vercel share link is temporary; Vercel Authentication remains enabled for non-custom deployments.
- Email and malware scanning remain disabled as previously directed. No invitation or recovery email was sent.

Do not describe the Railway retirement, production identity migration, Google sign-in, passkey sign-in, production backup/restore, or production user provisioning as complete from this evidence.
