# Production OIDC preflight

Date: 14 November 2026

## Verified

- `https://auth.raymond-gray.org/realms/raymond-gray/.well-known/openid-configuration` returned HTTP 200 with the exact configured issuer `https://auth.raymond-gray.org/realms/raymond-gray` and HTTPS endpoints on the same host.
- An unauthenticated authorization-code + PKCE request for `vmms-web-prod`, using the planned VMMS sign-in callback `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`, returned the Raymond Gray sign-in form (HTTP 200). The page displayed password and Google options.
- A request with the same client and an unrelated `https://evil.example/callback` redirect was rejected (HTTP 400). No authorization code or token was returned.

The check sent no password, passkey assertion, client secret or administrative request, and it created no user or client. It confirms public issuer discovery and authorization-start redirect allowlisting only.

## Not verified

- A real approved user completing the login, VMMS callback, code exchange, local `(issuer, subject)` mapping and session creation.
- Production passkey enrollment/sign-in, Google federation completion, RP-initiated and central logout, account recovery, disabled-user revocation and cross-device/browser behavior.
- The VMMS API is still guarded against production startup until its full identity and deployment readiness review is resolved. This preflight does not bypass that gate.
- The auth working tree reports local one-off scripts with a production database password. Rotation, script cleanup and recovery verification remain required. Do not use or commit those scripts.

## Safe next check

Use an approved test identity and exact production callback after the credential is rotated, the VMMS API is configured in an isolated production-like environment, and an operator confirms the account is mapped to a synthetic VMMS staff record. Verify successful sign-in and sign-out, then verify an unmapped identity is denied. Never use production customer data for this rehearsal.
