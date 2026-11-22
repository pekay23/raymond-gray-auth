# Protected shared-auth preview: 18 November 2026

Status: synthetic owner-test preview. Production cutover, real identities and `auth.raymond-gray.org` DNS remain untouched.

## Hosting and data boundary

The existing Vercel project `raymond-gray-auth` (`prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M`) has a current preview deployment `dpl_ERTZxcSBmPSur1zeUw1Up2AC2bsA` at [the protected preview sign-in](https://raymond-gray-auth-59ovy6n6z-pekay23s-projects.vercel.app/sign-in). Vercel reports it READY, with no production target or aliases; the deployment is protected by Vercel Authentication. The build was an explicit runtime allowlist upload. Local env files, seed scripts and test code were not uploaded. An intermediate preview was created during deployment, then superseded; it has no alias and does not affect production.

All six auth-project environment variables target Preview only. `AUTH_PREVIEW_SECRET`, `AUTH_PREVIEW_DIGEST_KEY`, `AUTH_PREVIEW_DATABASE_URL` and `AUTH_GOOGLE_CLIENT_SECRET` use Vercel's non-readable sensitive type; `AUTH_GOOGLE_CLIENT_ID` and `AUTH_PREVIEW_PROJECT_ID` are encrypted config values. No production environment variables are configured. The values are also stored in the ignored local file `identity/beta-evaluation/.env.preview.synthetic` as requested. The preview project currently uses the existing Neon project `broad-hill-03193529`, isolated branch `auth-evaluation-2026-11-17`, database `identity_evaluation`, and restricted `identity_eval_runtime` role. It does not connect to either product database.

The owner-test login is a synthetic `.test` account seeded on that isolated database. Its email and password are in the ignored local env file under `AUTH_PREVIEW_DEMO_EMAIL` and `AUTH_PREVIEW_DEMO_PASSWORD`. It has no enrolled second factor; the owner can set up their own authenticator on first sign-in. A separate disposable synthetic account was used for account-link initiation and is not retained in local configuration.

## Verified behavior

- The hosted current deployment accepted password sign-in and showed the TOTP enrollment prompt for the un-enrolled owner account. This check did not enroll that account.
- The hosted sign-in page now offers Google sign-in when the configured provider capability is present. The social sign-in callback returns to the MFA page and retains the signed OIDC request so downstream authorization resumes only after step-up. Google remains configured with new-user sign-up disabled. The callback now expected by Google Cloud is `https://raymond-gray-auth-59ovy6n6z-pekay23s-projects.vercel.app/api/auth/callback/google`.
- A separate synthetic account completed the hosted TOTP enrollment, acknowledged the recovery-code screen and reached the account page. The protected page successfully started Better Auth's Google account-link request on the previous preview deployment. That flow was not repeated after the new deployment; the latest callback is listed above.
- The Google authorization round-trip is **not** verified. Add the callback above to the existing Google OAuth client's Authorized redirect URIs before testing the button through Google's consent page. Preserve its existing Keycloak callback until an approved issuer cutover. The hosted password/MFA prompt check passed on this deployment; the new social login button was verified in the served HTML and provider capability response but was not used to complete Google's redirect.
- Local checks passed: 9 unit/configuration checks and 2 HTTP/browser checks. The browser check covered account access before fresh MFA, TOTP enrollment, one-time recovery-code display/acknowledgement, logout, recovery-code sign-in and fresh-MFA account controls.
- A Neon branch check against the existing schema passed explicit cross-email linking after MFA; implicit same-email linking and unapproved social sign-up denial; MFA gating of social/OIDC access; PKCE, signed OIDC MFA claims and consent/tamper checks; one-time recovery-code use and replay denial; step-up replay/rate limits; and local session revocation. Its social provider is synthetic and does not validate Google tokens or callback configuration.
- `git diff --check` and JavaScript syntax checks passed. The local PGlite socket harness still logs intermittent connection timeouts during logout planning even though its browser assertions pass; Neon branch checks passed the corresponding sign-out and revocation behavior.

## Remaining work

This is not the production identity service. The `auth.raymond-gray.org` DNS and existing Keycloak deployment remain unchanged. Google callback registration and an end-to-end Google login/link test are outstanding. Passkey UI and assurance, email delivery and password reset, closed user provisioning, VMMS confidential-client integration, central and cross-product revocation, production migration, backup/restore, monitoring, policy approval and production deployment/cutover remain open. Do not use this preview for real staff accounts or business data.

Email and malware scanning are not enabled. If email is later approved, use an auth-specific Resend key plus a verified sender/domain, or provide cPanel SMTP host, port, TLS mode, username, app password and approved sender address/name. A Resend key in the platform's master env was not copied into the auth service.

## 18 November consent-flow deployment update

The consent page now uses Better Auth's built-in `/api/auth/oauth2/public-client-prelogin` endpoint with `allowPublicClientPrelogin` enabled. The custom evaluation consent-details route was removed. The page keeps acceptance disabled unless the signed client details are verified, then shows the requested scopes and claims. The protected runtime allowlist was refreshed and deployed as Preview `https://raymond-gray-auth-ezlgr4e53-pekay23s-projects.vercel.app` (`dpl_4Re2TzxQvJesYudkzMpUczSJtSwo`), status READY, Vercel Authentication protected, without production aliases.

Verification: the local browser OIDC consent/MFA/PKCE flow passed; the isolated Neon branch security matrix passed including signed consent tamper rejection and explicit cross-email account linking; Vercel's authenticated fetch returned HTTP 200 for the deployed OpenID discovery document. The local hosted-browser harness could not get past Vercel Deployment Protection (its request received HTTP 401), so the end-to-end hosted VMMS callback and token exchange remain unverified. The deployment remains available for the owner to sign in through Vercel Authentication. Use the synthetic login values stored in the ignored `identity/beta-evaluation/.env.preview.synthetic` file; do not use real staff identities or business data.

The current VMMS preview issuer is `https://raymond-gray-auth-ezlgr4e53-pekay23s-projects.vercel.app/api/auth`. Google callback registration is still needed before testing Google sign-in/linking: `https://raymond-gray-auth-ezlgr4e53-pekay23s-projects.vercel.app/api/auth/callback/google`. Keep the pre-existing Keycloak callback until a separately approved issuer cutover. Production DNS, production deployment, and the existing identity system are unchanged.

## 18 November staged-page correction

Reviewing the served HTML exposed a stale static page in the curated upload: it lacked Google sign-in, recovery-code, account, and recovery-code-acknowledgement controls referenced by the deployed JavaScript. Refreshed the staged HTML and CSS from the current source and deployed Preview `https://raymond-gray-auth-jrlxrxphd-pekay23s-projects.vercel.app` (`dpl_45nZQw1EnDApyxko4wTnExWJNDR9`). Vercel reports READY, Vercel Authentication protected, no production target and no aliases. An authenticated fetch returned HTTP 200 for the sign-in page; static assertions confirmed the referenced controls are present. The deployed capabilities endpoint returned `google`.

Updated the ignored VMMS preview issuer to the provider's discovery issuer, ending in `/api/auth`, and updated the auth synthetic preview origin. The host-side browser harness remains blocked at Vercel Deployment Protection with HTTP 401, so password/MFA sign-in, Google OAuth linking and VMMS callback exchange still need interactive owner verification. Latest Google callback to authorize: `https://raymond-gray-auth-jrlxrxphd-pekay23s-projects.vercel.app/api/auth/callback/google`. No production DNS, Keycloak, or live data was changed.

## 18 November hosted integration follow-up

The current protected Preview is `https://raymond-gray-auth-1l0gdpfvf-pekay23s-projects.vercel.app` (`dpl_8TFo5XokAhCxmp5siJY4P7JFFex8`). It is a Preview deployment with Vercel Authentication protection, no production target or alias, and still uses the isolated Neon evaluation branch.

The local browser OIDC test now follows the complete MFA enrollment UX, including recovery-code acknowledgement, and passes authorization, consent, PKCE code redemption, issuer/audience/nonce verification, and MFA `acr` validation. The hosted preview check still receives HTTP 400 from the consent-details signature verifier for a fresh synthetic account. The test therefore does not pass hosted consent or VMMS code exchange. A previous hosted harness diagnostic used a forced click on the disabled consent button against a synthetic account; that diagnostic path has been removed from the harness and is not part of the UI or deployed code.

The hosted check must be repeated after correcting the consent-details verification mismatch. The live preview remains available for password/MFA/account UI testing; Google callback registration and production cutover remain outstanding.

## 18 November deployment and hosted-flow completion

This section supersedes the earlier deployment URLs and hosted-flow status recorded above.

Current owner-test Preview: `https://raymond-gray-auth-89xzo71v6-pekay23s-projects.vercel.app` (`dpl_8LPpSEHB8mizxb3shtnoy71zvEdb`). Vercel reports READY and protects the deployment with Vercel Authentication. It has no production target, alias, or custom domain. The `/account` rewrite is present in the curated deployment.

The Preview now connects to the empty `identity_preview_runtime` database in the existing Neon project and evaluation branch, using `identity_eval_runtime`. This database received Better Auth and step-up schema migrations only; its first signing key was generated by the Preview runtime. The prior evaluation database remains untouched; `identity_preview_clean` is reserved for the local security matrix and is not the deployed runtime database. Vercel environment variables remain Preview-only.

Hosted checks passed against the current deployment: synthetic password sign-in and TOTP enrollment, account-page access after MFA, explicit Google-link initiation with the expected callback URL, and the VMMS OIDC authorization flow through consent, PKCE redemption, token verification, and MFA assurance. A separate Neon security matrix passed explicit cross-email linking after MFA, implicit-link and unapproved-sign-up denial, consent tamper rejection, recovery-code replay denial, step-up freshness/replay/rate limits, and logout. A read-only Google authorization probe rejected the current callback (`redirect_uri_mismatch`): add `https://raymond-gray-auth-89xzo71v6-pekay23s-projects.vercel.app/api/auth/callback/google` to the existing Google OAuth client's Authorized redirect URIs before testing Google's consent and callback round-trip.

The Vercel project now has `auth.raymond-gray.org` attached, but its domain config is misconfigured until DNS is updated. Cloudflare currently has a proxied CNAME to `fwyui92h.up.railway.app`; Vercel recommends `e2c7596422b42a48.vercel-dns-017.com`. DNS was not changed. The Vercel project has no Production environment variables. Its prior Production build failed because PGlite 0.3.14 did not satisfy the PGlite socket 0.0.20 peer requirement; the local test dependency is now aligned to PGlite 0.3.15, a strict npm peer-resolution dry run passed, and a local `vercel build --target production` completed. No new Production deployment was published because the current app code still enforces preview-only configuration. Do not switch the hostname until a production runtime and environment are implemented and reviewed.

The disposable preview account and its password are in the ignored local `.env.preview.synthetic` file. Its MFA factor and recovery codes were exercised by the hosted checks. Email delivery and malware scanning are disabled for this preview. Keycloak and real identities remain unchanged pending a separate production cutover review.

## 18 November latest Preview recheck

The latest Preview is `dpl_E5CdH4YD8mAaH4Mnmm8nhevQDFUA` at `https://raymond-gray-auth-8o02shrn0-pekay23s-projects.vercel.app`, status READY. A fresh, temporary Vercel share link was issued and its URL/token saved in the ignored `.env.preview.synthetic` file; it expires 19 November 2026 at 07:35 UTC. Do not copy that bearer link into committed documentation.

Protected hosted fetches returned HTTP 200 for `/sign-in`, `/api/auth/managed/capabilities` (`google`), OIDC discovery, and JWKS. The unauthenticated `/account` request returned the sign-in page. The hosted synthetic browser check passed MFA and explicit Google-link initiation, including the expected Google authorization host and callback. The hosted VMMS relying-party check passed authorization, consent, PKCE code redemption, issuer/audience/nonce validation, and MFA assurance against this exact Preview issuer. This is synthetic Preview evidence only; it does not verify Google's external callback or Production VMMS client/cutover.

The hosted-check harness now establishes Vercel share access through `/sign-in` rather than the absent root route, supports the current Preview issuer as a safe override, and runs the Google-link browser check directly from its local synthetic config instead of invoking `vercel env run`. No production identity data or DNS was changed.

## 18 November MFA-sensitive account operations update

The managed handler now requires a same-origin request and fresh MFA before disabling MFA, regenerating recovery codes, registering or removing passkeys, or changing linked social accounts. First-time MFA enrollment remains available; replacing an already enrolled factor requires fresh MFA. The passkey registration-options endpoint uses GET in Better Auth, so the guard permits GET only for that endpoint and checks same-origin Fetch Metadata or Origin. Focused local tests passed all five account-handler cases, including stale MFA and cross-origin denial.

This change is deployed to Preview `https://raymond-gray-auth-a2wdn0uwq-pekay23s-projects.vercel.app` (`dpl_7ktX6HAHx4W6Tcaczng3DvpagMmr`), READY and protected by Vercel Authentication, with no production target or alias. Authenticated fetches returned HTTP 200 for `/sign-in`, managed provider capabilities (`google`), and OIDC discovery. Full interactive account changes were not repeated on this deployment. Production DNS still points to the legacy issuer; Production Google linking and coordinated VMMS client cutover remain outstanding.
