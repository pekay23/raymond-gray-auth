# OIDC client contract

This document is the integration agreement between the shared identity service and every Raymond Gray relying party. Do not add claims to this contract as a shortcut for product authorization.

## Stable subject and claims

Every client validates the configured issuer exactly and maps `(iss, sub)` to its own local identity. The application may receive standard `sub`, `iss`, `aud`, `exp`, `iat`, `nonce`, verified email and display/profile claims necessary for sign-in. Email and username may change; they are not identity keys. Do not rely on `groups`, global `roles`, hosted-domain claims or custom product authorization claims.

## Web BFF requirements

1. Start a server-created login transaction with cryptographically random state and nonce and PKCE S256.
2. Use the system/browser redirect to the exact provider issuer and exact registered client callback.
3. At the server callback, atomically consume state once, exchange the code server-to-server, validate the complete OIDC response and bind it to the original browser transaction.
4. Resolve `(iss, sub)` to the local product account. Deny or show a pending-access screen if no approved product account/grant exists.
5. Create a new opaque, rotating, server-side app session. Set a Secure, HttpOnly, SameSite=Lax, host-only cookie with appropriate CSRF controls. Do not put the provider token, ID token, refresh token, authorization code, email or role in the cookie.
6. Keep provider token storage and refresh logic server-side only when needed. Set bounded lifetimes, revoke on sign-out/disablement and never cache authorization decisions longer than policy allows.
7. Use a same-origin post-logout URI allowlist and clear the local session even if central logout is unavailable.

## Native client requirements

Use the OS system browser and Authorization Code + PKCE S256. Use a distinct public client per product and OS platform, exact app link/redirect registration, secure OS credential storage and an app-local session model. Do not embed a client secret, use an embedded WebView login, or share native refresh credentials among staff on a shared device.

## Client registration record

Before registration, record: product owner; technical contact; client ID; environment; confidential/public type; callback and logout URLs; allowed scopes; expected audience; secret storage/rotation owner if confidential; session lifetime; logout/revocation behavior; review date; test evidence.

Each product and environment gets its own client. Do not use wildcard redirect URIs, shared client secrets, global product roles or same-email auto-linking. A callback must exist in the product before its exact URI is registered.

| Product | Environment | Client ID | Redirects | Status |
| --- | --- | --- | --- | --- |
| VMMS web | Development | `vmms-web-dev` | `http://127.0.0.1:4100/api/v1/auth/oidc/callback`; logout callback `/api/v1/auth/oidc/logout/callback` on the same origin | Local integration verified against local Keycloak |
| VMMS web | Production | `vmms-web-prod` | `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`; logout callback `https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback` | Public authorization-start accepted the sign-in redirect; hostile redirect rejected. Full login, token exchange, logout and local-account access not yet verified. |
| Raymond Gray platform | each environment | distinct `platform-web-*` IDs | register exact callback and logout URLs after inspecting the app routes | Not registered |
| Remote support | each environment | distinct `remote-support-web-*` IDs | register exact callback and logout URLs after inspecting the app routes | Not registered |
| Vehicle services | each environment | distinct `vehicle-services-web-*` IDs | register exact callback and logout URLs after inspecting the app routes | Not registered |
| Native clients | all | distinct product/OS IDs | establish per-platform redirects after device decision | Deferred |

## Required denial tests

Reject wrong issuer, wrong audience, bad signature, expired/not-yet-valid token, missing/wrong nonce, missing/mismatched state, authorization code replay, PKCE verifier mismatch, redirect mismatch, unapproved/unmapped product account, disabled central identity, suspended product identity, revoked product grant, stale local session and invalid post-logout redirect. Ensure none of these failures is converted into public registration or silent account linking.
