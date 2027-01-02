# Password-first sign-in and optional factors

## Scope and current behavior

Ordinary sign-in does not require authenticator or passkey enrollment. Password
success goes directly to the account or the verified OIDC continuation. Existing
TOTP enrollment still triggers the Better Auth challenge. Passkeys use the
maintained WebAuthn provider. A passkey does not by itself produce the TOTP
assurance claim. An enrolled user's passkey or Google sign-in continues to
authenticator verification where that preference applies.

The browser state machine controls presentation only. Server-side sessions,
signed OIDC requests, realm membership, fresh MFA and the provider's challenge
verification remain authoritative. No public signup, authentication protocol,
database migration, production configuration or client registration is changed
by this candidate.

## Screen states

| Condition | Screen or outcome | Evidence |
| --- | --- | --- |
| Unknown user or wrong password | Generic sign-in failure | Browser password test |
| Password succeeds without an enrolled factor | Account or verified client handoff, no MFA screen | Desktop/mobile browser and OIDC tests |
| Server returns a two-factor challenge | Authenticator or recovery code | Browser and MFA lifecycle tests |
| Valid passkey, no TOTP | Account or verified handoff | Virtual WebAuthn browser test |
| Existing TOTP preference, passkey or Google login | Verify TOTP before continuing | Passkey browser and state tests |
| Missing or expired session on MFA page | Restart sign-in | Browser and state tests |
| Explicit authenticator setup | QR/manual key, verification, save recovery codes | Browser enrollment test |
| Protected action, no factor | Explain and offer contextual setup | Admin and essential-ACR browser tests |
| Protected action, stale factor proof | Verify existing authenticator | Step-up and assurance tests |
| Protected action, fresh proof | Continue after authorization checks | Admin and OIDC tests |
| Missing, unverified, suspended or revoked realm membership | Deny application access | Realm and OIDC tests |
| Unverified or unsafe OIDC callback | No handoff | OIDC and redirect validation tests |
| New invite with email code | Future onboarding, separate from TOTP | Not enabled in this candidate |

A neutral checking state is shown while the server session is checked. The
short-lived browser marker only selects the challenge screen and cannot
authenticate a user. Password-only login does not make a separate MFA-page
session or linked-account request. The account overview defers linked methods
and passkey lists until the relevant section is opened.

## OIDC and application responsibilities

VMMS, AutoSales, Platform, Vehicle Services and Remote Support must each
maintain their own approved account, site, role and business grants. They map
validated issuer and subject to a local account and enforce their own
authorization and session revocation. No email-only linking or global roles.

For ordinary access, use authorization code with PKCE S256, state and nonce,
exact issuer/audience/callback validation, and an explicit app membership.
For protected operations, require a fresh step-up and verify signed assurance
at the relying party. The supported TOTP ACR is
`urn:raymond-gray:auth:mfa`. An essential ID-token ACR request can require
it; `acr_values` alone is a preference. Reject insufficient or stale proof and
preserve the app's own approval rules. Review freshness and session handling
with each client before enabling protected operations. Never treat a passkey,
email code or password as a TOTP assertion.

## Email onboarding milestone

The current invite-only Google flow remains unchanged. The proposed email
onboarding should use Better Auth's maintained email OTP implementation with
short expiry, hashed storage, attempt limits, resend throttling and a verified
mail delivery contract. Restrict it to pending invitations, bind the verified
identity to the intended invitation without linking existing accounts by email,
and require password creation before activating any app membership. Reject
expired, cancelled, replayed and wrong-recipient codes. Keep the response
uniform for unknown and ineligible addresses. Reuse the existing invitation
audit and app-specific approval controls.

This milestone needs a separately reviewed staging delivery sink, persistence
and rate-limit design, migration review if required, recovery tests, and
explicit owner approval before enabling real email. Public signup stays
closed. A synthetic mailbox is sufficient for the first hosted proof.

## Local measurement and release gate

A single local mobile browser sample from the base revision reached the
unwanted MFA enrollment page in 200 ms with 9 requests observed at the
first visible destination. The revised revision reached the account overview
in about 190–200 ms with 9 requests observed. These are different destination
screens and one sample each, so the timings are not a production benchmark.
The old path called session and linked-account endpoints for MFA enrollment.
The new path makes the password request then loads the account, with one
session and one navigation-eligibility request. Actual counts vary with
browser caching and timing.

Run the unit, UI, browser, lint and type checks. Before release, review the
exact candidate in protected staging with synthetic identities and verify
each relying party's callback, assurance, membership denial, logout and
rollback. Existing deployed clients and credentials remain unchanged until
their individual reviews pass.

## VMMS step-up request

VMMS must add an essential ID-token ACR claim to its existing step-up
authorization request, keeping its existing state, nonce, S256, `prompt=login`
and `max_age=300` checks.

```js
claims: JSON.stringify({
  id_token: { acr: { essential: true, values: ['urn:raymond-gray:auth:mfa'] } }
})
```

The provider's post-login interaction sends only essential MFA requests to
contextual setup or verification. The provider still refuses an unsatisfied
essential claim. VMMS must validate the signed ACR and AMR and reject an
ordinary token, including when only the advisory `acr_values` was requested.
The browser regression exercises both the advisory request and the essential
request with the same prompt and max-age parameters.
