# Production Google callback route check — 2026-11-19

## Live observations

- `https://auth.raymond-gray.org/api/auth/get-session` returned HTTP 200 JSON for an unauthenticated request.
- A Google callback request without a valid transaction, and a separate request with deliberately invalid `state` and `code`, returned the sign-in HTML after the same-origin redirect. This shows the public callback path reaches the application flow; it does not verify a real Google OAuth exchange or an authenticated session.
- The Production Google OAuth client ID is configured for both Vercel Preview and Production, and the two values match. Google client ID/secret values were not printed.
- The configured Production admin email matches `floowdis@gmail.com`. The existing central account has a verified email, verified TOTP factor, and one linked `google` provider account. No credentials or tokens were queried.
- The managed admin API returns HTTP 403 without an authenticated fresh-MFA session, as designed.
- No Production runtime error logs were available in the recent 10-minute query. This does not rule out an earlier transient or a browser-specific failure.

## Result and limit

The reported Google callback HTTP 403 was not reproduced by these unauthenticated route probes. They narrow the issue away from a missing Vercel callback route, missing Google client configuration, unlinked Google account, or absent enrolled MFA factor, but do not prove that the browser's OAuth state cookie, Google code exchange, post-login MFA step-up, and return to `/admin` work together.

The full owner browser journey remains unverified. If it fails again, capture the HTTP status and response headers for the callback request and the immediately preceding Google-start request from browser developer tools. Do not share the callback URL, OAuth `code`, `state`, cookies, or token values; those are temporary credentials.
